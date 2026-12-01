package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// A fake GitHub that records what the console asks of it.
func fakeGitHub(t *testing.T) (*httptest.Server, *[]string, map[string]any) {
	var mu sync.Mutex
	calls := &[]string{}
	bodies := map[string]any{}
	b64 := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		*calls = append(*calls, r.Method+" "+r.URL.Path)
		if r.Body != nil {
			var v any
			if b, _ := io.ReadAll(r.Body); len(b) > 0 && json.Unmarshal(b, &v) == nil {
				bodies[r.Method+" "+r.URL.Path] = v
			}
		}
		mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer tok" {
			t.Errorf("%s %s: no token", r.Method, r.URL.Path)
		}
		p := strings.TrimPrefix(r.URL.Path, "/repos/you/homelab")
		reply := func(v any) { json.NewEncoder(w).Encode(v) }
		switch {
		case r.Method == "GET" && p == "/git/ref/heads/main":
			reply(map[string]any{"object": map[string]string{"sha": "base"}})
		case r.Method == "GET" && p == "/git/commits/base":
			reply(map[string]any{"tree": map[string]string{"sha": "tree0"}})
		case r.Method == "POST" && p == "/git/trees":
			reply(map[string]string{"sha": "tree1"})
		case r.Method == "POST" && p == "/git/commits":
			reply(map[string]string{"sha": "c1"})
		case r.Method == "POST" && p == "/git/refs":
			w.WriteHeader(201)
			reply(map[string]string{})
		case r.Method == "POST" && p == "/pulls":
			reply(map[string]any{"number": 7, "html_url": "https://github.com/you/homelab/pull/7"})
		case r.Method == "GET" && p == "/contents/apps":
			reply([]map[string]string{
				{"type": "file", "name": "web.yaml", "path": "apps/web.yaml", "sha": "s1"},
				{"type": "file", "name": "README.md", "path": "apps/README.md", "sha": "s2"},
			})
		case r.Method == "GET" && p == "/contents/apps/web.yaml":
			reply(map[string]string{"content": b64("name: web\nimage: nginx:1\n"), "encoding": "base64"})
		case r.Method == "GET" && p == "/contents/apps/api.yaml":
			reply(map[string]string{"content": b64("name: api\nimage: api:2\n"), "encoding": "base64"})
		case r.Method == "GET" && p == "/pulls":
			reply([]map[string]any{
				{"number": 7, "title": "Add api", "html_url": "u", "head": map[string]string{"ref": "balsa-console/add-api-1", "sha": "h7"}, "user": map[string]string{"login": "bot"}},
				{"number": 8, "title": "Someone else's", "html_url": "u", "head": map[string]string{"ref": "feature/x", "sha": "h8"}},
			})
		case r.Method == "GET" && p == "/pulls/7/files":
			reply([]map[string]string{{"filename": "apps/api.yaml", "status": "added"}, {"filename": "apps/old.yaml", "status": "removed"}})
		case r.Method == "GET" && p == "/contents/router":
			reply([]map[string]string{
				{"type": "file", "name": "030-port-forwards.yaml", "path": "router/030-port-forwards.yaml", "sha": "r1"},
				{"type": "file", "name": "portforward-game.yaml", "path": "router/portforward-game.yaml", "sha": "r2"},
				{"type": "file", "name": "firewall-lan-to-nas.yaml", "path": "router/firewall-lan-to-nas.yaml", "sha": "r3"},
			})
		case r.Method == "GET" && (p == "/contents/router/portforward-game.yaml" || p == "/contents/router/firewall-lan-to-nas.yaml"):
			reply(map[string]string{"content": b64("kind: X\n"), "encoding": "base64"})
		case r.Method == "GET" && p == "/contents/balsa/blocky/values.yaml":
			reply(map[string]string{"sha": "d1", "content": b64("config: {}\n"), "encoding": "base64"})
		case r.Method == "GET" && p == "/contents/other/blocky/values.yaml":
			w.WriteHeader(404)
			reply(map[string]string{"message": "Not Found"})
		case r.Method == "GET" && p == "/commits/h7/status":
			reply(map[string]any{"state": "success", "total_count": 1})
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, calls, bodies
}

func TestGitHubPropose(t *testing.T) {
	srv, calls, bodies := fakeGitHub(t)
	g, err := newGitHub("https://github.com/you/homelab", "main", "apps", staticToken("tok"), srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	res, err := g.Propose(context.Background(), ProposeRequest{Title: "Add api", Body: "b", Changes: []FileChange{
		{Path: "apps/api.yaml", Content: "name: api\nimage: api:2\n"},
		{Path: "apps/old.yaml", Delete: true},
	}}, "alice")
	if err != nil {
		t.Fatal(err)
	}
	if res.Number != 7 || !strings.HasPrefix(res.Branch, BranchPrefix+"add-api-") {
		t.Fatalf("result: %+v", res)
	}
	tree := bodies["POST /repos/you/homelab/git/trees"].(map[string]any)
	if tree["base_tree"] != "tree0" {
		t.Errorf("base_tree: %v", tree["base_tree"])
	}
	entries := tree["tree"].([]any)
	add, del := entries[0].(map[string]any), entries[1].(map[string]any)
	if add["content"] != "name: api\nimage: api:2\n" || add["sha"] != nil {
		t.Errorf("add entry: %v", add)
	}
	if v, ok := del["sha"]; !ok || v != nil {
		t.Errorf("delete entry needs sha: null, got %v", del)
	}
	commit := bodies["POST /repos/you/homelab/git/commits"].(map[string]any)
	if !strings.Contains(commit["message"].(string), "Requested by alice") {
		t.Errorf("commit message: %v", commit["message"])
	}
	ref := bodies["POST /repos/you/homelab/git/refs"].(map[string]any)
	if ref["sha"] != "c1" || !strings.HasPrefix(ref["ref"].(string), "refs/heads/"+BranchPrefix) {
		t.Errorf("ref: %v", ref)
	}
	pr := bodies["POST /repos/you/homelab/pulls"].(map[string]any)
	if pr["base"] != "main" || pr["head"] != res.Branch {
		t.Errorf("pull: %v", pr)
	}
	// Never a write to the base branch.
	for _, c := range *calls {
		if strings.Contains(c, "PATCH") || strings.Contains(c, "/git/refs/heads/main") {
			t.Errorf("touched the base branch: %s", c)
		}
	}
}

func TestGitHubState(t *testing.T) {
	srv, _, _ := fakeGitHub(t)
	g, _ := newGitHub("https://github.com/you/homelab", "main", "apps", staticToken("tok"), srv.URL)
	st, err := g.State(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Apps) != 1 || st.Apps[0].Name != "web" || st.Apps[0].Content != "name: web\nimage: nginx:1\n" {
		t.Fatalf("apps: %+v", st.Apps)
	}
	if len(st.Proposals) != 1 || st.Proposals[0].Number != 7 || st.Proposals[0].Checks != "success" {
		t.Fatalf("proposals: %+v", st.Proposals)
	}
	ch := st.Proposals[0].Changes
	if len(ch) != 2 || ch[0].Content != "name: api\nimage: api:2\n" || !ch[1].Delete {
		t.Fatalf("changes: %+v", ch)
	}
	if st.DNS != nil || len(st.Policies) != 0 {
		t.Fatalf("no DNS file or router folder set, but: %+v %+v", st.DNS, st.Policies)
	}
}

// The router folder: the console's forwards and policies, apart; and
// Blocky's values file, which may not exist yet.
func TestGitHubStateRouterAndDNS(t *testing.T) {
	srv, _, _ := fakeGitHub(t)
	g, _ := newGitHub("https://github.com/you/homelab", "main", "apps", staticToken("tok"), srv.URL)
	g.forwardsPath, g.dnsFile = "router", "balsa/blocky/values.yaml"
	st, err := g.State(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Forwards) != 1 || st.Forwards[0].Name != "game" || len(st.Policies) != 1 || st.Policies[0].Name != "lan-to-nas" {
		t.Fatalf("forwards %+v, policies %+v", st.Forwards, st.Policies)
	}
	if st.DNS == nil || st.DNS.SHA != "d1" || st.DNS.Content != "config: {}\n" || st.DNS.Path != "balsa/blocky/values.yaml" {
		t.Fatalf("dns: %+v", st.DNS)
	}

	g2, _ := newGitHub("https://github.com/you/homelab", "main", "apps", staticToken("tok"), srv.URL)
	g2.dnsFile = "other/blocky/values.yaml"
	st, err = g2.State(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if st.DNS == nil || st.DNS.SHA != "" || st.DNS.Content != "" {
		t.Fatalf("missing dns file: %+v", st.DNS)
	}
}

func TestProposeReadOnly(t *testing.T) {
	g, _ := newGitHub("https://github.com/you/homelab", "main", "apps", nil, "http://127.0.0.1:1")
	if _, err := g.Propose(context.Background(), ProposeRequest{Title: "x"}, ""); err == nil || !strings.Contains(err.Error(), "read-only") {
		t.Fatalf("want read-only error, got %v", err)
	}
}
