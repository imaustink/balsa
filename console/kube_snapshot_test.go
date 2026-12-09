package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

var (
	gvrForward    = schema.GroupVersionResource{Group: "router.example.com", Version: "v1alpha1", Resource: "portforwards"}
	gvrController = schema.GroupVersionResource{Group: "router.example.com", Version: "v1alpha1", Resource: "controllers"}
	gvrPolicy     = schema.GroupVersionResource{Group: "router.example.com", Version: "v1alpha1", Resource: "firewallpolicies"}
	gvrZone       = schema.GroupVersionResource{Group: "router.example.com", Version: "v1alpha1", Resource: "firewallzones"}
	gvrNetwork    = schema.GroupVersionResource{Group: "router.example.com", Version: "v1alpha1", Resource: "networks"}
)

func obj(apiVersion, kind, ns, name string, rest map[string]any) *unstructured.Unstructured {
	o := map[string]any{"apiVersion": apiVersion, "kind": kind, "metadata": map[string]any{"name": name, "namespace": ns}}
	for k, v := range rest {
		if k == "labels" {
			o["metadata"].(map[string]any)["labels"] = v
			continue
		}
		o[k] = v
	}
	return &unstructured.Unstructured{Object: o}
}

var readyStatus = map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True"}}}

func fakeDynamic(objs ...runtime.Object) *dynamicfake.FakeDynamicClient {
	kinds := map[schema.GroupVersionResource]string{
		gvrApplication: "ApplicationList", gvrPool: "IPAddressPoolList",
		gvrForward: "PortForwardList", gvrController: "ControllerList",
		gvrPolicy: "FirewallPolicyList", gvrZone: "FirewallZoneList", gvrNetwork: "NetworkList",
		gvrPlan: "PlanList", gvrDNSEndpoint: "DNSEndpointList", gvrMacWireGuard: "MacWireGuardList",
	}
	for g, k := range backupKinds {
		kinds[g] = k
	}
	for g, k := range providerKinds {
		kinds[g] = k
	}
	return dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), kinds, objs...)
}

// A small cluster: two nodes, an app with a Service, an ingress, a volume,
// events, Argo CD Applications, a pool, a router with forwards and a firewall.
func fakeCluster(t *testing.T, metricsURL string) *Kube {
	t.Helper()
	now := metav1.NewTime(time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC))
	qty := resource.MustParse
	node := func(name, ip string, ready corev1.ConditionStatus, roles ...string) *corev1.Node {
		labels := map[string]string{}
		for _, r := range roles {
			labels["node-role.kubernetes.io/"+r] = "true"
		}
		return &corev1.Node{
			ObjectMeta: metav1.ObjectMeta{Name: name, Labels: labels, CreationTimestamp: now},
			Status: corev1.NodeStatus{
				Allocatable: corev1.ResourceList{corev1.ResourceCPU: qty("4"), corev1.ResourceMemory: qty("8Gi"), corev1.ResourcePods: qty("110")},
				Conditions:  []corev1.NodeCondition{{Type: corev1.NodeReady, Status: ready}},
				Addresses:   []corev1.NodeAddress{{Type: corev1.NodeHostName, Address: name}, {Type: corev1.NodeInternalIP, Address: ip}},
				NodeInfo:    corev1.NodeSystemInfo{Architecture: "arm64", OSImage: "Ubuntu", KernelVersion: "6.8", KubeletVersion: "v1.34.1+k3s1"},
			},
		}
	}
	web := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Namespace: "wiki", Name: "wiki-abc", Labels: map[string]string{"app.kubernetes.io/instance": "wiki"}},
		Spec:       corev1.PodSpec{NodeName: "pi-1", Containers: []corev1.Container{{Name: "wiki", Image: "wiki:2"}}},
		Status: corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{
			{Name: "wiki", Ready: true, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}},
		}},
	}
	objs := []runtime.Object{
		node("pi-2", "192.0.2.12", corev1.ConditionFalse),
		node("pi-1", "192.0.2.11", corev1.ConditionTrue, "control-plane", "master"),
		web,
		&corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Namespace: "wiki", Name: "wiki-lb", Annotations: map[string]string{"metallb.io/loadBalancerIPs": "192.0.2.210", "metallb.io/address-pool": "default"}},
			Spec: corev1.ServiceSpec{Type: corev1.ServiceTypeLoadBalancer, ClusterIP: "10.43.0.9", Selector: map[string]string{"app.kubernetes.io/instance": "wiki"},
				Ports: []corev1.ServicePort{{Name: "http", Port: 80, Protocol: corev1.ProtocolTCP}}},
			Status: corev1.ServiceStatus{LoadBalancer: corev1.LoadBalancerStatus{Ingress: []corev1.LoadBalancerIngress{{IP: "192.0.2.210"}}}},
		},
		&networkingv1.Ingress{
			ObjectMeta: metav1.ObjectMeta{Namespace: "wiki", Name: "wiki", Annotations: map[string]string{
				"traefik.ingress.kubernetes.io/router.middlewares": "kube-system-lan-only@kubernetescrd,oauth2-proxy-forward-auth@kubernetescrd"}},
			Spec: networkingv1.IngressSpec{
				TLS: []networkingv1.IngressTLS{{Hosts: []string{"wiki.example.com"}}},
				Rules: []networkingv1.IngressRule{
					{Host: "wiki.example.com", IngressRuleValue: networkingv1.IngressRuleValue{HTTP: &networkingv1.HTTPIngressRuleValue{Paths: []networkingv1.HTTPIngressPath{
						{Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: "wiki"}}},
						{Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: "wiki"}}},
					}}}},
					{Host: "docs.example.com"},
				},
			},
		},
		&corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Namespace: "wiki", Name: "data"},
			Spec:       corev1.PersistentVolumeClaimSpec{StorageClassName: ptr("longhorn"), Resources: corev1.VolumeResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceStorage: qty("1Gi")}}},
			Status:     corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimBound, Capacity: corev1.ResourceList{corev1.ResourceStorage: qty("2Gi")}},
		},
		&corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Namespace: "wiki", Name: "pending"},
			Spec:       corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceStorage: qty("5Gi")}}},
			Status:     corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimPending},
		},
		&corev1.Event{ObjectMeta: metav1.ObjectMeta{Namespace: "wiki", Name: "e1"}, Type: "Warning", Reason: "BackOff", Message: "restarting",
			InvolvedObject: corev1.ObjectReference{Kind: "Pod", Name: "wiki-abc"}, LastTimestamp: now, Count: 3},
	}
	if metricsURL != "" {
		// A Traefik pod whose metrics port is the test server.
		host, port, _ := net.SplitHostPort(strings.TrimPrefix(metricsURL, "http://"))
		p, _ := strconv.Atoi(port)
		objs = append(objs, &corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Namespace: "kube-system", Name: "traefik-1", Labels: map[string]string{"app.kubernetes.io/name": "traefik"}},
			Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "traefik", Ports: []corev1.ContainerPort{{Name: "metrics", ContainerPort: int32(p)}}}}},
			Status:     corev1.PodStatus{Phase: corev1.PodRunning, PodIP: host},
		})
	}
	cs := fake.NewSimpleClientset(objs...)

	dyn := fakeDynamic(
		obj("argoproj.io/v1alpha1", "Application", "argocd", "wiki", map[string]any{
			"labels": map[string]any{"balsa/tenant": "apps"},
			"spec":   map[string]any{"destination": map[string]any{"namespace": "wiki"}},
			"status": map[string]any{
				"sync":      map[string]any{"status": "Synced", "revisions": []any{"abc123"}},
				"health":    map[string]any{"status": "Healthy"},
				"resources": []any{map[string]any{}, map[string]any{}},
			},
		}),
		obj("argoproj.io/v1alpha1", "Application", "argocd", "metallb", map[string]any{
			"labels": map[string]any{"balsa/component": "metallb"},
			"status": map[string]any{"sync": map[string]any{"status": "OutOfSync", "revision": "def"}, "health": map[string]any{"status": "Degraded"},
				"operationState": map[string]any{"phase": "Failed", "message": "sync failed"}},
		}),
		obj("argoproj.io/v1alpha1", "Application", "argocd", "balsa", nil),
		obj("argoproj.io/v1alpha1", "Application", "argocd", "loose", nil),
		obj("metallb.io/v1beta1", "IPAddressPool", "metallb-system", "default", map[string]any{"spec": map[string]any{"addresses": []any{"192.0.2.200-192.0.2.249"}}}),
		obj("metallb.io/v1beta1", "IPAddressPool", "metallb-system", "manual", map[string]any{"spec": map[string]any{"addresses": []any{"192.0.2.250/32"}, "autoAssign": false}}),
		obj("router.example.com/v1alpha1", "Controller", "router", "home", map[string]any{
			"spec": map[string]any{"url": "https://192.0.2.1"}, "status": map[string]any{"version": "9.4", "conditions": readyStatus["conditions"]},
		}),
		obj("router.example.com/v1alpha1", "PortForward", "router", "web-https", map[string]any{
			"spec": map[string]any{"controllerRef": map[string]any{"name": "home"}, "mode": "Manage", "name": "HTTPS", "protocol": "tcp",
				"wanPort": "443", "forwardIP": "192.0.2.4", "forwardPort": int64(443), "enabled": true},
			"status": readyStatus,
		}),
		obj("router.example.com/v1alpha1", "PortForward", "router", "game", map[string]any{
			"spec":   map[string]any{"wanPort": int64(25565), "forwardIP": "192.0.2.210", "forwardPort": int64(25566), "enabled": false},
			"status": map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "False", "message": "port taken"}}},
		}),
		obj("router.example.com/v1alpha1", "FirewallPolicy", "router", "lan-to-wiki", map[string]any{
			"spec": map[string]any{"controllerRef": map[string]any{"name": "home"}, "action": "ALLOW", "protocol": "tcp",
				"source": map[string]any{"zone": "Internal"}, "destination": map[string]any{"zone": "Servers", "ips": []any{"192.0.2.210"}, "port": int64(443)}},
			"status": readyStatus,
		}),
		obj("router.example.com/v1alpha1", "FirewallZone", "router", "servers", map[string]any{"spec": map[string]any{"name": "Servers", "networks": []any{"HomeLab"}}}),
		obj("router.example.com/v1alpha1", "Network", "router", "homelab", map[string]any{"spec": map[string]any{"name": "HomeLab", "subnet": "192.0.2.1/24", "vlan": int64(4)}}),
	)
	k := &Kube{cs: cs, dyn: dyn, argoNS: "argocd", version: "v1.34.1+k3s1",
		forwards: &gvrForward, controller: &gvrController, policies: &gvrPolicy, zones: &gvrZone, networks: &gvrNetwork,
		raw: func(ctx context.Context, path string) ([]byte, error) {
			switch path {
			case "/apis/metrics.k8s.io/v1beta1/nodes":
				return []byte(`{"items":[{"metadata":{"name":"pi-1"},"usage":{"cpu":"250m","memory":"1Gi"}},{"metadata":{"name":"pi-2"},"usage":{"cpu":"bogus","memory":"2Ki"}}]}`), nil
			case "/apis/metrics.k8s.io/v1beta1/pods":
				return []byte(`{"items":[{"metadata":{"namespace":"wiki","name":"wiki-abc"},"containers":[{"name":"wiki","usage":{"cpu":"20m","memory":"64Mi"}}]}]}`), nil
			}
			return nil, fmt.Errorf("unexpected %s", path)
		}}
	return k
}

func ptr[T any](v T) *T { return &v }

func TestKubeSnapshot(t *testing.T) {
	t.Parallel()
	k := fakeCluster(t, "")
	s, err := k.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Warnings) != 0 {
		t.Errorf("warnings: %v", s.Warnings)
	}
	if s.Cluster.Version != "v1.34.1+k3s1" {
		t.Errorf("version %q", s.Cluster.Version)
	}

	// Nodes: sorted, roles, readiness, address, capacity and usage.
	if len(s.Nodes) != 2 || s.Nodes[0].Name != "pi-1" {
		t.Fatalf("nodes: %+v", s.Nodes)
	}
	n := s.Nodes[0]
	if !n.Ready || n.IP != "192.0.2.11" || strings.Join(n.Roles, ",") != "control-plane,master" || n.CPU.Capacity != 4000 ||
		n.CPU.Used != 250 || n.Memory.Used != 1<<30 || n.PodCapacity != 110 || n.Arch != "arm64" || n.Kubelet != "v1.34.1+k3s1" {
		t.Errorf("pi-1: %+v", n)
	}
	if s.Nodes[1].Ready || s.Nodes[1].CPU.Used != 0 || len(s.Nodes[1].Roles) != 0 {
		t.Errorf("pi-2: %+v", s.Nodes[1])
	}

	// Pods with usage; the Service picks its pod.
	if len(s.Pods) != 1 || s.Pods[0].CPU != 20 || s.Pods[0].Memory != 64<<20 || s.Pods[0].Status != "running" || s.Pods[0].App != "wiki" {
		t.Errorf("pods: %+v", s.Pods)
	}
	sv := s.Services[0]
	if sv.Type != "LoadBalancer" || sv.Addresses[0] != "192.0.2.210" || sv.Requested != "192.0.2.210" || sv.Pool != "default" ||
		len(sv.Pods) != 1 || sv.Ports[0].Port != 80 {
		t.Errorf("service: %+v", sv)
	}

	// Ingress: hosts, deduplicated backends, LAN-only and sign-in from middlewares.
	in := s.Ingresses[0]
	if !in.TLS || !in.LAN || !in.SSO || strings.Join(in.Hosts, ",") != "wiki.example.com,docs.example.com" || strings.Join(in.Backends, ",") != "wiki" {
		t.Errorf("ingress: %+v", in)
	}

	// Volumes: the bound capacity, else the request.
	vols := map[string]Volume{}
	for _, v := range s.Volumes {
		vols[v.Name] = v
	}
	if v := vols["data"]; v.Size != "2Gi" || v.StorageClass != "longhorn" || v.Phase != "Bound" {
		t.Errorf("data: %+v", v)
	}
	if v := vols["pending"]; v.Size != "5Gi" || v.StorageClass != "" {
		t.Errorf("pending: %+v", v)
	}

	if len(s.Events) != 1 || s.Events[0].Object != "Pod/wiki-abc" || s.Events[0].Count != 3 {
		t.Errorf("events: %+v", s.Events)
	}

	// Applications: sorted, kinds from labels, revisions, resources.
	apps := map[string]App{}
	for _, a := range s.Apps {
		apps[a.Name] = a
	}
	if s.Apps[0].Name != "balsa" {
		t.Errorf("apps not sorted: %v", s.Apps)
	}
	if a := apps["wiki"]; a.Kind != "tenant" || a.Revision != "abc123" || a.Resources != 2 || a.Sync != "Synced" || a.Namespace != "wiki" {
		t.Errorf("wiki: %+v", a)
	}
	if a := apps["metallb"]; a.Kind != "platform" || a.Message != "sync failed" || a.Operation != "Failed" || a.Revision != "def" {
		t.Errorf("metallb: %+v", a)
	}
	if apps["balsa"].Kind != "root" || apps["loose"].Kind != "other" || apps["loose"].Sync != "Unknown" {
		t.Errorf("balsa/loose: %+v %+v", apps["balsa"], apps["loose"])
	}

	// Pools: autoAssign defaults to true.
	pools := map[string]Pool{}
	for _, p := range s.Pools {
		pools[p.Name] = p
	}
	if !pools["default"].AutoAssign || pools["manual"].AutoAssign || pools["manual"].Addresses[0] != "192.0.2.250/32" {
		t.Errorf("pools: %+v", s.Pools)
	}

	// The router: its controller, forwards sorted by WAN port, a template
	// without the per-forward fields, and its firewall.
	r := s.Router
	if r == nil || r.Name != "home" || r.Address != "https://192.0.2.1" || r.Version != "9.4" || !r.Ready {
		t.Fatalf("router: %+v", r)
	}
	if len(r.Forwards) != 2 || r.Forwards[0].ID != "web-https" || r.Forwards[1].ID != "game" {
		t.Fatalf("forwards: %+v", r.Forwards)
	}
	if f := r.Forwards[0]; f.Name != "HTTPS" || f.ForwardPort != "" || !f.Enabled || !f.Ready || f.Protocol != "tcp" {
		t.Errorf("https forward: %+v", f)
	}
	if f := r.Forwards[1]; f.WANPort != "25565" || f.ForwardPort != "25566" || f.Enabled || f.Ready || f.Message != "port taken" || f.Protocol != "tcp_udp" || f.Name != "game" {
		t.Errorf("game forward: %+v", f)
	}
	if tpl := r.Template; tpl == nil || tpl.Kind != "PortForward" || tpl.Namespace != "router" || tpl.Spec["wanPort"] != nil || tpl.Spec["enabled"] != nil {
		t.Errorf("template: %+v", r.Template)
	}
	fw := r.Firewall
	if fw == nil || len(fw.Policies) != 1 || len(fw.Zones) != 1 || len(fw.Networks) != 1 {
		t.Fatalf("firewall: %+v", fw)
	}
	if p := fw.Policies[0]; p.Destination.Port != "443" || p.Destination.IPs[0] != "192.0.2.210" || !p.Ready {
		t.Errorf("policy: %+v", p)
	}
	if fw.Template == nil || fw.Template.Spec["controllerRef"] == nil {
		t.Errorf("policy template: %+v", fw.Template)
	}
	if s.Traffic != nil {
		t.Errorf("traffic without Traefik: %+v", s.Traffic)
	}
}

// Traffic comes from the Traefik pods' metrics port.
func TestKubeSnapshotTraffic(t *testing.T) {
	t.Parallel()
	var n atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		v := n.Add(10)
		fmt.Fprintf(w, "traefik_service_requests_total{code=\"200\",service=\"wiki-wiki-80@kubernetes\"} %d\n", v)
	}))
	defer srv.Close()
	k := fakeCluster(t, srv.URL)
	if _, err := k.Snapshot(context.Background()); err != nil {
		t.Fatal(err)
	}
	s, err := k.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if s.Traffic == nil {
		t.Fatalf("no traffic; warnings %v", s.Warnings)
	}
}

// Optional parts that fail become warnings; required ones fail the snapshot.
func TestKubeSnapshotFailures(t *testing.T) {
	t.Parallel()
	k := fakeCluster(t, "")
	k.raw = func(context.Context, string) ([]byte, error) { return nil, errors.New("no metrics-server") }
	k.dyn.(*dynamicfake.FakeDynamicClient).PrependReactor("list", "applications", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("no argo")
	})
	s, err := k.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(s.Warnings, "; ")
	if !strings.Contains(joined, "metrics: no metrics-server") || !strings.Contains(joined, "argocd: no argo") {
		t.Errorf("warnings: %v", s.Warnings)
	}
	if s.Nodes[0].CPU.Used != -1 || s.Pods[0].CPU != -1 {
		t.Errorf("unknown usage should be -1: %+v %+v", s.Nodes[0].CPU, s.Pods[0])
	}

	k2 := fakeCluster(t, "")
	k2.cs.(*fake.Clientset).PrependReactor("list", "nodes", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("forbidden")
	})
	if _, err := k2.Snapshot(context.Background()); err == nil || !strings.Contains(err.Error(), "nodes: forbidden") {
		t.Errorf("want a nodes error, got %v", err)
	}

	// A router whose forwards can't be listed, or whose firewall can't.
	k3 := fakeCluster(t, "")
	k3.dyn.(*dynamicfake.FakeDynamicClient).PrependReactor("list", "firewallzones", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("zones forbidden")
	})
	s, _ = k3.Snapshot(context.Background())
	if s.Router != nil || !strings.Contains(strings.Join(s.Warnings, ";"), "router: firewall: firewallzones: zones forbidden") {
		t.Errorf("router %+v, warnings %v", s.Router, s.Warnings)
	}
}

func TestKubeRouterVariants(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	// No router configured: nothing.
	k := fakeCluster(t, "")
	k.forwards, k.policies = nil, nil
	if r, err := k.router(ctx); r != nil || err != nil {
		t.Errorf("unconfigured: %+v %v", r, err)
	}
	// Only a firewall, no forwards, no controller, no zones or networks.
	k = fakeCluster(t, "")
	k.forwards, k.controller, k.zones, k.networks = nil, nil, nil, nil
	r, err := k.router(ctx)
	if err != nil || r == nil || r.Name != "router" || len(r.Forwards) != 0 || r.Firewall == nil || len(r.Firewall.Policies) != 1 || len(r.Firewall.Zones) != 0 {
		t.Errorf("firewall only: %+v %v", r, err)
	}
	// Forwards that can't be listed.
	k = fakeCluster(t, "")
	k.dyn.(*dynamicfake.FakeDynamicClient).PrependReactor("list", "portforwards", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("nope")
	})
	if _, err := k.router(ctx); err == nil {
		t.Error("want an error")
	}
	// A policy list that fails.
	k = fakeCluster(t, "")
	k.dyn.(*dynamicfake.FakeDynamicClient).PrependReactor("list", "firewallpolicies", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("nope")
	})
	if _, err := k.firewall(ctx); err == nil || !strings.Contains(err.Error(), "firewallpolicies") {
		t.Errorf("want a policies error, got %v", err)
	}
	k = fakeCluster(t, "")
	k.dyn.(*dynamicfake.FakeDynamicClient).PrependReactor("list", "networks", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("nope")
	})
	if _, err := k.firewall(ctx); err == nil || !strings.Contains(err.Error(), "networks") {
		t.Errorf("want a networks error, got %v", err)
	}
}

func TestKubeMetricsErrors(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, c := range []struct {
		name string
		raw  func(path string) ([]byte, error)
	}{
		{"nodes fail", func(string) ([]byte, error) { return nil, errors.New("x") }},
		{"nodes not json", func(string) ([]byte, error) { return []byte("<html>"), nil }},
		{"pods fail", func(p string) ([]byte, error) {
			if strings.HasSuffix(p, "nodes") {
				return []byte(`{"items":[]}`), nil
			}
			return nil, errors.New("x")
		}},
		{"pods not json", func(p string) ([]byte, error) {
			if strings.HasSuffix(p, "nodes") {
				return []byte(`{"items":[]}`), nil
			}
			return []byte("{"), nil
		}},
	} {
		k := &Kube{raw: func(_ context.Context, p string) ([]byte, error) { return c.raw(p) }}
		if _, _, err := k.metrics(ctx); err == nil {
			t.Errorf("%s: want an error", c.name)
		}
	}
}

func TestToEvents(t *testing.T) {
	t.Parallel()
	at := func(h int) metav1.Time { return metav1.NewTime(time.Date(2026, 1, 1, h, 0, 0, 0, time.UTC)) }
	items := []corev1.Event{
		{ObjectMeta: metav1.ObjectMeta{Name: "old"}, LastTimestamp: at(1)},
		{ObjectMeta: metav1.ObjectMeta{Name: "new"}, EventTime: metav1.NewMicroTime(at(5).Time)},
		{ObjectMeta: metav1.ObjectMeta{Name: "created", CreationTimestamp: at(3)}},
	}
	out := toEvents(items, 2)
	if len(out) != 2 || !out[0].Time.Equal(at(5).Time) || !out[1].Time.Equal(at(3).Time) {
		t.Errorf("events: %+v", out)
	}
}

func TestToPodStatuses(t *testing.T) {
	t.Parallel()
	deleting := metav1.Now()
	pod := func(phase corev1.PodPhase, mut func(p *corev1.Pod)) *corev1.Pod {
		p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "p", OwnerReferences: []metav1.OwnerReference{{Kind: "ReplicaSet", Name: "web-7d9f"}}},
			Spec:   corev1.PodSpec{Containers: []corev1.Container{{Name: "c"}}},
			Status: corev1.PodStatus{Phase: phase, ContainerStatuses: []corev1.ContainerStatus{{Name: "c"}}}}
		if mut != nil {
			mut(p)
		}
		return p
	}
	waiting := func(reason string) func(*corev1.Pod) {
		return func(p *corev1.Pod) {
			p.Status.ContainerStatuses[0].State.Waiting = &corev1.ContainerStateWaiting{Reason: reason}
		}
	}
	for _, c := range []struct {
		name        string
		p           *corev1.Pod
		status, why string
	}{
		{"terminating", pod(corev1.PodRunning, func(p *corev1.Pod) { p.DeletionTimestamp = &deleting }), "terminating", ""},
		{"completed", pod(corev1.PodSucceeded, nil), "completed", ""},
		{"failed", pod(corev1.PodFailed, func(p *corev1.Pod) { p.Status.Reason = "Evicted" }), "error", "Evicted"},
		{"crash", pod(corev1.PodRunning, waiting("CrashLoopBackOff")), "crash", "CrashLoopBackOff"},
		{"terminated error", pod(corev1.PodRunning, func(p *corev1.Pod) {
			p.Status.ContainerStatuses[0].State.Terminated = &corev1.ContainerStateTerminated{Reason: "Error"}
		}), "crash", "Error"},
		{"image", pod(corev1.PodPending, waiting("ImagePullBackOff")), "error", "ImagePullBackOff"},
		{"config", pod(corev1.PodPending, waiting("CreateContainerConfigError")), "error", "CreateContainerConfigError"},
		{"unschedulable", pod(corev1.PodPending, func(p *corev1.Pod) {
			p.Status.Conditions = []corev1.PodCondition{{Type: corev1.PodScheduled, Status: corev1.ConditionFalse, Reason: "Unschedulable"}}
		}), "pending", "Unschedulable"},
		{"creating", pod(corev1.PodRunning, waiting("ContainerCreating")), "starting", ""},
		{"running", pod(corev1.PodRunning, func(p *corev1.Pod) { p.Status.ContainerStatuses[0].Ready = true }), "running", ""},
	} {
		got := toPod(c.p, nil)
		if got.Status != c.status || got.Reason != c.why {
			t.Errorf("%s: %s/%s, want %s/%s", c.name, got.Status, got.Reason, c.status, c.why)
		}
		if got.App != "web" {
			t.Errorf("%s: app %q from its ReplicaSet", c.name, got.App)
		}
	}
	// The app's name, by label, owner, or the pod's own name.
	for _, c := range []struct {
		p    *corev1.Pod
		want string
	}{
		{&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "x", Labels: map[string]string{"k8s-app": "dns"}}}, "dns"},
		{&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "x", OwnerReferences: []metav1.OwnerReference{{Kind: "StatefulSet", Name: "db"}}}}, "db"},
		{&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "bare"}}, "bare"},
	} {
		if got := podApp(c.p); got != c.want {
			t.Errorf("podApp: %q, want %q", got, c.want)
		}
	}
}

func TestToServiceHostnameAndNoSelector(t *testing.T) {
	t.Parallel()
	s := toService(&corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: "ext", Annotations: map[string]string{"metallb.universe.tf/loadBalancerIPs": "192.0.2.5", "metallb.universe.tf/address-pool": "old"}},
		Spec:       corev1.ServiceSpec{Type: corev1.ServiceTypeLoadBalancer},
		Status:     corev1.ServiceStatus{LoadBalancer: corev1.LoadBalancerStatus{Ingress: []corev1.LoadBalancerIngress{{Hostname: "lb.example.com"}, {}}}},
	}, []corev1.Pod{{ObjectMeta: metav1.ObjectMeta{Name: "any"}}})
	if len(s.Addresses) != 1 || s.Addresses[0] != "lb.example.com" || s.Requested != "192.0.2.5" || s.Pool != "old" || len(s.Pods) != 0 {
		t.Errorf("service: %+v", s)
	}
}

func TestNewKubeNoConfig(t *testing.T) {
	t.Setenv("KUBECONFIG", t.TempDir()+"/missing")
	if _, err := newKube(t.TempDir()+"/missing", "argocd"); err == nil {
		t.Error("want an error with no kubeconfig")
	}
}

func TestNewKubeFromKubeconfig(t *testing.T) {
	// An API server that only answers the version and the metrics lists.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/version":
			fmt.Fprint(w, `{"gitVersion":"v1.34.1+k3s1"}`)
		case "/apis/metrics.k8s.io/v1beta1/nodes", "/apis/metrics.k8s.io/v1beta1/pods":
			fmt.Fprint(w, `{"items":[]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	cfg := t.TempDir() + "/kubeconfig"
	kc := fmt.Sprintf("apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: %q}}]\nusers: [{name: u, user: {token: t}}]\ncontexts: [{name: x, context: {cluster: c, user: u}}]\ncurrent-context: x\n", srv.URL)
	if err := writeFile(cfg, kc); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBERNETES_SERVICE_HOST", "") // not in a cluster
	k, err := newKube(cfg, "argocd")
	if err != nil {
		t.Fatal(err)
	}
	if k.version != "v1.34.1+k3s1" {
		t.Errorf("version %q", k.version)
	}
	if _, _, err := k.metrics(context.Background()); err != nil {
		t.Errorf("metrics through the real REST client: %v", err)
	}
}

func writeFile(path, content string) error { return os.WriteFile(path, []byte(content), 0o600) }
