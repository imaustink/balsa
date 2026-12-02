package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

var testWeb = fstest.MapFS{
	"index.html":    {Data: []byte("<!doctype html><title>console</title>")},
	"assets/app.js": {Data: []byte("console.log(1)")},
	"favicon.svg":   {Data: []byte("<svg/>")},
}

// demoServer is the console over the demo, as main sets it up, with a
// snapshot already read.
func demoServer(t *testing.T) (*server, *Demo) {
	t.Helper()
	d := newDemo()
	s := &server{
		src: d, git: d, dns: d, auth: &auth{mode: "none"}, domain: demoDomain, argo: "https://argocd." + demoDomain,
		repo: Repo{URL: demoRepoURL, Branch: "main", AppsPath: demoAppsPath, Writable: true, ForwardsPath: demoForwardsPath, DNSFile: demoDNSFile},
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	s.loop(ctx, time.Hour) // one read, then it sees ctx is done
	if s.snap == nil {
		t.Fatal("no snapshot")
	}
	return s, d
}

type fakeGit struct {
	state      *RepoState
	stateErr   error
	proposeErr error
	got        *ProposeRequest
	user       string
}

func (f *fakeGit) State(context.Context) (*RepoState, error) { return f.state, f.stateErr }
func (f *fakeGit) Propose(_ context.Context, req ProposeRequest, user string) (*ProposeResult, error) {
	f.got, f.user = &req, user
	if f.proposeErr != nil {
		return nil, f.proposeErr
	}
	return &ProposeResult{Number: 9, URL: "u", Branch: "b"}, nil
}

func do(h http.Handler, method, target, body string, headers ...string) *httptest.ResponseRecorder {
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, r)
	if method != "GET" {
		req.Header.Set("X-Balsa-Console", "1")
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestRoutes(t *testing.T) {
	t.Parallel()
	s, _ := demoServer(t)
	s.lan = []string{"192.0.2.0/24"}
	h := s.routes(testWeb)

	if w := do(h, "GET", "/healthz", ""); w.Code != 200 || w.Body.String() != "ok" {
		t.Errorf("healthz: %d %q", w.Code, w.Body)
	}
	// Browser hardening on every response.
	w := do(h, "GET", "/api/snapshot", "")
	for k, v := range map[string]string{"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin", "Cache-Control": "no-store"} {
		if got := w.Header().Get(k); got != v {
			t.Errorf("%s: %q", k, got)
		}
	}
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), "default-src 'self'") {
		t.Errorf("CSP: %q", w.Header().Get("Content-Security-Policy"))
	}
	var snap Snapshot
	if err := json.Unmarshal(w.Body.Bytes(), &snap); err != nil || w.Code != 200 {
		t.Fatalf("snapshot: %d %v", w.Code, err)
	}
	if snap.Cluster.Domain != demoDomain || !snap.Cluster.Repo.Writable || snap.Cluster.ArgoCD == "" || snap.Cluster.LANCIDRs[0] != "192.0.2.0/24" || snap.Router == nil {
		t.Errorf("cluster: %+v", snap.Cluster)
	}

	var st RepoState
	if w := do(h, "GET", "/api/repo", ""); w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &st) != nil || len(st.Apps) == 0 || st.DNS == nil {
		t.Errorf("repo: %d %s", w.Code, w.Body)
	}
	if w := do(h, "GET", "/api/dns?name=nas.home.arpa", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "198.51.100.30") {
		t.Errorf("dns: %d %s", w.Code, w.Body)
	}

	// Proposals: through the real router, so the header check applies.
	app := `{"title":"Add web","changes":[{"path":"apps/web.yaml","content":"name: web\nimage: nginx:1\n"}]}`
	if w := do(h, "POST", "/api/proposals", app); w.Code != 201 || !strings.Contains(w.Body.String(), `"number"`) {
		t.Errorf("propose: %d %s", w.Code, w.Body)
	}
	req := httptest.NewRequest("POST", "/api/proposals", strings.NewReader(app))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 403 {
		t.Errorf("no header: %d", w.Code)
	}
	// Not an API call: a JSON 404, not the frontend's page.
	for _, c := range [][2]string{{"PUT", "/api/proposals"}, {"GET", "/api/nope"}} {
		if w := do(h, c[0], c[1], app); w.Code != 404 || !strings.Contains(w.Body.String(), "no such API call") {
			t.Errorf("%s %s: %d %s", c[0], c[1], w.Code, w.Body)
		}
	}
}

func TestSPA(t *testing.T) {
	t.Parallel()
	h := spa(testWeb)
	for _, c := range []struct {
		path, want, cache string
		code              int
	}{
		{"/", "<!doctype html>", "no-cache", 200},
		{"/forge/wiki", "<!doctype html>", "no-cache", 200}, // a client route: the app
		{"/assets/app.js", "console.log", "public, max-age=31536000, immutable", 200},
		{"/favicon.svg", "<svg/>", "", 200},
	} {
		w := do(h, "GET", c.path, "")
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.want) || w.Header().Get("Cache-Control") != c.cache {
			t.Errorf("%s: %d %q cache %q", c.path, w.Code, w.Body, w.Header().Get("Cache-Control"))
		}
	}
	// No build: a hint, not a blank page.
	if w := do(spa(fstest.MapFS{}), "GET", "/", ""); w.Code != 404 || !strings.Contains(w.Body.String(), "npm run build") {
		t.Errorf("unbuilt: %d %q", w.Code, w.Body)
	}
}

func TestHandleSnapshot(t *testing.T) {
	t.Parallel()
	// Not read yet: what it's doing, or why it can't.
	s := &server{auth: &auth{mode: "none"}}
	if w := do(http.HandlerFunc(s.handleSnapshot), "GET", "/", ""); w.Code != 503 || !strings.Contains(w.Body.String(), "reading the cluster") {
		t.Errorf("first read: %d %s", w.Code, w.Body)
	}
	s.err = errors.New("forbidden")
	if w := do(http.HandlerFunc(s.handleSnapshot), "GET", "/", ""); w.Code != 503 || !strings.Contains(w.Body.String(), "forbidden") {
		t.Errorf("failing: %d %s", w.Code, w.Body)
	}
	// Read before, failing now: the last one, marked stale. The cluster's
	// own domain is kept when none is configured; the user is named.
	s.snap = &Snapshot{Cluster: Cluster{Domain: "cluster.example"}}
	s.auth = &auth{mode: "proxy"}
	w := do(s.auth.wrap(http.NewServeMux()), "GET", "/", "") // a sanity check that wrap builds
	_ = w
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/snapshot", s.handleSnapshot)
	w = do(s.auth.wrap(mux), "GET", "/api/snapshot", "", "X-Auth-Request-User", "alice")
	var snap Snapshot
	_ = json.Unmarshal(w.Body.Bytes(), &snap)
	if w.Code != 200 || snap.Cluster.Domain != "cluster.example" || snap.Cluster.User != "alice" || len(snap.Warnings) != 1 || !strings.HasPrefix(snap.Warnings[0], "stale: ") {
		t.Errorf("stale: %d %+v", w.Code, snap)
	}
}

// countingSource counts reads of the demo cluster.
type countingSource struct {
	*Demo
	n atomic.Int64
}

func (c *countingSource) Snapshot(ctx context.Context) (*Snapshot, error) {
	c.n.Add(1)
	return c.Demo.Snapshot(ctx)
}

func TestReadsOnlyWhileWatched(t *testing.T) {
	t.Parallel()
	src := &countingSource{Demo: newDemo()}
	s := &server{src: src, auth: &auth{mode: "none"}, idle: 200 * time.Millisecond, interval: 10 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.loop(ctx, s.interval)

	// One read at start, then nothing while nobody looks.
	time.Sleep(100 * time.Millisecond)
	if n := src.n.Load(); n != 1 {
		t.Fatalf("unwatched: %d reads, want 1", n)
	}

	// A page asks: the snapshot is old, so it's read before the answer...
	before := time.Now()
	w := do(http.HandlerFunc(s.handleSnapshot), "GET", "/", "")
	var snap Snapshot
	_ = json.Unmarshal(w.Body.Bytes(), &snap)
	if w.Code != 200 || snap.Time.Before(before) {
		t.Fatalf("first request after idle: %d, snapshot from %v (asked at %v)", w.Code, snap.Time, before)
	}
	// ...and the loop reads on every tick while it keeps asking.
	n := src.n.Load()
	time.Sleep(60 * time.Millisecond)
	if src.n.Load() < n+3 {
		t.Errorf("watched: %d reads in 60ms, want several", src.n.Load()-n)
	}

	// Asking again within 2 ticks reuses the loop's read.
	n = src.n.Load()
	do(http.HandlerFunc(s.handleSnapshot), "GET", "/", "")
	if src.n.Load() > n+1 {
		t.Errorf("fresh snapshot read again: %d reads", src.n.Load()-n)
	}

	// Nobody asks for longer than idle: the loop stops.
	time.Sleep(300 * time.Millisecond)
	n = src.n.Load()
	time.Sleep(100 * time.Millisecond)
	if d := src.n.Load() - n; d != 0 {
		t.Errorf("idle again: %d reads, want 0", d)
	}
}

func TestReadsAlwaysWithoutIdle(t *testing.T) {
	t.Parallel()
	src := &countingSource{Demo: newDemo()}
	s := &server{src: src, auth: &auth{mode: "none"}, interval: 10 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.loop(ctx, s.interval)
	time.Sleep(100 * time.Millisecond)
	if n := src.n.Load(); n < 4 {
		t.Errorf("idle 0: %d reads in 100ms, want one per tick", n)
	}
}

func TestHandleRepo(t *testing.T) {
	t.Parallel()
	get := func(s *server) RepoState {
		var st RepoState
		w := do(http.HandlerFunc(s.handleRepo), "GET", "/", "")
		if w.Code != 200 {
			t.Errorf("code %d", w.Code)
		}
		_ = json.Unmarshal(w.Body.Bytes(), &st)
		return st
	}
	if st := get(&server{}); !strings.Contains(st.Error, "BALSA_REPO_URL") || st.Apps == nil {
		t.Errorf("no repo: %+v", st)
	}
	if st := get(&server{git: &fakeGit{stateErr: errors.New("rate limited")}}); st.Error != "rate limited" || st.Proposals == nil {
		t.Errorf("failing: %+v", st)
	}
	if st := get(&server{git: &fakeGit{state: &RepoState{Apps: []AppFile{{Name: "a"}}}}}); len(st.Apps) != 1 || st.Error != "" {
		t.Errorf("ok: %+v", st)
	}
}

func TestHandlePropose(t *testing.T) {
	t.Parallel()
	valid := `{"title":"Add web","body":"b","changes":[{"path":"apps/web.yaml","content":"name: web\nimage: nginx:1\n"}]}`
	for _, c := range []struct {
		name    string
		s       *server
		body    string
		headers []string
		code    int
		want    string
	}{
		{"no git", &server{auth: &auth{mode: "none"}, repo: Repo{Writable: true}}, valid, nil, 403, "read-only"},
		{"no credentials", &server{git: &fakeGit{}, auth: &auth{mode: "none"}}, valid, nil, 403, "no GitHub credentials"},
		{"not a writer", &server{git: &fakeGit{}, auth: &auth{mode: "proxy", writers: []string{"admins"}}, repo: Repo{Writable: true}}, valid,
			[]string{"X-Auth-Request-User", "bob", "X-Auth-Request-Groups", "family"}, 403, "only members of admins"},
		{"bad json", &server{git: &fakeGit{}, auth: &auth{mode: "none"}, repo: Repo{Writable: true, AppsPath: "apps"}}, "{", nil, 400, "bad request"},
		{"too big", &server{git: &fakeGit{}, auth: &auth{mode: "none"}, repo: Repo{Writable: true, AppsPath: "apps"}}, `{"title":"` + strings.Repeat("x", 2<<20) + `"}`, nil, 400, "bad request"},
		{"invalid", &server{git: &fakeGit{}, auth: &auth{mode: "none"}, repo: Repo{Writable: true, AppsPath: "apps"}}, `{"title":"x","changes":[{"path":"etc/passwd","content":"x"}]}`, nil, 422, "only apps/"},
		{"github fails", &server{git: &fakeGit{proposeErr: errors.New("github: 500")}, auth: &auth{mode: "none"}, repo: Repo{Writable: true, AppsPath: "apps"}}, valid, nil, 502, "github: 500"},
		{"ok", &server{git: &fakeGit{}, auth: &auth{mode: "proxy", writers: []string{"admins"}}, repo: Repo{Writable: true, AppsPath: "apps"}}, valid,
			[]string{"X-Auth-Request-User", "alice", "X-Auth-Request-Groups", "admins"}, 201, `"number":9`},
	} {
		t.Run(c.name, func(t *testing.T) {
			mux := http.NewServeMux()
			mux.HandleFunc("POST /api/proposals", c.s.handlePropose)
			w := do(secure(c.s.auth.wrap(mux)), "POST", "/api/proposals", c.body, c.headers...)
			if w.Code != c.code || !strings.Contains(w.Body.String(), c.want) {
				t.Errorf("%d %s", w.Code, w.Body)
			}
		})
	}
	// The signed-in user is passed on for the pull request.
	g := &fakeGit{}
	s := &server{git: g, auth: &auth{mode: "proxy"}, repo: Repo{Writable: true, AppsPath: "apps"}}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/proposals", s.handlePropose)
	do(secure(s.auth.wrap(mux)), "POST", "/api/proposals", valid, "X-Auth-Request-Preferred-Username", "carol")
	if g.user != "carol" || g.got == nil || g.got.Title != "Add web" {
		t.Errorf("user %q, request %+v", g.user, g.got)
	}
}

func TestRules(t *testing.T) {
	t.Parallel()
	tpl := &ForwardTemplate{APIVersion: "r/v1", Kind: "PortForward"}
	ptpl := &ForwardTemplate{APIVersion: "r/v1", Kind: "FirewallPolicy"}
	for _, c := range []struct {
		name  string
		s     *server
		path  string
		kinds []string
	}{
		{"no folder", &server{repo: Repo{AppsPath: "apps", DNSFile: "b/v.yaml"}, snap: &Snapshot{Router: &Router{Template: tpl}}}, "", nil},
		{"not read yet", &server{repo: Repo{AppsPath: "apps", ForwardsPath: "router"}}, "", nil},
		{"no router", &server{repo: Repo{AppsPath: "apps", ForwardsPath: "router"}, snap: &Snapshot{}}, "", nil},
		{"router, nothing to copy", &server{repo: Repo{AppsPath: "apps", ForwardsPath: "router"}, snap: &Snapshot{Router: &Router{}}}, "router", nil},
		{"forwards", &server{repo: Repo{AppsPath: "apps", ForwardsPath: "router"}, snap: &Snapshot{Router: &Router{Template: tpl}}}, "router", []string{"PortForward"}},
		{"forwards and firewall", &server{repo: Repo{AppsPath: "apps", ForwardsPath: "router"}, snap: &Snapshot{Router: &Router{Template: tpl, Firewall: &Firewall{Template: ptpl}}}}, "router", []string{"PortForward", "FirewallPolicy"}},
		{"firewall without a template", &server{repo: Repo{AppsPath: "apps", ForwardsPath: "router"}, snap: &Snapshot{Router: &Router{Firewall: &Firewall{}}}}, "router", nil},
	} {
		r := c.s.rules()
		var kinds []string
		for _, k := range r.RouterKinds {
			kinds = append(kinds, k.Kind)
		}
		if r.RouterPath != c.path || strings.Join(kinds, ",") != strings.Join(c.kinds, ",") || r.AppsPath != "apps" || r.DNSFile != c.s.repo.DNSFile {
			t.Errorf("%s: %+v", c.name, r)
		}
	}
}

func TestEnv(t *testing.T) {
	t.Setenv("BALSA_TEST_X", "")
	if env("BALSA_TEST_X", "d") != "d" {
		t.Error("empty: the default")
	}
	t.Setenv("BALSA_TEST_X", "v")
	if env("BALSA_TEST_X", "d") != "v" {
		t.Error("set: the value")
	}
}

// clean clears the environment run reads, so the developer's own doesn't leak in.
func clean(t *testing.T) {
	for _, k := range []string{"LISTEN", "BALSA_DEMO", "BALSA_DOMAIN", "BALSA_ARGOCD_URL", "BALSA_REPO_URL", "BALSA_REPO_BRANCH", "BALSA_APPS_PATH",
		"BALSA_ROUTER_FORWARDS_PATH", "BALSA_ROUTER_FORWARDS", "BALSA_ROUTER", "BALSA_ROUTER_POLICIES", "BALSA_ROUTER_ZONES", "BALSA_ROUTER_NETWORKS",
		"BALSA_DNS_FILE", "BALSA_DNS_SERVER", "BALSA_DNS_PUBLIC", "BALSA_AUTH", "BALSA_WRITE_GROUPS", "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET",
		"BALSA_URL", "BALSA_SESSION_KEY", "BALSA_LAN_CIDRS", "BALSA_DEMO_MERGE_IN", "BALSA_DEMO_READONLY", "BALSA_ARGOCD_NAMESPACE",
		"GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_INSTALLATION_ID", "GITHUB_TOKEN", "GITHUB_API_URL", "BALSA_TRAEFIK_METRICS",
		"KUBERNETES_SERVICE_HOST", "KUBERNETES_SERVICE_PORT"} {
		t.Setenv(k, "")
	}
	t.Setenv("KUBECONFIG", filepath.Join(t.TempDir(), "none"))
}

// serve runs the console and returns its address and a stop that waits for
// run to return.
func serve(t *testing.T, args ...string) (string, func() error) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	addr := make(chan net.Addr, 1)
	done := make(chan error, 1)
	go func() { done <- run(ctx, args, func(a net.Addr) { addr <- a }) }()
	select {
	case a := <-addr:
		return "http://" + a.String(), func() error { cancel(); return <-done }
	case err := <-done:
		cancel()
		t.Fatalf("run: %v", err)
	}
	return "", nil
}

// waitFor polls a URL until it answers 200 (the first cluster read is
// asynchronous), for a few seconds at most.
func waitFor(t *testing.T, url string) []byte {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		resp, err := http.Get(url)
		if err == nil {
			b, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode == 200 {
				return b
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s: not ready (%v)", url, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestRunDemo(t *testing.T) {
	clean(t)
	t.Setenv("BALSA_DEMO_MERGE_IN", "1ms")
	t.Setenv("BALSA_DEMO_READONLY", "true")
	t.Setenv("BALSA_LAN_CIDRS", "192.0.2.0/24,198.51.100.0/24")
	static := t.TempDir()
	if err := os.WriteFile(filepath.Join(static, "index.html"), []byte("static build"), 0o600); err != nil {
		t.Fatal(err)
	}
	url, stop := serve(t, "--demo", "--listen", "127.0.0.1:0", "--interval", "10ms", "--static", static)
	var snap Snapshot
	if err := json.Unmarshal(waitFor(t, url+"/api/snapshot"), &snap); err != nil {
		t.Fatal(err)
	}
	if !snap.Cluster.Demo || snap.Cluster.Domain != demoDomain || snap.Cluster.Repo.Writable || snap.Cluster.Repo.DNSFile != demoDNSFile || len(snap.Cluster.LANCIDRs) != 2 {
		t.Errorf("cluster: %+v", snap.Cluster)
	}
	if b := waitFor(t, url+"/"); string(b) != "static build" {
		t.Errorf("--static: %q", b)
	}
	if err := stop(); err != nil {
		t.Errorf("stop: %v", err)
	}
}

// Embedded frontend, a writable demo, proposals that merge themselves.
func TestRunDemoMerges(t *testing.T) {
	clean(t)
	t.Setenv("BALSA_DEMO", "true")
	t.Setenv("BALSA_DEMO_MERGE_IN", "1ms")
	url, stop := serve(t, "--listen", "127.0.0.1:0", "--interval", "10ms")
	defer stop()
	waitFor(t, url+"/api/snapshot")
	req, _ := http.NewRequest("POST", url+"/api/proposals", strings.NewReader(`{"title":"Add web","changes":[{"path":"apps/web.yaml","content":"name: web\nimage: nginx:1\n"}]}`))
	req.Header.Set("X-Balsa-Console", "1")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 201 {
		t.Fatalf("propose: %v %v", resp, err)
	}
	resp.Body.Close()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var st RepoState
		_ = json.Unmarshal(waitFor(t, url+"/api/repo"), &st)
		merged := false
		for _, a := range st.Apps {
			merged = merged || a.Name == "web"
		}
		if merged {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the proposal didn't merge")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A real cluster (a fake API server) with a GitHub repo, the router and DNS.
func TestRunCluster(t *testing.T) {
	clean(t)
	kc := fakeAPIServer(t)
	t.Setenv("BALSA_REPO_URL", "https://github.com/you/homelab")
	t.Setenv("GITHUB_TOKEN", "tok")
	t.Setenv("GITHUB_API_URL", "http://127.0.0.1:1")
	t.Setenv("BALSA_DOMAIN", "example.com")
	t.Setenv("BALSA_ROUTER_FORWARDS", "router.example.com/v1alpha1/portforwards")
	t.Setenv("BALSA_ROUTER_FORWARDS_PATH", "/router/")
	t.Setenv("BALSA_DNS_FILE", "/balsa/blocky/values.yaml")
	t.Setenv("BALSA_DNS_SERVER", "127.0.0.1:1")
	t.Setenv("BALSA_DNS_PUBLIC", "none")
	url, stop := serve(t, "--kubeconfig", kc, "--listen", "127.0.0.1:0", "--interval", "10ms")
	var snap Snapshot
	if err := json.Unmarshal(waitFor(t, url+"/api/snapshot"), &snap); err != nil {
		t.Fatal(err)
	}
	r := snap.Cluster.Repo
	if !r.Writable || r.ForwardsPath != "router" || r.DNSFile != "balsa/blocky/values.yaml" || snap.Cluster.ArgoCD != "https://argocd.example.com" || snap.Cluster.Version != "v1.34.1+k3s1" {
		t.Errorf("cluster: %+v", snap.Cluster)
	}
	if b := waitFor(t, url+"/api/dns?name=example.com"); !strings.Contains(string(b), `"error"`) || strings.Contains(string(b), `"public"`) {
		t.Errorf("dns with no public resolver: %s", b)
	}
	if err := stop(); err != nil {
		t.Error(err)
	}
}

func TestRunFails(t *testing.T) {
	kc := fakeAPIServer(t)
	for _, c := range []struct {
		name string
		env  map[string]string
		args []string
		step string // "": not a stepError
		is   error
	}{
		{"help", nil, []string{"-h"}, "", flag.ErrHelp},
		{"bad flag", nil, []string{"--nope"}, "", nil},
		{"sign-in", map[string]string{"BALSA_AUTH": "magic"}, []string{"--demo"}, "sign-in", nil},
		{"oidc without a client", map[string]string{"OIDC_ISSUER": "https://id.example.com"}, []string{"--demo"}, "sign-in", nil},
		{"merge-in", map[string]string{"BALSA_DEMO_MERGE_IN": "soon"}, []string{"--demo"}, "BALSA_DEMO_MERGE_IN", nil},
		{"no cluster", nil, []string{"--kubeconfig", "/nonexistent"}, "kubernetes", nil},
		{"router", map[string]string{"BALSA_ROUTER_POLICIES": "a/b/c/d"}, []string{"--kubeconfig", kc}, "router", nil},
		{"github credentials", map[string]string{"BALSA_REPO_URL": "https://github.com/you/homelab", "GITHUB_APP_ID": "1"}, []string{"--kubeconfig", kc}, "github credentials", nil},
		{"config repo", map[string]string{"BALSA_REPO_URL": "not a repo"}, []string{"--kubeconfig", kc}, "config repo", nil},
		{"listen", nil, []string{"--demo", "--listen", "256.0.0.1:99999"}, "serve", nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			clean(t)
			for k, v := range c.env {
				t.Setenv(k, v)
			}
			flagOut := os.Stderr
			devnull, _ := os.Open(os.DevNull)
			os.Stderr = devnull // the flag set's usage
			err := run(context.Background(), c.args, nil)
			os.Stderr = flagOut
			devnull.Close()
			var se stepError
			switch {
			case err == nil:
				t.Fatal("want an error")
			case c.is != nil:
				if !errors.Is(err, c.is) {
					t.Errorf("got %v, want %v", err, c.is)
				}
			case c.step == "":
				if errors.As(err, &se) {
					t.Errorf("a flag error, not %v", err)
				}
			case !errors.As(err, &se) || se.step != c.step:
				t.Errorf("got %v, want step %s", err, c.step)
			default:
				if !strings.HasPrefix(se.Error(), c.step+": ") || errors.Unwrap(se) == nil {
					t.Errorf("error text %q", se.Error())
				}
			}
		})
	}
}

// fakeAPIServer is a Kubernetes API server answering the version and empty
// lists; it returns a kubeconfig for it.
func fakeAPIServer(t *testing.T) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/version":
			fmt.Fprint(w, `{"gitVersion":"v1.34.1+k3s1"}`)
		case strings.HasPrefix(r.URL.Path, "/api/v1/"):
			kind := map[string]string{"nodes": "NodeList", "pods": "PodList", "services": "ServiceList", "persistentvolumeclaims": "PersistentVolumeClaimList", "events": "EventList"}[r.URL.Path[len("/api/v1/"):]]
			fmt.Fprintf(w, `{"kind":%q,"apiVersion":"v1","metadata":{},"items":[]}`, kind)
		case strings.HasPrefix(r.URL.Path, "/apis/networking.k8s.io/"):
			fmt.Fprint(w, `{"kind":"IngressList","apiVersion":"networking.k8s.io/v1","metadata":{},"items":[]}`)
		default:
			fmt.Fprint(w, `{"apiVersion":"v1","kind":"List","metadata":{},"items":[]}`)
		}
	}))
	t.Cleanup(srv.Close)
	cfg := filepath.Join(t.TempDir(), "kubeconfig")
	kc := fmt.Sprintf("apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: %q}}]\nusers: [{name: u, user: {token: t}}]\ncontexts: [{name: x, context: {cluster: c, user: u}}]\ncurrent-context: x\n", srv.URL)
	if err := os.WriteFile(cfg, []byte(kc), 0o600); err != nil {
		t.Fatal(err)
	}
	return cfg
}
