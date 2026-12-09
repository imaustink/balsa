package main

import (
	"strings"

	corev1 "k8s.io/api/core/v1"
)

// Where a node is on the network: the router's client lists (each access
// point's and each switch port's) say, matched by the node's address or by
// its hardware addresses. The second finds a node whose own address isn't
// one the router hands out: a Mac in through a WireGuard tunnel, at home on
// the Wi-Fi.
const (
	// annMACs lists a node's hardware addresses on a network now,
	// "00:00:5e:00:53:01,...". Set it (or have an agent keep it) for a node
	// the console should find by them.
	annMACs = "balsa.imaustink.github.io/macs"
	// skiff keeps the same on each Mac.
	annSkiffMACs = "skiff.kurpuis.com/macs"
)

// applyMACs reads each node's hardware addresses from its annotations,
// balsa's first.
func applyMACs(nodes []corev1.Node, out []Node) {
	byName := map[string]int{}
	for i := range out {
		byName[out[i].Name] = i
	}
	for _, n := range nodes {
		i, ok := byName[n.Name]
		if !ok {
			continue
		}
		v := n.Annotations[annMACs]
		if v == "" {
			v = n.Annotations[annSkiffMACs]
		}
		out[i].MACs = parseMACs(v)
	}
}

func parseMACs(v string) []string {
	var out []string
	for _, m := range strings.Split(v, ",") {
		if m = strings.ToLower(strings.TrimSpace(m)); m != "" {
			out = append(out, m)
		}
	}
	return out
}

// applyLAN finds each node among the router's clients, by its address or
// one of its hardware addresses, and says where: node.LAN, and the client's
// Node. A wired one is put on the port with the fewest clients (an uplink
// lists everything behind it); otherwise the first client that matches wins.
func applyLAN(s *Snapshot) {
	if s.Network == nil {
		return
	}
	byIP, byMAC := map[string]int{}, map[string]int{}
	for i, n := range s.Nodes {
		if n.IP != "" {
			byIP[n.IP] = i
		}
		for _, m := range n.MACs {
			byMAC[m] = i
		}
	}
	if len(byIP)+len(byMAC) == 0 {
		return
	}
	find := func(c *NetClient) (int, bool) {
		if i, ok := byMAC[strings.ToLower(c.MAC)]; ok {
			return i, true
		}
		i, ok := byIP[c.IP]
		return i, ok && c.IP != ""
	}
	share := map[int]int{} // how many clients the port it's on has
	at := func(c *NetClient, l NodeLAN, n int) {
		i, ok := find(c)
		if !ok {
			return
		}
		if c.Node == "" {
			c.Node = s.Nodes[i].Name
		}
		if cur := s.Nodes[i].LAN; cur == nil || (cur.Wired && l.Wired && n < share[i]) {
			l.IP, l.MAC = c.IP, strings.ToLower(c.MAC)
			s.Nodes[i].LAN, share[i] = &l, n
		}
	}
	for di := range s.Network.Devices {
		d := &s.Network.Devices[di]
		for pi := range d.Ports {
			p := &d.Ports[pi]
			for ci := range p.Clients {
				at(&p.Clients[ci], NodeLAN{Device: d.Name, Port: p.Idx, PortName: p.Name, Wired: true}, len(p.Clients))
			}
		}
		for ci := range d.Clients {
			c := &d.Clients[ci]
			at(c, NodeLAN{Device: d.Name, ESSID: c.ESSID}, 0)
		}
	}
}
