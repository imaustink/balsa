package main

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func macWireGuard(name string, spec, status map[string]any) unstructured.Unstructured {
	u := unstructured.Unstructured{Object: map[string]any{"spec": spec, "status": status}}
	u.SetNamespace("mac-system")
	u.SetName(name)
	return u
}

func TestApplyVPN(t *testing.T) {
	node := func(name string, ann map[string]string) corev1.Node {
		return corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: name, Annotations: ann}}
	}
	nodes := []corev1.Node{
		node("pi-01", nil),
		node("mac-01", nil),
		node("mac-02", nil),
		node("cloud-01", map[string]string{annVPN: "tailscale", annVPNAddress: "100.64.0.7"}),
	}
	out := []Node{{Name: "pi-01"}, {Name: "mac-01"}, {Name: "mac-02"}, {Name: "cloud-01"}}
	spec := map[string]any{
		"name": "home", "addresses": []any{"100.64.0.10/32"},
		"peers": []any{map[string]any{"publicKey": "x", "endpoint": "vpn.example.com:51820", "allowedIPs": []any{"192.0.2.0/24", "198.51.100.0/24"}}},
	}
	tunnels := []unstructured.Unstructured{
		macWireGuard("macs", spec, map[string]any{"nodes": []any{
			map[string]any{"name": "mac-01", "phase": "Applied", "message": "public key abc"},
			map[string]any{"name": "mac-02", "phase": "Failed", "message": "wg-quick: no such interface"},
			map[string]any{"name": "cloud-01", "phase": "Applied"}, // its annotation wins
			map[string]any{"name": "gone", "phase": "Applied"},     // not a node
		}}),
		macWireGuard("off", map[string]any{"name": "old", "ensure": "absent"}, map[string]any{"nodes": []any{
			map[string]any{"name": "pi-01", "phase": "Applied"},
		}}),
	}
	applyVPN(tunnels, nodes, out)

	if out[0].VPN != nil {
		t.Errorf("pi-01: an absent tunnel isn't a VPN: %+v", out[0].VPN)
	}
	m := out[1].VPN
	if m == nil || m.Kind != "wireguard" || m.Name != "home" || m.Address != "100.64.0.10/32" || m.Endpoint != "vpn.example.com:51820" ||
		len(m.Networks) != 2 || m.Phase != "Applied" || m.From != "MacWireGuard mac-system/macs" {
		t.Errorf("mac-01: %+v", m)
	}
	if f := out[2].VPN; f == nil || f.Phase != "Failed" || f.Message != "wg-quick: no such interface" {
		t.Errorf("mac-02: %+v", f)
	}
	if c := out[3].VPN; c == nil || c.Kind != "tailscale" || c.Address != "100.64.0.7" || c.Phase != "" || c.From != "annotation "+annVPN {
		t.Errorf("cloud-01: %+v", c)
	}
}
