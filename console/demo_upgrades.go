package main

import (
	"context"
	"crypto/sha1"
	"fmt"
	"time"
)

// The demo's OS and k3s upgrades: balsa's system-upgrade-controller Plans,
// and k3s-config's values file, whose nodesOs.run rolls the OS Plan.
const demoUpgradesFile = "balsa/k3s-config/values.yaml"

const demoUpgradesValues = `# This cluster's overrides for balsa's k3s-config chart.

k3sUpgrade:
  enabled: true
  version: v1.34.1+k3s1

# Bump run to roll an apt dist-upgrade across the nodes, one at a time.
nodesOs:
  run: "2026-11-02.1"
`

func (d *Demo) setUpgrades(content string) {
	d.upgradesFile = AppFile{Name: "values.yaml", Path: demoUpgradesFile, SHA: fmt.Sprintf("%x", sha1.Sum([]byte(content))), Content: content}
}

// demoUpgrades: every node has had the latest runs but the NUC, whose OS
// upgrade waits its turn; pi-02 waits for a reboot after its last one.
func demoUpgrades(s *Snapshot) {
	u := &Upgrades{Plans: []UpgradePlan{
		{Namespace: "system-upgrade", Name: "agent-plan", Kind: "k3s", Version: "v1.34.1+k3s1", Cordon: true},
		{Namespace: "system-upgrade", Name: rollablePlan, Kind: "os", Version: "noble", Rollable: true},
		{Namespace: "system-upgrade", Name: "server-plan", Kind: "k3s", Version: "v1.34.1+k3s1", Cordon: true},
	}}
	for i := range s.Nodes {
		n := &s.Nodes[i]
		if n.VPN != nil { // a Mac: skiff's, not k3s's
			continue
		}
		k3s := "agent-plan"
		if len(n.Roles) > 0 {
			k3s = "server-plan"
		}
		osState := "current"
		if n.Name == "nuc-01" {
			osState = "pending"
		}
		for pi := range u.Plans {
			p := &u.Plans[pi]
			state := ""
			switch p.Name {
			case k3s:
				state = "current"
			case rollablePlan:
				state = osState
			}
			if state == "" {
				continue
			}
			p.Nodes = append(p.Nodes, n.Name)
			if state == "current" {
				p.Current++
			}
			n.Upgrades = append(n.Upgrades, NodeUpgrade{Plan: p.Name, Kind: p.Kind, Version: p.Version, State: state})
		}
		need := n.Name == "pi-02"
		n.RebootRequired = &need
	}
	s.Upgrades = u
}

func (d *Demo) NodeAction(ctx context.Context, req NodeAction) (string, error) {
	s, err := d.Snapshot(ctx)
	if err != nil {
		return "", err
	}
	return d.sim.act(req, s, time.Now())
}

func (d *Demo) DeviceAction(ctx context.Context, req DeviceAction) (string, error) {
	s, err := d.Snapshot(ctx)
	if err != nil {
		return "", err
	}
	return d.sim.device(req, s, time.Now())
}
