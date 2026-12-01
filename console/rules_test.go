package main

import (
	"context"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestValidateRouterAndDNSChanges(t *testing.T) {
	rules := Rules{
		AppsPath: "apps", RouterPath: "router", DNSFile: "balsa/blocky/values.yaml",
		RouterKinds: []RouterKind{
			{Prefix: ForwardPrefix, APIVersion: "example.com/v1alpha1", Kind: "PortForward"},
			{Prefix: PolicyPrefix, APIVersion: "example.com/v1alpha1", Kind: "FirewallPolicy"},
		},
	}
	obj := func(kind, name string) string {
		return "# Staged by balsa console.\n---\napiVersion: example.com/v1alpha1\nkind: " + kind + "\nmetadata:\n  name: " + name + "\nspec: {}\n"
	}
	cases := []struct {
		name    string
		rules   Rules
		changes []FileChange
		want    string
	}{
		{"forward", rules, []FileChange{{Path: "router/portforward-game.yaml", Content: obj("PortForward", "game")}}, ""},
		{"forward with its app", rules, []FileChange{{Path: "apps/web.yaml", Content: "name: web\nimage: nginx\n"}, {Path: "router/portforward-game.yaml", Content: obj("PortForward", "game")}}, ""},
		{"forward delete", rules, []FileChange{{Path: "router/portforward-game.yaml", Delete: true}}, ""},
		{"policy", rules, []FileChange{{Path: "router/firewall-lan-to-nas.yaml", Content: obj("FirewallPolicy", "lan-to-nas")}}, ""},
		{"policy delete", rules, []FileChange{{Path: "router/firewall-lan-to-nas.yaml", Delete: true}}, ""},
		{"policy as a forward", rules, []FileChange{{Path: "router/portforward-x.yaml", Content: obj("FirewallPolicy", "x")}}, "only example.com/v1alpha1 PortForward"},
		{"forward as a policy", rules, []FileChange{{Path: "router/firewall-x.yaml", Content: obj("PortForward", "x")}}, "only example.com/v1alpha1 FirewallPolicy"},
		{"not ours", rules, []FileChange{{Path: "router/030-port-forwards.yaml", Delete: true}}, "firewall-<name>.yaml"},
		{"name mismatch", rules, []FileChange{{Path: "router/firewall-a.yaml", Content: obj("FirewallPolicy", "b")}}, `metadata.name must be "a"`},
		{"other kind", rules, []FileChange{{Path: "router/firewall-a.yaml", Content: obj("ClusterRoleBinding", "a")}}, "only example.com/v1alpha1 FirewallPolicy"},
		{"two objects", rules, []FileChange{{Path: "router/firewall-a.yaml", Content: obj("FirewallPolicy", "a") + "---\n" + obj("FirewallPolicy", "a")}}, "one object"},
		{"nested", rules, []FileChange{{Path: "router/x/firewall-a.yaml", Content: obj("FirewallPolicy", "a")}}, "only apps/"},
		{"bad policy name", rules, []FileChange{{Path: "router/firewall-A.yaml", Content: obj("FirewallPolicy", "A")}}, "DNS label"},
		{"no policies known", Rules{AppsPath: "apps", RouterPath: "router", RouterKinds: rules.RouterKinds[:1]},
			[]FileChange{{Path: "router/firewall-a.yaml", Content: obj("FirewallPolicy", "a")}}, "only writes portforward-<name>.yaml"},
		{"no router", Rules{AppsPath: "apps"}, []FileChange{{Path: "router/portforward-game.yaml", Content: obj("PortForward", "game")}}, "only apps/"},

		{"dns", rules, []FileChange{{Path: "balsa/blocky/values.yaml", Content: "config:\n  customDNS:\n    mapping:\n      nas.lan: 192.0.2.30\n"}}, ""},
		{"dns, empty", rules, []FileChange{{Path: "balsa/blocky/values.yaml", Content: "# nothing yet\n"}}, ""},
		{"dns delete", rules, []FileChange{{Path: "balsa/blocky/values.yaml", Delete: true}}, "not deleted"},
		{"dns config not a map", rules, []FileChange{{Path: "balsa/blocky/values.yaml", Content: "config: [a]\n"}}, "config must be a map"},
		{"dns not yaml", rules, []FileChange{{Path: "balsa/blocky/values.yaml", Content: "config: [a\n"}}, "not YAML"},
		{"dns, another file", rules, []FileChange{{Path: "balsa/cluster.yaml", Content: "config: {}\n"}}, "only apps/"},
		{"dns, traversal", rules, []FileChange{{Path: "balsa/x/../blocky/values.yaml", Content: "config: {}\n"}}, "only apps/"},
		{"no dns", Rules{AppsPath: "apps"}, []FileChange{{Path: "balsa/blocky/values.yaml", Content: "config: {}\n"}}, "only apps/"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req := ProposeRequest{Title: "t", Changes: c.changes}
			err := validateChanges(&req, c.rules)
			if c.want == "" && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)) {
				t.Fatalf("want error containing %q, got %v", c.want, err)
			}
		})
	}
}

func TestToFirewall(t *testing.T) {
	u := func(o map[string]any) unstructured.Unstructured { return unstructured.Unstructured{Object: o} }
	ready := map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True"}}}
	policies := []unstructured.Unstructured{
		u(map[string]any{
			"apiVersion": "unifi.example/v1alpha1", "kind": "FirewallPolicy",
			"metadata": map[string]any{"name": "lan-to-bastion", "namespace": "unifi"},
			"spec": map[string]any{
				"controllerRef": map[string]any{"name": "home"}, "mode": "Manage", "deletionPolicy": "Delete",
				"name": "LAN to bastion", "action": "ALLOW", "protocol": "tcp",
				"source":      map[string]any{"zone": "Internal"},
				"destination": map[string]any{"zone": "Servers", "ips": []any{"192.0.2.43"}, "port": "22,445"},
			},
			"status": ready,
		}),
		u(map[string]any{
			"apiVersion": "unifi.example/v1alpha1", "kind": "FirewallPolicy",
			"metadata": map[string]any{"name": "iot-off", "namespace": "unifi"},
			"spec": map[string]any{
				"action": "BLOCK", "enabled": false,
				"source": map[string]any{"zone": "IoT"}, "destination": map[string]any{"zone": "External"},
			},
			"status": map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "False", "message": "zone IoT not found"}}},
		}),
	}
	zones := []unstructured.Unstructured{u(map[string]any{
		"metadata": map[string]any{"name": "servers"}, "spec": map[string]any{"name": "Servers", "networks": []any{"HomeLab"}}, "status": ready,
	})}
	networks := []unstructured.Unstructured{u(map[string]any{
		"metadata": map[string]any{"name": "homelab"}, "spec": map[string]any{"name": "HomeLab", "subnet": "192.0.2.1/24", "vlan": int64(4)},
	})}
	fw := toFirewall(policies, zones, networks)

	p := fw.Policies[0]
	if p.Name != "LAN to bastion" || p.Action != "ALLOW" || p.Protocol != "tcp" || !p.Enabled || !p.Ready ||
		p.Destination.Zone != "Servers" || p.Destination.Port != "22,445" || len(p.Destination.IPs) != 1 || p.Source.Port != "" {
		t.Errorf("policy: %+v", p)
	}
	if q := fw.Policies[1]; q.Enabled || q.Ready || q.Message != "zone IoT not found" || q.Protocol != "all" {
		t.Errorf("disabled policy: %+v", q)
	}
	if tpl := fw.Template; tpl == nil || tpl.Kind != "FirewallPolicy" || tpl.Namespace != "unifi" ||
		tpl.Spec["mode"] != "Manage" || tpl.Spec["controllerRef"] == nil || tpl.Spec["action"] != nil || tpl.Spec["source"] != nil {
		t.Errorf("template: %+v", fw.Template)
	}
	if z := fw.Zones[0]; z.Name != "Servers" || len(z.Networks) != 1 || !z.Ready {
		t.Errorf("zone: %+v", z)
	}
	if n := fw.Networks[0]; n.Name != "HomeLab" || n.Subnet != "192.0.2.1/24" || n.VLAN != 4 {
		t.Errorf("network: %+v", n)
	}
}

// The demo's DNS file and policies merge like everything else, and its
// resolver answers from the file.
func TestDemoNetwork(t *testing.T) {
	d := newDemo()
	ctx := context.Background()
	values := "config:\n  customDNS:\n    mapping:\n      wiki.example.com: 192.0.2.200\n      docs.home.arpa: CNAME(wiki.example.com)\n"
	pol := strings.Replace(demoGuestPolicy, "guest-to-printer", "lan-to-wiki", 2)
	if _, err := d.Propose(ctx, ProposeRequest{Title: "DNS", Changes: []FileChange{
		{Path: demoDNSFile, Content: values},
		{Path: demoForwardsPath + "/" + PolicyPrefix + "lan-to-wiki.yaml", Content: pol},
		{Path: demoForwardsPath + "/" + PolicyPrefix + "guest-to-printer.yaml", Delete: true},
	}}, ""); err != nil {
		t.Fatal(err)
	}
	d.mu.Lock()
	d.tick(time.Now().Add(demoMergeIn + time.Second))
	d.mu.Unlock()

	st, _ := d.State(ctx)
	if st.DNS == nil || st.DNS.Content != values || len(st.Policies) != 1 || st.Policies[0].Name != "lan-to-wiki" {
		t.Fatalf("state: dns %+v, policies %+v", st.DNS, st.Policies)
	}
	snap, _ := d.Snapshot(ctx)
	var found bool
	for _, p := range snap.Router.Firewall.Policies {
		found = found || p.ID == "lan-to-wiki"
	}
	if !found {
		t.Error("merged policy isn't on the router")
	}

	ans := d.Resolve(ctx, []string{"wiki.example.com", "www.wiki.example.com", "docs.home.arpa", "argocd.example.com"})
	if a := ans.Answers[0]; len(a.LAN.Addrs) != 1 || a.LAN.Addrs[0] != "192.0.2.200" || a.Public.Addrs[0] == "192.0.2.200" {
		t.Errorf("split horizon: %+v / %+v", a.LAN, a.Public)
	}
	if a := ans.Answers[1]; len(a.LAN.Addrs) != 1 || a.LAN.Addrs[0] != "192.0.2.200" {
		t.Errorf("subdomain: %+v", a.LAN)
	}
	if a := ans.Answers[2]; a.LAN.CNAME != "wiki.example.com" || !a.Public.NX {
		t.Errorf("cname: %+v / %+v", a.LAN, a.Public)
	}
	if a := ans.Answers[3]; a.LAN.Addrs[0] != a.Public.Addrs[0] {
		t.Errorf("unmapped names resolve upstream: %+v / %+v", a.LAN, a.Public)
	}
}
