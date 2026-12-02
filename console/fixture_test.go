package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestFixture(t *testing.T) {
	dir := t.TempDir()
	then := time.Now().Add(-48 * time.Hour).UTC()
	snap := Snapshot{Time: then, Cluster: Cluster{Domain: "example.com", Repo: Repo{URL: "https://github.com/example/homelab", AppsPath: "apps"}},
		Events: []Event{{Time: then.Add(-time.Minute)}}}
	b, _ := json.Marshal(snap)
	os.WriteFile(filepath.Join(dir, "snapshot.json"), b, 0o644)
	b, _ = json.Marshal(RepoState{Apps: []AppFile{{Name: "a", Path: "apps/a.yaml", Content: "x"}}})
	os.WriteFile(filepath.Join(dir, "repo.json"), b, 0o644)

	f, err := newFixture(dir)
	if err != nil {
		t.Fatal(err)
	}
	s, err := f.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if d := time.Since(s.Time); d < 0 || d > time.Minute {
		t.Errorf("snapshot time not moved to now: %v ago", d)
	}
	if d := s.Time.Sub(s.Events[0].Time); d != time.Minute {
		t.Errorf("event no longer a minute before the snapshot: %v", d)
	}

	f.mergeIn = 0
	if _, err := f.Propose(context.Background(), ProposeRequest{Title: "b", Changes: []FileChange{
		{Path: "apps/b.yaml", Content: "y"}, {Path: "apps/a.yaml", Delete: true}}}, ""); err != nil {
		t.Fatal(err)
	}
	st, _ := f.State(context.Background())
	if len(st.Apps) != 1 || st.Apps[0].Name != "b" || len(st.Proposals) != 0 {
		t.Errorf("after merge: %+v", st)
	}
}
