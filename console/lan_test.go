package main

import (
	"reflect"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestApplyMACs(t *testing.T) {
	nodes := []corev1.Node{
		{ObjectMeta: metav1.ObjectMeta{Name: "mac-a", Annotations: map[string]string{annSkiffMACs: "AA:00:00:00:00:01, aa:00:00:00:00:02"}}},
		{ObjectMeta: metav1.ObjectMeta{Name: "mac-b", Annotations: map[string]string{annSkiffMACs: "aa:00:00:00:00:03", annMACs: "aa:00:00:00:00:04"}}},
		{ObjectMeta: metav1.ObjectMeta{Name: "kube0"}},
	}
	out := []Node{{Name: "mac-a"}, {Name: "mac-b"}, {Name: "kube0"}}
	applyMACs(nodes, out)
	if want := []string{"aa:00:00:00:00:01", "aa:00:00:00:00:02"}; !reflect.DeepEqual(out[0].MACs, want) {
		t.Errorf("mac-a: %v, want %v", out[0].MACs, want)
	}
	if want := []string{"aa:00:00:00:00:04"}; !reflect.DeepEqual(out[1].MACs, want) {
		t.Errorf("mac-b (balsa's annotation first): %v, want %v", out[1].MACs, want)
	}
	if out[2].MACs != nil {
		t.Errorf("kube0: %v", out[2].MACs)
	}
}

func TestApplyLAN(t *testing.T) {
	s := &Snapshot{
		Nodes: []Node{
			{Name: "kube0", IP: "192.0.2.10"},
			// In through a tunnel, at home on the Wi-Fi: found by its MAC.
			{Name: "mac-a", IP: "100.64.0.10", MACs: []string{"aa:00:00:00:00:01"}, VPN: &NodeVPN{Kind: "wireguard"}},
			// Away: the router doesn't list it.
			{Name: "mac-b", IP: "100.64.0.11", MACs: []string{"aa:00:00:00:00:09"}, VPN: &NodeVPN{Kind: "wireguard"}},
		},
		Network: &LAN{Devices: []NetDevice{
			{Name: "Core", Ports: []NetPort{
				// The uplink to the rack switch lists kube0 too.
				{Idx: 1, Name: "Rack", Clients: []NetClient{{MAC: "00:00:5e:00:53:10", IP: "192.0.2.10"}, {MAC: "00:00:5e:00:53:11", IP: "192.0.2.11"}}},
			}},
			{Name: "Rack", Ports: []NetPort{
				{Idx: 4, Name: "kube0", Clients: []NetClient{{MAC: "00:00:5e:00:53:10", IP: "192.0.2.10"}}},
			}},
			{Name: "Office AP", Clients: []NetClient{
				{MAC: "AA:00:00:00:00:01", IP: "198.51.100.42", Name: "Mac", ESSID: "home"},
				{MAC: "00:00:5e:00:53:20", IP: "198.51.100.43", Name: "phone", ESSID: "home"},
			}},
		}},
	}
	applyLAN(s)
	if want := (&NodeLAN{IP: "192.0.2.10", MAC: "00:00:5e:00:53:10", Device: "Rack", Wired: true, Port: 4, PortName: "kube0"}); !reflect.DeepEqual(s.Nodes[0].LAN, want) {
		t.Errorf("kube0: %+v, want %+v (the port with fewest clients)", s.Nodes[0].LAN, want)
	}
	if want := (&NodeLAN{IP: "198.51.100.42", MAC: "aa:00:00:00:00:01", Device: "Office AP", ESSID: "home"}); !reflect.DeepEqual(s.Nodes[1].LAN, want) {
		t.Errorf("mac-a: %+v, want %+v", s.Nodes[1].LAN, want)
	}
	if s.Nodes[2].LAN != nil {
		t.Errorf("mac-b: %+v, want none", s.Nodes[2].LAN)
	}
	ap := s.Network.Devices[2].Clients
	if ap[0].Node != "mac-a" || ap[1].Node != "" {
		t.Errorf("AP clients' nodes: %q %q", ap[0].Node, ap[1].Node)
	}
}

func TestApplyLANNoNetwork(t *testing.T) {
	s := &Snapshot{Nodes: []Node{{Name: "kube0", IP: "192.0.2.10"}}}
	applyLAN(s)
	if s.Nodes[0].LAN != nil {
		t.Fatal("LAN set with no network")
	}
}
