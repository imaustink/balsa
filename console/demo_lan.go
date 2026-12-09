package main

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// The demo's LAN: a gateway, a PoE switch the Pis run off, and an access
// point. The NUC isn't on PoE: it's on a smart plug (demoPower).

var demoPower = &PowerConfig{Nodes: map[string]NodePowerConfig{
	"nuc-01": {Cycle: &Outlet{URL: "http://plug-nuc-01.lan.example/relay/0?turn=off&timer=5", Method: "GET"}},
}}

func demoLAN(now time.Time) *LAN {
	up := func(days float64) int64 { return int64(days * 86400) }
	at := now.UTC().Add(-20 * time.Second)
	sw := NetDevice{
		ID: "switch-rack", Namespace: "unifi", Name: "Rack switch", MAC: "00:00:5e:00:53:02",
		Model: "USW Pro 8 PoE", Type: "usw", State: "Connected", Version: "7.1.26.15869", IP: "192.0.2.2",
		Upgradable: true, UpgradeTo: "7.2.123.16565", Uptime: up(41.2), Ready: true, ObservedAt: &at,
	}
	for i, n := range demoNodes {
		p := NetPort{Idx: i + 1, Name: "Port " + fmt.Sprint(i+1), Up: true, Speed: 1000}
		if strings.HasPrefix(n.name, "pi-") {
			p.PoE = &PoE{Mode: "auto", PowerW: fmt.Sprintf("%.2f", 5.1+float64(hash(n.name)%120)/100*wobble(n.name+"poe", now))}
			p.Name = n.name
		} else {
			p.Speed = 2500
			p.Name = n.name
		}
		p.Clients = []NetClient{{MAC: demoMAC(n.name), IP: n.ip, Name: n.name}}
		sw.Ports = append(sw.Ports, p)
	}
	sw.Ports = append(sw.Ports,
		NetPort{Idx: 6, Name: "Port 6", PoE: &PoE{Mode: "auto"}},
		NetPort{Idx: 7, Name: "Access point", Up: true, Speed: 1000, PoE: &PoE{Mode: "auto", PowerW: "6.40"},
			Clients: []NetClient{{MAC: "00:00:5e:00:53:03", IP: "192.0.2.3", Name: "Hallway AP"}}},
		NetPort{Idx: 8, Name: "Uplink", Up: true, Speed: 10000,
			Clients: []NetClient{{MAC: "00:00:5e:00:53:01", IP: "192.0.2.1", Name: "Gateway"}}},
	)
	gw := NetDevice{
		ID: "gateway", Namespace: "unifi", Name: "Gateway", MAC: "00:00:5e:00:53:01",
		Model: "Dream Machine Pro", Type: "udm", State: "Connected", Version: "4.3.6", IP: "192.0.2.1",
		Uptime: up(63.9), Ready: true, ObservedAt: &at,
		Ports: []NetPort{
			{Idx: 1, Name: "Rack switch", Up: true, Speed: 10000, Clients: []NetClient{{MAC: sw.MAC, IP: sw.IP, Name: sw.Name}}},
			{Idx: 2, Name: "Desk", Up: true, Speed: 1000, Clients: []NetClient{{MAC: "00:00:5e:00:53:50", IP: "192.0.2.50", Name: "workstation"}}},
			{Idx: 9, Name: "WAN", Up: true, Speed: 1000},
		},
	}
	ap := NetDevice{
		ID: "ap-hallway", Namespace: "unifi", Name: "Hallway AP", MAC: "00:00:5e:00:53:03",
		Model: "U6 Lite", Type: "uap", State: "Connected", Version: "6.6.77.15402", IP: "192.0.2.3",
		Uptime: up(12.4), Ready: true, ObservedAt: &at,
	}
	for i, c := range []struct{ name, essid string }{
		{"phone", "home"}, {"laptop", "home"}, {"tablet", "home"}, {"thermostat", "iot"}, {"tv", "iot"}, {"doorbell", "iot"},
	} {
		w := wobble(c.name+"rx", now)
		ap.Clients = append(ap.Clients, NetClient{
			MAC: demoMAC(c.name), IP: fmt.Sprintf("192.0.2.%d", 100+i), Name: c.name, ESSID: c.essid,
			Signal: -45 - int64(hash(c.name)%30), RxBytes: int64(float64(hash(c.name)%900+20) * 1e6 * w), TxBytes: int64(float64(hash(c.name)%90+5) * 1e6 * w),
		})
	}
	// mac-02, at home on the Default network.
	ap.Clients = append(ap.Clients, NetClient{MAC: demoMAC("mac-02"), IP: "198.51.100.42", Name: "Mac", ESSID: "home", Signal: -52,
		RxBytes: int64(310e6 * wobble("mac-02rx", now)), TxBytes: int64(45e6 * wobble("mac-02tx", now))})
	return &LAN{
		Devices: []NetDevice{gw, sw, ap},
		WAN: &WAN{
			Up: true, IP: "198.51.100.23", ISP: "Example Fiber", Availability: "99.98",
			LatencyMs:   int64(9 + 4*wobble("latency", now)),
			DownloadBps: int64(38e6 * wobble("down", now)), UploadBps: int64(6e6 * wobble("up", now)),
			Uptime: up(63.9),
		},
		Wired: len(demoNodes) + 1, Wireless: len(ap.Clients),
		// Two ways in from away: WireGuard, which the Mac comes in by
		// (it stands on the grid as its node), and Teleport.
		RemoteAccess: []RemoteServer{
			{Type: "teleport", Name: "Teleport", Subnet: "100.64.1.1/24", Clients: []RemoteClient{
				{Name: "travel-router", IP: "100.64.1.6", Uptime: 583, RxBytes: int64(55e6 * wobble("tp-rx", now)), TxBytes: int64(264e6 * wobble("tp-tx", now))},
			}},
			{Type: "wireguard", Name: "WireGuard", Subnet: "100.64.0.1/24", Port: 51820, Clients: []RemoteClient{
				{Name: "mac-01", IP: "100.64.0.10", Uptime: 86400 * 3, RxBytes: 9e9, TxBytes: 2e9},
				{Name: "phone", IP: "100.64.0.12", Uptime: 1260, RxBytes: int64(12e6 * wobble("wg-rx", now)), TxBytes: int64(3e6 * wobble("wg-tx", now))},
			}},
		},
	}
}

func demoMAC(name string) string {
	h := hash(name)
	return fmt.Sprintf("00:00:5e:00:53:%02x", byte(h))
}

// demoSites: every site answers, but one is slow and one is down.
func demoSites(s *Snapshot, now time.Time) []SiteCheck {
	var out []SiteCheck
	for _, t := range siteTargets(s.Ingresses) {
		r := SiteCheck{Host: t.host, URL: t.url, Up: true, Code: 200, Ms: int64(40 + float64(hash(t.host)%160)*wobble(t.host+"ms", now)), Checked: now.UTC().Add(-time.Duration(hash(t.host)%50) * time.Second)}
		switch {
		case strings.HasPrefix(t.host, "prometheus."):
			r.Ms = 1900
		case strings.HasPrefix(t.host, "alertmanager."):
			r.Up, r.Code, r.Error = false, 502, "Bad Gateway"
		}
		if r.Up && hash(t.host)%3 == 0 {
			r.Code = 302 // a sign-in
		}
		out = append(out, r)
	}
	return out
}

// demoRecords: the public DNS records the demo keeps in git: the home's
// address, a CNAME to it for each public site, and an A record to the
// ingress's LAN address for each LAN-only one.
func demoRecords(s *Snapshot) []DNSRecord {
	lab := "lab." + demoDomain
	out := []DNSRecord{{Name: lab, Type: "A", Targets: []string{"198.51.100.23"}, TTL: 300, Endpoint: "external-dns/home-ip", Synced: true}}
	seen := map[string]bool{}
	for _, in := range s.Ingresses {
		for _, h := range in.Hosts {
			if seen[h] {
				continue
			}
			seen[h] = true
			if in.LAN {
				out = append(out, DNSRecord{Name: h, Type: "A", Targets: []string{"192.0.2.200"}, TTL: 300, Endpoint: "external-dns/lan-only", Synced: true})
			} else {
				out = append(out, DNSRecord{Name: h, Type: "CNAME", Targets: []string{lab}, TTL: 300, Endpoint: "external-dns/public-apps", Synced: true})
			}
		}
	}
	out = append(out, DNSRecord{Name: "docs." + demoDomain, Type: "CNAME", Targets: []string{"example.github.io"}, TTL: 300, Endpoint: "external-dns/third-party", Synced: true})
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}
