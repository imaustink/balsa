package main

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

// nodeSim pretends node actions happen, for the demo and fixture modes:
// nothing reaches a cluster, but the snapshot shows what would. A cordon
// sticks, a reboot takes the node away for a while, an upgrade runs, and a
// rolled-out OS upgrade (a merged nodesOs.run) goes node by node.
type nodeSim struct {
	mu      sync.Mutex
	cordon  map[string]bool
	down    map[string]time.Time // not ready until
	off     map[string]bool      // shut down: not ready until powered on
	runs    map[string]simRun    // node/plan: an upgrade of its own
	roll    map[string]time.Time // plan: rolled out at
	events  []Event
	reboot  time.Duration // how long a reboot takes
	upgrade time.Duration // how long a Plan runs on one node
}

type simRun struct {
	at   time.Time
	plan string
}

func newNodeSim() *nodeSim {
	return &nodeSim{
		cordon: map[string]bool{}, down: map[string]time.Time{}, off: map[string]bool{},
		runs: map[string]simRun{}, roll: map[string]time.Time{},
		reboot: 40 * time.Second, upgrade: 20 * time.Second,
	}
}

// rollOut: a plan's latest run starts over on all its nodes, one at a time.
func (n *nodeSim) rollOut(plan string, at time.Time) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.roll[plan] = at
}

// act checks an action against the snapshot as it stands, and does it.
func (n *nodeSim) act(req NodeAction, s *Snapshot, now time.Time) (string, error) {
	var node *Node
	for i := range s.Nodes {
		if s.Nodes[i].Name == req.Node {
			node = &s.Nodes[i]
		}
	}
	if node == nil {
		return "", &actionError{404, "no node " + req.Node}
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	var msg string
	switch req.Action {
	case "cordon", "uncordon":
		n.cordon[req.Node] = req.Action == "cordon"
		msg = fmt.Sprintf("%s %s", req.Node, nodeActions[req.Action])
	case "drain":
		n.cordon[req.Node] = true
		moved := 0
		for _, p := range s.Pods {
			if p.Node == req.Node && !p.PerNode && p.Status != "completed" {
				moved++
			}
		}
		msg = fmt.Sprintf("%s cordoned; evicting %d pod%s (pretend: they stay put here)", req.Node, moved, plural(moved))
	case "reboot":
		n.down[req.Node] = now.Add(n.reboot)
		delete(n.off, req.Node)
		msg = req.Node + " is rebooting"
	case "shutdown":
		n.off[req.Node] = true
		msg = req.Node + " is shutting down; it stays off until it's powered on again"
	case "upgrade":
		plan := firstNonEmpty(req.Plan, rollablePlan)
		var on *NodeUpgrade
		for i, u := range node.Upgrades {
			if u.Plan == plan {
				on = &node.Upgrades[i]
			}
		}
		switch {
		case on == nil:
			return "", badAction("plan %s doesn't run on %s", plan, req.Node)
		case on.State == "applying":
			return "", badAction("%s is already running on %s", plan, req.Node)
		}
		// One node at a time: after any run of the same plan.
		at := now
		for _, r := range n.runs {
			if r.plan == plan && r.at.Add(n.upgrade).After(at) {
				at = r.at.Add(n.upgrade)
			}
		}
		n.runs[req.Node+"/"+plan] = simRun{at: at, plan: plan}
		msg = fmt.Sprintf("%s queued on %s", plan, req.Node)
	}
	n.events = append(n.events, Event{
		Time: now.UTC(), Type: "Normal", Namespace: "default", Object: "Node/" + req.Node,
		Reason:  "Console" + strings.ToUpper(req.Action[:1]) + req.Action[1:],
		Message: fmt.Sprintf("%s (by %s, from balsa console)", msg, req.User), Count: 1,
	})
	return msg, nil
}

// apply lays what's been done over a snapshot.
func (n *nodeSim) apply(s *Snapshot, now time.Time) {
	n.mu.Lock()
	defer n.mu.Unlock()
	byName := map[string]*Node{}
	for i := range s.Nodes {
		nd := &s.Nodes[i]
		byName[nd.Name] = nd
		if v, ok := n.cordon[nd.Name]; ok {
			nd.Unschedulable = v
		}
		if t, ok := n.down[nd.Name]; ok && now.Before(t) {
			nd.Ready = false
		}
		if n.off[nd.Name] {
			nd.Ready = false
		}
	}
	// A reboot clears the need for one; an OS upgrade that finished after
	// the last reboot brings it back (a new kernel, say).
	for _, nd := range byName {
		upgraded := n.upgradedAt(nd.Name, s.Upgrades, now)
		booted, ok := n.down[nd.Name]
		switch {
		case !upgraded.IsZero() && (!ok || upgraded.After(booted)):
			t := true
			nd.RebootRequired = &t
		case ok && !now.Before(booted):
			f := false
			nd.RebootRequired = &f
		}
	}
	defer n.addEvents(s)
	if s.Upgrades == nil {
		return
	}
	for pi := range s.Upgrades.Plans {
		p := &s.Upgrades.Plans[pi]
		rolled, rolling := n.roll[p.Name]
		var applying []string
		current := 0
		for i, name := range p.Nodes {
			nd := byName[name]
			if nd == nil {
				continue
			}
			state := ""
			if rolling {
				// One node at a time, in order.
				start := rolled.Add(time.Duration(i) * n.upgrade)
				switch {
				case now.Before(start):
					state = "pending"
				case now.Before(start.Add(n.upgrade)):
					state = "applying"
				default:
					state = "current"
				}
			}
			if r, ok := n.runs[name+"/"+p.Name]; ok {
				switch {
				case now.Before(r.at):
					state = "pending"
				case now.Before(r.at.Add(n.upgrade)):
					state = "applying"
				case state == "" || state == "current":
					state = "current"
				}
			}
			for ui := range nd.Upgrades {
				u := &nd.Upgrades[ui]
				if u.Plan != p.Name {
					continue
				}
				if state != "" {
					u.State = state
				}
				if u.State == "applying" {
					applying = append(applying, name)
				}
				if u.State == "current" {
					current++
				}
			}
		}
		p.Applying, p.Current = applying, current
	}
}

// upgradedAt: when an OS upgrade last finished on the node. Zero: none.
func (n *nodeSim) upgradedAt(node string, u *Upgrades, now time.Time) time.Time {
	var last time.Time
	later := func(t time.Time) {
		if !now.Before(t) && t.After(last) {
			last = t
		}
	}
	if u == nil {
		return last
	}
	for _, p := range u.Plans {
		if p.Kind != "os" {
			continue
		}
		if r, ok := n.runs[node+"/"+p.Name]; ok {
			later(r.at.Add(n.upgrade))
		}
		if at, ok := n.roll[p.Name]; ok {
			for i, name := range p.Nodes {
				if name == node {
					later(at.Add(time.Duration(i+1) * n.upgrade))
				}
			}
		}
	}
	return last
}

func (n *nodeSim) addEvents(s *Snapshot) {
	if len(n.events) == 0 {
		return
	}
	s.Events = append(append([]Event{}, n.events...), s.Events...)
	sort.SliceStable(s.Events, func(i, j int) bool { return s.Events[i].Time.After(s.Events[j].Time) })
}
