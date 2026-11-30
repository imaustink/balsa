package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestValidateChanges(t *testing.T) {
	ok := "name: web\nimage: nginx:1.29\n"
	cases := []struct {
		name    string
		changes []FileChange
		want    string // error substring; "" for valid
	}{
		{"valid", []FileChange{{Path: "apps/web.yaml", Content: ok}}, ""},
		{"delete", []FileChange{{Path: "apps/web.yaml", Delete: true}}, ""},
		{"outside apps", []FileChange{{Path: "balsa/cluster.yaml", Content: ok}}, "only apps/"},
		{"traversal", []FileChange{{Path: "apps/../balsa/cluster.yaml", Content: ok}}, "only apps/"},
		{"nested", []FileChange{{Path: "apps/x/web.yaml", Content: ok}}, "only apps/"},
		{"name mismatch", []FileChange{{Path: "apps/api.yaml", Content: ok}}, `name must be "api"`},
		{"no image", []FileChange{{Path: "apps/web.yaml", Content: "name: web\n"}}, "image is required"},
		{"own chart", []FileChange{{Path: "apps/web.yaml", Content: "name: web\nchart: { repoURL: https://charts.example.com, name: web, version: 1.0.0 }\n"}}, ""},
		{"own manifests", []FileChange{{Path: "apps/web.yaml", Content: "name: web\nnamespace: shared\nmanifests: deploy/web\n"}}, ""},
		{"path key", []FileChange{{Path: "apps/web.yaml", Content: ok + "path: x\n"}}, "top-level path"},
		{"bad name", []FileChange{{Path: "apps/Web.yaml", Content: ok}}, "DNS label"},
		{"twice", []FileChange{{Path: "apps/web.yaml", Content: ok}, {Path: "apps/web.yaml", Delete: true}}, "changed twice"},
		{"not yaml", []FileChange{{Path: "apps/web.yaml", Content: "name: [web\n"}}, "not YAML"},
		{"empty", nil, "nothing to change"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req := ProposeRequest{Title: "t", Changes: c.changes}
			err := validateChanges(&req, "apps", nil)
			if c.want == "" && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)) {
				t.Fatalf("want error containing %q, got %v", c.want, err)
			}
		})
	}
}

func TestSlug(t *testing.T) {
	for in, want := range map[string]string{
		"Add wiki":                      "add-wiki",
		"  Update   Minecraft (ports) ": "update-minecraft-ports",
		"!!!":                           "change",
		strings.Repeat("a", 60):         strings.Repeat("a", 40),
	} {
		if got := slug(in); got != want {
			t.Errorf("slug(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestGitHubURL(t *testing.T) {
	for in, want := range map[string][3]string{
		"https://github.com/you/homelab":     {"https://api.github.com", "you", "homelab"},
		"https://github.com/you/homelab.git": {"https://api.github.com", "you", "homelab"},
		"git@github.com:you/homelab.git":     {"https://api.github.com", "you", "homelab"}, // check-public: ok
		"https://git.example.com/team/infra": {"https://git.example.com/api/v3", "team", "infra"},
	} {
		g, err := newGitHub(in, "main", "apps", nil, "")
		if err != nil {
			t.Fatalf("%s: %v", in, err)
		}
		if got := [3]string{g.api, g.owner, g.repo}; got != want {
			t.Errorf("%s: got %v, want %v", in, got, want)
		}
	}
}

// The state-changing endpoint refuses requests without the console's header:
// a cross-site form can't set it.
func TestSecureRequiresHeader(t *testing.T) {
	h := secure(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	for _, c := range []struct {
		header, ctype string
		want          int
	}{
		{"", "application/json", 403},
		{"1", "text/plain", 403},
		{"1", "application/json", 204},
	} {
		r := httptest.NewRequest("POST", "/api/proposals", strings.NewReader("{}"))
		if c.header != "" {
			r.Header.Set("X-Balsa-Console", c.header)
		}
		r.Header.Set("Content-Type", c.ctype)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("header=%q type=%q: got %d, want %d", c.header, c.ctype, w.Code, c.want)
		}
	}
}

// A demo proposal merges itself and its app rolls out.
func TestDemoLoop(t *testing.T) {
	d := newDemo()
	ctx := context.Background()
	res, err := d.Propose(ctx, ProposeRequest{Title: "Add web", Changes: []FileChange{{Path: "apps/web.yaml", Content: "name: web\nimage: nginx:1.29\nhost: web\n"}}}, "")
	if err != nil {
		t.Fatal(err)
	}
	st, _ := d.State(ctx)
	if len(st.Proposals) != 2 || st.Proposals[0].Number != res.Number {
		t.Fatalf("proposal not listed: %+v", st.Proposals)
	}
	d.mu.Lock()
	d.tick(time.Now().Add(demoMergeIn + time.Second))
	d.mu.Unlock()
	snap, _ := d.Snapshot(ctx)
	var found bool
	for _, a := range snap.Apps {
		found = found || a.Name == "web" && a.Kind == "tenant"
	}
	if !found {
		t.Fatal("merged app has no Application")
	}
}

func TestValidateForwardChanges(t *testing.T) {
	fr := &ForwardRules{Path: "router/forwards", APIVersion: "example.com/v1alpha1", Kind: "PortForward"}
	fw := func(name string) string {
		return "# Staged by balsa console.\n---\napiVersion: example.com/v1alpha1\nkind: PortForward\nmetadata:\n  name: " + name + "\nspec:\n  wanPort: \"25565\"\n"
	}
	cases := []struct {
		name    string
		changes []FileChange
		want    string
	}{
		{"valid", []FileChange{{Path: "router/forwards/portforward-game.yaml", Content: fw("game")}}, ""},
		{"with its app", []FileChange{{Path: "apps/web.yaml", Content: "name: web\nimage: nginx\n"}, {Path: "router/forwards/portforward-game.yaml", Content: fw("game")}}, ""},
		{"delete", []FileChange{{Path: "router/forwards/portforward-game.yaml", Delete: true}}, ""},
		{"not ours", []FileChange{{Path: "router/forwards/030-port-forwards.yaml", Delete: true}}, "portforward-<name>"},
		{"name mismatch", []FileChange{{Path: "router/forwards/portforward-game.yaml", Content: fw("other")}}, `metadata.name must be "game"`},
		{"other kind", []FileChange{{Path: "router/forwards/portforward-game.yaml", Content: strings.Replace(fw("game"), "PortForward", "ClusterRoleBinding", 1)}}, "only example.com/v1alpha1 PortForward"},
		{"two objects", []FileChange{{Path: "router/forwards/portforward-game.yaml", Content: fw("game") + "---\n" + fw("game")}}, "one object"},
		{"nested", []FileChange{{Path: "router/forwards/x/portforward-game.yaml", Content: fw("game")}}, "only apps/"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req := ProposeRequest{Title: "t", Changes: c.changes}
			err := validateChanges(&req, "apps", fr)
			if c.want == "" && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)) {
				t.Fatalf("want error containing %q, got %v", c.want, err)
			}
		})
	}
	// Without rules (no router configured), the folder is off limits.
	req := ProposeRequest{Title: "t", Changes: []FileChange{{Path: "router/forwards/portforward-game.yaml", Content: fw("game")}}}
	if err := validateChanges(&req, "apps", nil); err == nil {
		t.Error("forward files need forward rules")
	}
}
