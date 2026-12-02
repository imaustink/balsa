package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Powering a node from outside it, for when its OS can't help: a node shut
// down, or hung. Three ways, whichever a node has:
//
//   - its switch port's PoE, cycled by the network's operator (an
//     annotation on the switch's device object);
//   - an outlet: a smart plug, PDU or BMC with an HTTP API (BALSA_POWER);
//   - Wake-on-LAN, to power one on: a magic packet sent from another node
//     (a Job of this console's own image, on the host network, so it
//     reaches the LAN).

// powerOn: the ways to power on a node that's off, in order of preference.
func powerOnWay(p *NodePower, cfg *PowerConfig, canWoL bool) string {
	switch {
	case p == nil:
	case contains(p.Outlet, "on"):
		return "outlet"
	case p.MAC != "" && canWoL && cfg.wol():
		return "wol"
	case p.PoE != nil:
		return "poe"
	}
	return ""
}

func powerCycleWay(p *NodePower) string {
	switch {
	case p == nil:
	case p.PoE != nil:
		return "poe"
	case contains(p.Outlet, "cycle"):
		return "outlet"
	case contains(p.Outlet, "on") && contains(p.Outlet, "off"):
		return "outlet-off-on"
	}
	return ""
}

// nodePower: the node's power, as the snapshot would show it.
func (k *Kube) nodePower(ctx context.Context, node *corev1.Node) (*NodePower, *LAN, error) {
	n, err := k.network(ctx)
	if err != nil {
		return nil, nil, fmt.Errorf("network: %w", err)
	}
	s := &Snapshot{Nodes: []Node{toNode(node, nil)}, Network: n}
	applyPower(s, k.power, k.selfImage != "")
	return s.Nodes[0].Power, n, nil
}

func (k *Kube) powerAction(ctx context.Context, node *corev1.Node, action string) (string, error) {
	p, _, err := k.nodePower(ctx, node)
	if err != nil {
		return "", err
	}
	ready := toNode(node, nil).Ready
	var cfg NodePowerConfig
	if k.power != nil {
		cfg = k.power.Nodes[node.Name]
	}
	switch action {
	case "power-on":
		if ready {
			return "", badAction("%s is up already", node.Name)
		}
		switch powerOnWay(p, k.power, k.selfImage != "") {
		case "outlet":
			if err := callOutlet(ctx, cfg.On); err != nil {
				return "", err
			}
			return node.Name + " is powering on (its outlet)", nil
		case "wol":
			if err := k.wake(ctx, node.Name, p.MAC); err != nil {
				return "", err
			}
			return fmt.Sprintf("Wake-on-LAN sent to %s (%s); it powers on if its firmware listens for it", node.Name, p.MAC), nil
		case "poe":
			if err := k.requestDevice(ctx, strings.SplitN(p.PoE.Device, "/", 2)[0], strings.SplitN(p.PoE.Device, "/", 2)[1], fmt.Sprintf("%spower-cycle-port.%d", annDevice, p.PoE.Port)); err != nil {
				return "", err
			}
			return fmt.Sprintf("port %d on %s is power cycling: %s powers on", p.PoE.Port, p.PoE.Name, node.Name), nil
		}
		return "", badAction("the console can't power %s on: no PoE port, outlet or MAC address for it", node.Name)
	case "power-cycle":
		switch powerCycleWay(p) {
		case "poe":
			if p.PoE.Requested != "" {
				return "", badAction("a power cycle of %s is already asked for; waiting for the operator", node.Name)
			}
			ns, dev, _ := strings.Cut(p.PoE.Device, "/")
			if err := k.requestDevice(ctx, ns, dev, fmt.Sprintf("%spower-cycle-port.%d", annDevice, p.PoE.Port)); err != nil {
				return "", err
			}
			return fmt.Sprintf("port %d on %s is power cycling: %s loses power and starts again", p.PoE.Port, p.PoE.Name, node.Name), nil
		case "outlet":
			if err := callOutlet(ctx, cfg.Cycle); err != nil {
				return "", err
			}
			return node.Name + "'s outlet is power cycling", nil
		case "outlet-off-on":
			if err := callOutlet(ctx, cfg.Off); err != nil {
				return "", err
			}
			select {
			case <-ctx.Done():
				return "", ctx.Err()
			case <-time.After(5 * time.Second):
			}
			if err := callOutlet(ctx, cfg.On); err != nil {
				return "", fmt.Errorf("%s's outlet is off, and didn't come back on: %w", node.Name, err)
			}
			return node.Name + "'s outlet went off and on again", nil
		}
		return "", badAction("the console can't power cycle %s: no PoE port or outlet for it", node.Name)
	}
	return "", errors.New("no such power action")
}

// wake sends a Wake-on-LAN packet from another Ready node, on its host
// network.
func (k *Kube) wake(ctx context.Context, target, mac string) error {
	nodes, err := k.cs.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		return err
	}
	from := ""
	for _, n := range nodes.Items {
		if n.Name != target && toNode(&n, nil).Ready && !n.Spec.Unschedulable {
			from = n.Name
			break
		}
	}
	if from == "" {
		return badAction("no other node is up to send Wake-on-LAN from")
	}
	job := wolJob(k.host.Namespace, k.selfImage, from, target, mac, time.Now())
	_, err = k.cs.BatchV1().Jobs(job.Namespace).Create(ctx, job, metav1.CreateOptions{FieldManager: "balsa-console"})
	return err
}

func wolJob(ns, image, from, target, mac string, now time.Time) *batchv1.Job {
	zero := int32(0)
	ttl := int32(600)
	deadline := int64(120)
	no, yes := false, true
	uid := int64(65532)
	name := fmt.Sprintf("balsa-wol-%s-%d", target, now.Unix())
	if len(name) > 63 {
		name = fmt.Sprintf("balsa-wol-%d", now.Unix())
	}
	labels := map[string]string{"app.kubernetes.io/managed-by": "balsa-console", "balsa.dev/node-action": "wol"}
	return &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns, Labels: labels},
		Spec: batchv1.JobSpec{
			BackoffLimit: &zero, TTLSecondsAfterFinished: &ttl, ActiveDeadlineSeconds: &deadline,
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels},
				Spec: corev1.PodSpec{
					NodeName:                      from,
					RestartPolicy:                 corev1.RestartPolicyNever,
					HostNetwork:                   true,
					Tolerations:                   []corev1.Toleration{{Operator: corev1.TolerationOpExists}},
					TerminationGracePeriodSeconds: new(int64),
					AutomountServiceAccountToken:  &no,
					SecurityContext: &corev1.PodSecurityContext{
						RunAsNonRoot: &yes, RunAsUser: &uid, RunAsGroup: &uid,
						SeccompProfile: &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
					},
					Containers: []corev1.Container{{
						Name:    "wol",
						Image:   image,
						Command: []string{"/console", "wol", mac},
						SecurityContext: &corev1.SecurityContext{
							AllowPrivilegeEscalation: &no, ReadOnlyRootFilesystem: &yes,
							Capabilities: &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}},
						},
						Resources: corev1.ResourceRequirements{Requests: corev1.ResourceList{
							corev1.ResourceCPU: resource.MustParse("10m"), corev1.ResourceMemory: resource.MustParse("16Mi"),
						}},
					}},
				},
			},
		},
	}
}

// magicPacket: six 0xff, then the MAC sixteen times.
func magicPacket(mac string) ([]byte, error) {
	hw, err := net.ParseMAC(mac)
	if err != nil || len(hw) != 6 {
		return nil, fmt.Errorf("bad MAC address %q", mac)
	}
	p := make([]byte, 0, 102)
	for range 6 {
		p = append(p, 0xff)
	}
	for range 16 {
		p = append(p, hw...)
	}
	return p, nil
}

// wakeOnLAN: `console wol <mac>`. Sends the packet to the limited
// broadcast address and to each IPv4 network's broadcast address, on
// ports 9 and 7.
func wakeOnLAN(args []string) error {
	if len(args) != 1 {
		return errors.New("usage: console wol <mac>")
	}
	p, err := magicPacket(args[0])
	if err != nil {
		return err
	}
	targets := []net.IP{net.IPv4bcast}
	if addrs, err := net.InterfaceAddrs(); err == nil {
		for _, a := range addrs {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && !n.IP.IsLoopback() {
				b := make(net.IP, 4)
				for i := range 4 {
					b[i] = n.IP.To4()[i] | ^n.Mask[len(n.Mask)-4+i]
				}
				targets = append(targets, b)
			}
		}
	}
	conn, err := net.ListenUDP("udp4", nil) // Go sets SO_BROADCAST
	if err != nil {
		return err
	}
	defer conn.Close()
	sent := 0
	for _, ip := range targets {
		for _, port := range []int{9, 7} {
			if _, err := conn.WriteToUDP(p, &net.UDPAddr{IP: ip, Port: port}); err == nil {
				sent++
			}
		}
	}
	if sent == 0 {
		return errors.New("couldn't send to any broadcast address")
	}
	fmt.Printf("sent Wake-on-LAN for %s to %d addresses\n", args[0], sent)
	return nil
}

// actionResult answers an action request, and logs it.
func (s *server) actionResult(w http.ResponseWriter, err error, msg, what string, kv ...any) {
	if err != nil {
		code := http.StatusBadGateway
		var ae *actionError
		if errors.As(err, &ae) {
			code = ae.code
		}
		slog.Warn(what, append(kv, "err", err)...)
		writeJSON(w, code, map[string]string{"error": err.Error()})
		return
	}
	slog.Info(what, kv...)
	s.refresh()
	writeJSON(w, http.StatusOK, map[string]string{"message": msg})
}
