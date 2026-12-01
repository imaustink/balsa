package main

import (
	"context"
	"fmt"
	"sort"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// firewall reads the router's zone-based firewall, when an operator keeps it
// in the cluster: policies (BALSA_ROUTER_POLICIES), and optionally zones
// (BALSA_ROUTER_ZONES) and networks (BALSA_ROUTER_NETWORKS). Shaped like
// unifi-operator's FirewallPolicy, FirewallZone and Network.
func (k *Kube) firewall(ctx context.Context) (*Firewall, error) {
	list := func(gvr *schema.GroupVersionResource) ([]unstructured.Unstructured, error) {
		if gvr == nil {
			return nil, nil
		}
		l, err := k.dyn.Resource(*gvr).Namespace("").List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, fmt.Errorf("%s: %w", gvr.Resource, err)
		}
		sort.Slice(l.Items, func(i, j int) bool { return l.Items[i].GetName() < l.Items[j].GetName() })
		return l.Items, nil
	}
	policies, err := list(k.policies)
	if err != nil {
		return nil, err
	}
	zones, err := list(k.zones)
	if err != nil {
		return nil, err
	}
	networks, err := list(k.networks)
	if err != nil {
		return nil, err
	}
	return toFirewall(policies, zones, networks), nil
}

func toFirewall(policies, zones, networks []unstructured.Unstructured) *Firewall {
	fw := &Firewall{Zones: []Zone{}, Policies: []Policy{}, Networks: []Network{}}
	for i := range policies {
		u := &policies[i]
		if fw.Template == nil {
			fw.Template = template(u, perPolicy)
		}
		fw.Policies = append(fw.Policies, toPolicy(u))
	}
	for _, u := range zones {
		o := u.Object
		nets, _, _ := unstructured.NestedStringSlice(o, "spec", "networks")
		z := Zone{ID: u.GetName(), Name: firstNonEmpty(str(o, "spec", "name"), u.GetName()), Networks: nets, Ready: ready(o)}
		if z.Networks == nil {
			z.Networks = []string{}
		}
		if !z.Ready {
			z.Message = condition(o, "Ready")
		}
		fw.Zones = append(fw.Zones, z)
	}
	for _, u := range networks {
		o := u.Object
		vlan, _ := firstNonNil(o, "spec", "vlan").(int64)
		fw.Networks = append(fw.Networks, Network{
			ID: u.GetName(), Name: firstNonEmpty(str(o, "spec", "name"), u.GetName()),
			Subnet: str(o, "spec", "subnet"), VLAN: vlan, Purpose: str(o, "spec", "purpose"),
		})
	}
	return fw
}

func toPolicy(u *unstructured.Unstructured) Policy {
	o := u.Object
	ep := func(which string) Endpoint {
		ips, _, _ := unstructured.NestedStringSlice(o, "spec", which, "ips")
		inv, _, _ := unstructured.NestedBool(o, "spec", which, "invertIPs")
		invp, _, _ := unstructured.NestedBool(o, "spec", which, "invertPorts")
		port := firstNonNil(o, "spec", which, "port")
		return Endpoint{Zone: str(o, "spec", which, "zone"), IPs: ips, Port: fmt.Sprint(port), InvertIPs: inv, InvertPorts: invp}
	}
	p := Policy{
		ID: u.GetName(), Namespace: u.GetNamespace(),
		Name:      firstNonEmpty(str(o, "spec", "name"), u.GetName()),
		Action:    str(o, "spec", "action"),
		Protocol:  firstNonEmpty(str(o, "spec", "protocol"), "all"),
		IPVersion: str(o, "spec", "ipVersion"),
		Mode:      str(o, "spec", "mode"),
		Source:    ep("source"), Destination: ep("destination"),
		Ready: ready(o),
	}
	enabled, found, _ := unstructured.NestedBool(o, "spec", "enabled")
	p.Enabled = enabled || !found
	p.Logging, _, _ = unstructured.NestedBool(o, "spec", "logging")
	if !p.Ready {
		p.Message = condition(o, "Ready")
	}
	return p
}

// perPolicy are the spec fields that belong to one policy; a new one copies
// the rest (the controller, the mode, ...) from an existing policy.
var perPolicy = []string{"name", "enabled", "action", "protocol", "ipVersion", "connectionStateType", "connectionStates",
	"createAllowRespond", "source", "destination", "logging", "fields", "secretFields"}

// template is an object without its own settings: what a new one copies.
func template(u *unstructured.Unstructured, own []string) *ForwardTemplate {
	spec, _, _ := unstructured.NestedMap(u.Object, "spec")
	for _, k := range own {
		delete(spec, k)
	}
	if spec == nil {
		spec = map[string]any{}
	}
	return &ForwardTemplate{APIVersion: u.GetAPIVersion(), Kind: u.GetKind(), Namespace: u.GetNamespace(), Spec: spec}
}
