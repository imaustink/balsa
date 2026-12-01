package main

import (
	"context"
	"crypto/sha1"
	"fmt"
	"sort"
	"strings"

	"sigs.k8s.io/yaml"
)

// The demo's network: Blocky's values file, a zone-based firewall with the
// servers on a VLAN of their own, and DNS answers worked out from the file.

const demoDNSFile = "balsa/blocky/values.yaml"

const demoDNSValues = `# Blocky's config for this cluster, merged over balsa's defaults.
config:
  # Names the router knows (DHCP hostnames) go to it.
  conditional:
    mapping:
      lan: 198.51.100.1
      100.51.198.in-addr.arpa: 198.51.100.1
  clientLookup:
    upstream: 198.51.100.1
  # Our own names.
  customDNS:
    mapping:
      nas.home.arpa: 198.51.100.30
      printer.home.arpa: 198.51.100.31
      # The LAN reaches the cluster directly, not through the router.
      grafana.example.com: 192.0.2.200
`

var (
	demoNetworks = []Network{
		{ID: "default", Name: "Default", Subnet: "198.51.100.1/24", Purpose: "corporate"},
		{ID: "servers", Name: "Servers", Subnet: "192.0.2.1/24", VLAN: 4, Purpose: "corporate"},
		{ID: "iot", Name: "IoT", Subnet: "203.0.113.1/25", VLAN: 20, Purpose: "corporate"},
		{ID: "guest", Name: "Guest", Subnet: "203.0.113.129/25", VLAN: 30, Purpose: "guest"},
	}
	demoZones = []Zone{
		{ID: "servers", Name: "Servers", Networks: []string{"Servers"}, Ready: true},
		{ID: "iot", Name: "IoT", Networks: []string{"IoT"}, Ready: true},
	}
	demoPolicies = []Policy{
		{ID: "servers-to-internal", Namespace: "router", Name: "servers-to-internal", Enabled: true, Action: "ALLOW", Protocol: "all", Mode: "Manage", Ready: true,
			Source: Endpoint{Zone: "Servers"}, Destination: Endpoint{Zone: "Internal"}},
		{ID: "internal-to-cluster", Namespace: "router", Name: "internal-to-cluster", Enabled: true, Action: "ALLOW", Protocol: "all", Mode: "Manage", Ready: true,
			Source: Endpoint{Zone: "Internal"}, Destination: Endpoint{Zone: "Servers", IPs: []string{"192.0.2.200-192.0.2.249", "192.0.2.4"}}},
		{ID: "internal-to-bastion", Namespace: "router", Name: "internal-to-bastion", Enabled: true, Action: "ALLOW", Protocol: "tcp", Mode: "Manage", Ready: true,
			Source: Endpoint{Zone: "Internal"}, Destination: Endpoint{Zone: "Servers", IPs: []string{"192.0.2.11"}, Port: "22"}},
		{ID: "iot-to-home-assistant", Namespace: "router", Name: "iot-to-home-assistant", Enabled: true, Action: "ALLOW", Protocol: "tcp", Mode: "Manage", Ready: true,
			Source: Endpoint{Zone: "IoT"}, Destination: Endpoint{Zone: "Servers", IPs: []string{"192.0.2.210"}, Port: "8123"}},
		{ID: "iot-no-internet", Namespace: "router", Name: "iot-no-internet", Enabled: false, Action: "BLOCK", Protocol: "all", Mode: "Manage", Ready: true,
			Source: Endpoint{Zone: "IoT"}, Destination: Endpoint{Zone: "External"}},
		{ID: "external-port-forwards", Namespace: "router", Name: "external-port-forwards", Enabled: true, Action: "ALLOW", Protocol: "tcp", Mode: "Manage", Ready: true,
			Source: Endpoint{Zone: "External"}, Destination: Endpoint{Zone: "Servers", IPs: []string{"192.0.2.4", "192.0.2.11"}, Port: "22,80,443"}},
	}
	demoPolicyTemplate = &ForwardTemplate{
		APIVersion: "router.example.com/v1alpha1", Kind: "FirewallPolicy", Namespace: "router",
		Spec: map[string]any{"controllerRef": map[string]any{"name": "gateway"}, "mode": "Manage", "deletionPolicy": "Orphan"},
	}
)

const demoGuestPolicy = `# Firewall policy, staged by balsa console.
apiVersion: router.example.com/v1alpha1
kind: FirewallPolicy
metadata:
  name: guest-to-printer
  namespace: router
spec:
  controllerRef:
    name: gateway
  mode: Manage
  deletionPolicy: Delete
  name: guest-to-printer
  action: ALLOW
  protocol: tcp
  source:
    zone: Hotspot
  destination:
    zone: Internal
    ips: [198.51.100.31]
    port: "631,9100"
  enabled: true
`

func (d *Demo) setPolicy(name, content string) {
	p := demoForwardsPath + "/" + PolicyPrefix + name + ".yaml"
	d.policies[name] = AppFile{Name: name, Path: p, SHA: fmt.Sprintf("%x", sha1.Sum([]byte(content))), Content: content}
}

func (d *Demo) setDNS(content string) {
	d.dns = AppFile{Name: "values.yaml", Path: demoDNSFile, SHA: fmt.Sprintf("%x", sha1.Sum([]byte(content))), Content: content}
}

// demoPolicy reads a policy file the way the operator would apply it.
func demoPolicy(content string) (Policy, bool) {
	var o struct {
		Metadata struct{ Name, Namespace string }
		Spec     struct {
			Name, Action, Protocol, Mode string
			Enabled                      *bool
			Logging                      bool
			Source, Destination          Endpoint
		}
	}
	if yaml.Unmarshal([]byte(content), &o) != nil || o.Metadata.Name == "" {
		return Policy{}, false
	}
	return Policy{
		ID: o.Metadata.Name, Namespace: o.Metadata.Namespace, Name: firstNonEmpty(o.Spec.Name, o.Metadata.Name),
		Enabled: o.Spec.Enabled == nil || *o.Spec.Enabled, Action: o.Spec.Action, Protocol: firstNonEmpty(o.Spec.Protocol, "all"),
		Source: o.Spec.Source, Destination: o.Spec.Destination, Logging: o.Spec.Logging, Mode: o.Spec.Mode, Ready: true,
	}, true
}

func (d *Demo) firewall() *Firewall {
	fw := &Firewall{
		Zones: append([]Zone{}, demoZones...), Networks: append([]Network{}, demoNetworks...),
		Policies: append([]Policy{}, demoPolicies...), Template: demoPolicyTemplate,
	}
	for _, f := range d.policies {
		if p, ok := demoPolicy(f.Content); ok {
			fw.Policies = append(fw.Policies, p)
		}
	}
	sort.Slice(fw.Policies, func(i, j int) bool { return fw.Policies[i].ID < fw.Policies[j].ID })
	return fw
}

// Resolve answers from the demo's Blocky file (customDNS, matching
// subdomains too, as Blocky does) and a pretend internet.
func (d *Demo) Resolve(ctx context.Context, names []string) DNSAnswers {
	d.mu.Lock()
	var v struct {
		Config struct {
			CustomDNS struct {
				Mapping map[string]string `json:"mapping"`
			} `json:"customDNS"`
		} `json:"config"`
	}
	_ = yaml.Unmarshal([]byte(d.dns.Content), &v)
	d.mu.Unlock()
	mapping := v.Config.CustomDNS.Mapping

	public := func(n string) Lookup {
		if n == demoDomain || strings.HasSuffix(n, "."+demoDomain) {
			// LAN-only names are published with their private address.
			for _, lan := range []string{"prometheus", "alertmanager", "longhorn", "vault"} {
				if n == lan+"."+demoDomain {
					return Lookup{Addrs: []string{"192.0.2.200"}}
				}
			}
			return Lookup{Addrs: []string{"198.18.0.77"}}
		}
		if strings.HasSuffix(n, ".home.arpa") || strings.HasSuffix(n, ".lan") {
			return Lookup{NX: true}
		}
		return Lookup{Addrs: []string{fmt.Sprintf("198.18.%d.%d", hash(n)%200, hash(n+"x")%250+1)}}
	}
	out := DNSAnswers{Server: "blocky.blocky-system.svc:53", Public: "1.1.1.1:53"}
	for _, n := range names {
		a := Answer{Name: n}
		pub := public(n)
		a.Public = &pub
		a.LAN = pub
		// The longest mapped suffix wins.
		best := ""
		for k := range mapping {
			if (n == k || strings.HasSuffix(n, "."+k)) && len(k) > len(best) {
				best = k
			}
		}
		if best != "" {
			l := Lookup{}
			for _, x := range strings.Split(mapping[best], ",") {
				x = strings.TrimSpace(x)
				if t, ok := strings.CutPrefix(x, "CNAME("); ok {
					l.CNAME = strings.TrimSuffix(t, ")")
					l.Addrs = public(l.CNAME).Addrs
				} else if x != "" {
					l.Addrs = append(l.Addrs, x)
				}
			}
			a.LAN = l
		}
		out.Answers = append(out.Answers, a)
	}
	return out
}
