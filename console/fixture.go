package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Fixture replays a cluster and repo captured from a real console
// (capture-fixture.sh): snapshot.json and repo.json in one folder. It's for
// working on the frontend against real-looking data without the cluster.
//
// Timestamps move with the clock, so "started 3h ago" stays 3h ago however
// old the capture is. Proposals are kept in memory and merge themselves into
// the repo's files after mergeIn; the cluster doesn't change.
type Fixture struct {
	mu        sync.Mutex
	snap      []byte    // snapshot.json as captured
	captured  time.Time // the snapshot's own time
	repo      RepoState
	proposals []*demoProposal
	nextPR    int
	mergeIn   time.Duration
	repoInfo  Repo
	argo      string
	sim       *nodeSim // node actions, pretended
}

func (f *Fixture) NodeAction(ctx context.Context, req NodeAction) (string, error) {
	s, err := f.Snapshot(ctx)
	if err != nil {
		return "", err
	}
	return f.sim.act(req, s, time.Now())
}

func (f *Fixture) DeviceAction(ctx context.Context, req DeviceAction) (string, error) {
	s, err := f.Snapshot(ctx)
	if err != nil {
		return "", err
	}
	return f.sim.device(req, s, time.Now())
}

func newFixture(dir string) (*Fixture, error) {
	snap, err := os.ReadFile(filepath.Join(dir, "snapshot.json"))
	if err != nil {
		return nil, err
	}
	var head struct {
		Time    time.Time `json:"time"`
		Cluster Cluster   `json:"cluster"`
	}
	if err := json.Unmarshal(snap, &head); err != nil {
		return nil, fmt.Errorf("snapshot.json: %w", err)
	}
	f := &Fixture{snap: snap, captured: head.Time, mergeIn: demoMergeIn, repoInfo: head.Cluster.Repo, argo: head.Cluster.ArgoCD, sim: newNodeSim()}
	f.repoInfo.Writable, f.repoInfo.ReadOnly = true, ""
	if b, err := os.ReadFile(filepath.Join(dir, "repo.json")); err == nil {
		if err := json.Unmarshal(b, &f.repo); err != nil {
			return nil, fmt.Errorf("repo.json: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	for _, p := range f.repo.Proposals {
		f.nextPR = max(f.nextPR, p.Number)
	}
	return f, nil
}

func (f *Fixture) Snapshot(ctx context.Context) (*Snapshot, error) {
	var v any
	if err := json.Unmarshal(f.snap, &v); err != nil {
		return nil, err
	}
	v = shiftTimes(v, time.Since(f.captured))
	b, _ := json.Marshal(v)
	var s Snapshot
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, err
	}
	f.mu.Lock()
	f.tick(time.Now())
	var files []string
	for _, d := range f.repo.Devices {
		files = append(files, d.Content)
	}
	f.mu.Unlock()
	// Merged firmware updates: the pretend operator upgrades the devices.
	fw, now := deviceFirmware(files...), time.Now()
	applyFirmware(s.Network, fw, f.sim, now, false)
	f.sim.apply(&s, now)
	applyFirmware(s.Network, fw, f.sim, now, true)
	return &s, nil
}

// shiftTimes moves every RFC 3339 timestamp in a decoded JSON value by d.
func shiftTimes(v any, d time.Duration) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			x[k] = shiftTimes(e, d)
		}
	case []any:
		for i, e := range x {
			x[i] = shiftTimes(e, d)
		}
	case string:
		if len(x) >= 20 && x[4] == '-' && x[10] == 'T' {
			if t, err := time.Parse(time.RFC3339Nano, x); err == nil {
				return t.Add(d).Format(time.RFC3339Nano)
			}
		}
	}
	return v
}

func (f *Fixture) State(ctx context.Context) (*RepoState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tick(time.Now())
	st := f.repo
	st.Apps = append([]AppFile{}, f.repo.Apps...)
	st.Forwards = append([]AppFile{}, f.repo.Forwards...)
	st.Policies = append([]AppFile{}, f.repo.Policies...)
	if f.repo.Devices != nil {
		st.Devices = append([]AppFile{}, f.repo.Devices...)
	}
	st.Proposals = append([]Proposal{}, f.repo.Proposals...)
	for i := len(f.proposals) - 1; i >= 0; i-- {
		st.Proposals = append([]Proposal{f.proposals[i].Proposal}, st.Proposals...)
	}
	return &st, nil
}

func (f *Fixture) Propose(ctx context.Context, req ProposeRequest, user string) (*ProposeResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.nextPR++
	now := time.Now()
	url := strings.TrimSuffix(f.repoInfo.URL, "/")
	p := &demoProposal{
		Proposal: Proposal{
			Number: f.nextPR, Title: req.Title, URL: fmt.Sprintf("%s/pull/%d", url, f.nextPR),
			Branch: BranchPrefix + slug(req.Title) + "-" + now.UTC().Format("20060102-150405"),
			Author: firstNonEmpty(user, "balsa-console"), Created: now, Changes: req.Changes, Checks: "pending",
		},
		mergeAt: now.Add(f.mergeIn),
	}
	f.proposals = append(f.proposals, p)
	go func() {
		time.Sleep(f.mergeIn / 2)
		f.mu.Lock()
		p.Checks = "success"
		f.mu.Unlock()
	}()
	return &ProposeResult{Number: p.Number, URL: p.URL, Branch: p.Branch}, nil
}

// tick merges the proposals that are due: their changes land in the files.
func (f *Fixture) tick(now time.Time) {
	var open []*demoProposal
	for _, p := range f.proposals {
		if now.Before(p.mergeAt) {
			open = append(open, p)
			continue
		}
		for _, c := range p.Changes {
			f.apply(c)
		}
	}
	f.proposals = open
}

func (f *Fixture) apply(c FileChange) {
	if f.repo.DNS != nil && c.Path == f.repo.DNS.Path {
		f.repo.DNS.Content, f.repo.DNS.SHA = c.Content, fmt.Sprintf("%x", hash(c.Content))
		return
	}
	if f.repo.Upgrades != nil && c.Path == f.repo.Upgrades.Path {
		f.repo.Upgrades.Content, f.repo.Upgrades.SHA = c.Content, fmt.Sprintf("%x", hash(c.Content))
		f.sim.rollOut(rollablePlan, time.Now())
		return
	}
	list := &f.repo.Apps
	name := strings.TrimSuffix(filepath.Base(c.Path), ".yaml")
	if dp := f.repoInfo.DevicesPath; dp != "" && strings.HasPrefix(c.Path, dp+"/") {
		list = &f.repo.Devices
	}
	if fp := f.repoInfo.ForwardsPath; fp != "" && strings.HasPrefix(c.Path, fp+"/") {
		switch {
		case strings.HasPrefix(name, PolicyPrefix):
			list, name = &f.repo.Policies, strings.TrimPrefix(name, PolicyPrefix)
		case strings.HasPrefix(name, ForwardPrefix):
			list, name = &f.repo.Forwards, strings.TrimPrefix(name, ForwardPrefix)
		}
	}
	out := (*list)[:0]
	for _, a := range *list {
		if a.Path != c.Path {
			out = append(out, a)
		}
	}
	if !c.Delete {
		out = append(out, AppFile{Name: name, Path: c.Path, SHA: fmt.Sprintf("%x", hash(c.Content)), Content: c.Content})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	*list = out
}
