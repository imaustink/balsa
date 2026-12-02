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
	// Network device requests (namespace/device/action): when asked, and
	// the device's state then.
	asked  map[string]simAsk
	settle time.Duration // how long the pretend operator takes to act
}

type simAsk struct {
	at        time.Time
	request   string
	upgradeTo string
}

type simRun struct {
	at   time.Time
	plan string
}

func newNodeSim() *nodeSim {
	return &nodeSim{
		cordon: map[string]bool{}, down: map[string]time.Time{}, off: map[string]bool{},
		runs: map[string]simRun{}, roll: map[string]time.Time{}, asked: map[string]simAsk{},
		reboot: 40 * time.Second, upgrade: 20 * time.Second, settle: 3 * time.Second,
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
	case "power-on", "power-cycle":
		p := node.Power
		way := powerCycleWay(p)
		if req.Action == "power-on" {
			if node.Ready {
				return "", badAction("%s is up already", req.Node)
			}
			way = powerOnWay(p, &PowerConfig{}, true)
		}
		switch way {
		case "":
			return "", badAction("the console can't %s %s: nothing to do it with", strings.ReplaceAll(req.Action, "-", " "), req.Node)
		case "poe":
			if p.PoE.Requested != "" {
				return "", badAction("a power cycle of %s is already asked for; waiting for the operator", req.Node)
			}
			ns, dev, _ := strings.Cut(p.PoE.Device, "/")
			n.asked[fmt.Sprintf("%s/%s/power-cycle-port.%d", ns, dev, p.PoE.Port)] = simAsk{at: now, request: now.UTC().Format(time.RFC3339Nano)}
			msg = fmt.Sprintf("port %d on %s is power cycling: %s loses power and starts again", p.PoE.Port, p.PoE.Name, req.Node)
		case "wol":
			msg = fmt.Sprintf("Wake-on-LAN sent to %s (%s); it powers on if its firmware listens for it", req.Node, p.MAC)
		default:
			msg = req.Node + "'s outlet is power cycling"
			if req.Action == "power-on" {
				msg = req.Node + " is powering on (its outlet)"
			}
		}
		// It starts again a moment after the operator gets to it.
		n.down[req.Node] = now.Add(n.settle + n.reboot)
		delete(n.off, req.Node)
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

// device: a pretend network device action, checked as the real one is.
func (n *nodeSim) device(req DeviceAction, s *Snapshot, now time.Time) (string, error) {
	key, d, err := deviceRequest(s.Network, req)
	if err != nil {
		return "", err
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	name := strings.TrimPrefix(key, annDevice)
	n.asked[req.Namespace+"/"+req.Device+"/"+name] = simAsk{at: now, request: now.UTC().Format(time.RFC3339Nano), upgradeTo: d.UpgradeTo}
	return deviceMessage(d, req), nil
}

// firmware: the pretend operator upgrades a device for its spec.firmware,
// once per version (dev is namespace/name).
func (n *nodeSim) firmware(dev, version string, now time.Time) {
	n.mu.Lock()
	defer n.mu.Unlock()
	key := dev + "/firmware"
	if a, ok := n.asked[key]; ok && a.upgradeTo == version {
		return
	}
	n.asked[key] = simAsk{at: now, request: version, upgradeTo: version}
}

// applyNetwork: devices restart and upgrade, and requests are done, a
// moment after they're asked for.
func (n *nodeSim) applyNetwork(s *Snapshot, now time.Time) {
	if s.Network == nil {
		return
	}
	for di := range s.Network.Devices {
		d := &s.Network.Devices[di]
		for key, a := range n.asked {
			ns, rest, _ := strings.Cut(key, "/")
			dev, name, _ := strings.Cut(rest, "/")
			if ns != d.Namespace || dev != d.ID {
				continue
			}
			na := NetAction{Name: name, Request: a.request}
			if done := a.at.Add(n.settle); !now.Before(done) {
				na.Result, na.Message, na.Time = "Succeeded", "done (pretend)", done.UTC()
				if name == "firmware" {
					na.Message = fmt.Sprintf("upgrade to %s requested (pretend)", a.upgradeTo)
				}
				switch {
				case name == "restart" && now.Before(done.Add(n.reboot)):
					d.State, d.Uptime = "Provisioning", 0
				case name == "restart":
					d.Uptime = int64(now.Sub(done.Add(n.reboot)).Seconds())
				case (name == "upgrade" || name == "firmware") && now.Before(done.Add(n.upgrade)):
					d.State = "Upgrading"
				case name == "upgrade" || name == "firmware":
					d.Version, d.Upgradable, d.UpgradeTo = firstNonEmpty(a.upgradeTo, d.Version), false, ""
				}
			}
			replaced := false
			for i := range d.Actions {
				if d.Actions[i].Name == name {
					d.Actions[i], replaced = na, true
				}
			}
			if !replaced {
				d.Actions = append(d.Actions, na)
			}
		}
		sort.Slice(d.Actions, func(i, j int) bool { return d.Actions[i].Name < d.Actions[j].Name })
	}
}

// apply lays what's been done over a snapshot.
func (n *nodeSim) apply(s *Snapshot, now time.Time) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.applyNetwork(s, now)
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
