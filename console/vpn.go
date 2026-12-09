package main

import (
	"context"
	"sort"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Nodes that reach the cluster through a VPN: a Mac away from home on a
// WireGuard tunnel, say. The grid draws them off the plate, on a tunnel
// from the router.
//
// Two sources:
//   - skiff's MacWireGuard (managed-macs): the tunnel each Mac keeps up,
//     with its address, the server it dials and whether skiff applied it;
//   - for any other VPN (Tailscale, a site-to-site tunnel...), the node's
//     own annotation: balsa.imaustink.github.io/vpn names it, and
//     balsa.imaustink.github.io/vpn-address gives its tunnel address. The
//     annotation wins over a MacWireGuard.

var gvrMacWireGuard = schema.GroupVersionResource{Group: "skiff.kurpuis.com", Version: "v1alpha1", Resource: "macwireguards"}

const (
	annVPN        = "balsa.imaustink.github.io/vpn"
	annVPNAddress = "balsa.imaustink.github.io/vpn-address"
)

// tunnels lists the MacWireGuards; none when skiff isn't installed.
func (k *Kube) tunnels(ctx context.Context) ([]unstructured.Unstructured, error) {
	l, err := k.dyn.Resource(gvrMacWireGuard).Namespace("").List(ctx, metav1.ListOptions{})
	if err != nil {
		if absent(err) {
			return nil, nil
		}
		return nil, err
	}
	return l.Items, nil
}

// applyVPN marks the nodes that come in through a tunnel.
func applyVPN(tunnels []unstructured.Unstructured, nodes []corev1.Node, out []Node) {
	byName := map[string]int{}
	for i := range out {
		byName[out[i].Name] = i
	}
	for _, n := range nodes {
		i, ok := byName[n.Name]
		if v := n.Annotations[annVPN]; ok && v != "" {
			out[i].VPN = &NodeVPN{Kind: v, Address: n.Annotations[annVPNAddress], From: "annotation " + annVPN}
		}
	}
	sort.Slice(tunnels, func(a, b int) bool {
		return tunnels[a].GetNamespace()+"/"+tunnels[a].GetName() < tunnels[b].GetNamespace()+"/"+tunnels[b].GetName()
	})
	for _, t := range tunnels {
		o := t.Object
		if str(o, "spec", "ensure") == "absent" {
			continue
		}
		v := NodeVPN{Kind: "wireguard", Name: str(o, "spec", "name"), From: "MacWireGuard " + t.GetNamespace() + "/" + t.GetName()}
		if a, _, _ := unstructured.NestedStringSlice(o, "spec", "addresses"); len(a) > 0 {
			v.Address = a[0]
		}
		peers, _, _ := unstructured.NestedSlice(o, "spec", "peers")
		for _, p := range peers {
			pm, _ := p.(map[string]any)
			if v.Endpoint == "" {
				v.Endpoint = str(pm, "endpoint")
			}
			ips, _, _ := unstructured.NestedStringSlice(pm, "allowedIPs")
			v.Networks = append(v.Networks, ips...)
		}
		// One report per Mac it applies to.
		reports, _, _ := unstructured.NestedSlice(o, "status", "nodes")
		for _, r := range reports {
			rm, _ := r.(map[string]any)
			i, ok := byName[str(rm, "name")]
			if !ok || out[i].VPN != nil {
				continue
			}
			phase := str(rm, "phase")
			if phase == "Disabled" {
				continue
			}
			nv := v
			nv.Phase, nv.Message = phase, str(rm, "message")
			out[i].VPN = &nv
		}
	}
}
