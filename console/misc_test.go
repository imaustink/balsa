package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// ---- sign-in ----

func TestAuthFromEnv(t *testing.T) {
	f := newFakeIssuer(t)
	for _, c := range []struct {
		name string
		env  map[string]string
		mode string
		bad  string
	}{
		{"default", nil, "none", ""},
		{"proxy", map[string]string{"BALSA_AUTH": "proxy", "BALSA_WRITE_GROUPS": " admins , ,ops"}, "proxy", ""},
		{"oidc from the issuer", map[string]string{"OIDC_ISSUER": f.URL, "OIDC_CLIENT_ID": "console", "OIDC_CLIENT_SECRET": "s", "BALSA_URL": "https://console.example.com/"}, "oidc", ""},
		{"oidc, no client", map[string]string{"BALSA_AUTH": "oidc", "OIDC_ISSUER": f.URL}, "", "OIDC_CLIENT_ID"},
		{"oidc, no url", map[string]string{"OIDC_ISSUER": f.URL, "OIDC_CLIENT_ID": "c", "OIDC_CLIENT_SECRET": "s", "BALSA_URL": "console"}, "", "BALSA_URL"},
		{"unknown", map[string]string{"BALSA_AUTH": "magic"}, "", "oidc, proxy or none"},
	} {
		t.Run(c.name, func(t *testing.T) {
			clean(t)
			for k, v := range c.env {
				t.Setenv(k, v)
			}
			a, err := authFromEnv()
			if c.bad != "" {
				if err == nil || !strings.Contains(err.Error(), c.bad) {
					t.Fatalf("want an error about %s, got %v", c.bad, err)
				}
				return
			}
			if err != nil || a.mode != c.mode {
				t.Fatalf("%+v %v", a, err)
			}
			if c.mode == "proxy" && strings.Join(a.writers, ",") != "admins,ops" {
				t.Errorf("writers: %q", a.writers)
			}
			if want := map[string]string{"oidc": "/auth/logout"}[c.mode]; a.signOut() != want {
				t.Errorf("signOut %q, want %q", a.signOut(), want)
			}
		})
	}
}

func TestOIDCProviderDown(t *testing.T) {
	t.Parallel()
	f := newFakeIssuer(t)
	o, err := newOIDCAuth(f.URL, "console", "s3cret", "https://console.example.com", "a-session-key")
	if err != nil {
		t.Fatal(err)
	}
	f.Close() // before anyone asks it anything
	a := &auth{mode: "oidc", oidc: o}
	w := httptest.NewRecorder()
	a.wrap(http.NewServeMux()).ServeHTTP(w, httptest.NewRequest("GET", "/auth/login", nil))
	if w.Code != http.StatusBadGateway {
		t.Errorf("login with the provider down: %d", w.Code)
	}
}

func TestOIDCCallbackFailures(t *testing.T) {
	t.Parallel()
	login := func(t *testing.T) (*fakeIssuer, *browser, url.Values) {
		f, b := testAuth(t)
		w := b.get("/auth/login")
		u, _ := url.Parse(f.authorize(t, w.Header().Get("Location")))
		return f, b, u.Query()
	}
	t.Run("provider error", func(t *testing.T) {
		t.Parallel()
		_, b, _ := login(t)
		if w := b.get("/auth/callback?error=access_denied&error_description=not+in+the+group"); w.Code != 403 || !strings.Contains(w.Body.String(), "not in the group") {
			t.Errorf("%d %s", w.Code, w.Body)
		}
	})
	t.Run("state mismatch", func(t *testing.T) {
		t.Parallel()
		_, b, q := login(t)
		if w := b.get("/auth/callback?code=" + q.Get("code") + "&state=other"); w.Code != 400 {
			t.Errorf("%d %s", w.Code, w.Body)
		}
	})
	t.Run("code refused", func(t *testing.T) {
		t.Parallel()
		_, b, q := login(t)
		if w := b.get("/auth/callback?code=bogus&state=" + url.QueryEscape(q.Get("state"))); w.Code != 502 {
			t.Errorf("%d %s", w.Code, w.Body)
		}
	})
	t.Run("no login cookie", func(t *testing.T) {
		t.Parallel()
		_, b := testAuth(t)
		if w := b.get("/auth/callback?code=x&state=y"); w.Code != 302 || w.Header().Get("Location") != "/auth/login" {
			t.Errorf("%d %s", w.Code, w.Header().Get("Location"))
		}
	})
}

// ---- the demo ----

func TestDemoFreeAddress(t *testing.T) {
	t.Parallel()
	d := newDemo()
	first := d.freeAddress()
	if first == "" || first == "192.0.2.200" {
		t.Fatalf("first free: %q", first)
	}
	// An app that asks for it takes it.
	d.setApp("game", "name: game\nimage: x:1\nloadBalancer: {enabled: true, address: "+first+"}\n", time.Now())
	if next := d.freeAddress(); next == first || next == "" {
		t.Errorf("after %s: %q", first, next)
	}
	// All taken: nothing.
	for i := 0; i < 49; i++ {
		d.lbs[fmt.Sprint("x", i)] = fmt.Sprintf("192.0.2.%d", 201+i)
	}
	if a := d.freeAddress(); a != "" {
		t.Errorf("full pool: %q", a)
	}
}

// Merges that delete: an app, a forward.
func TestDemoTickDeletes(t *testing.T) {
	t.Parallel()
	d := newDemo()
	ctx := context.Background()
	if _, err := d.Propose(ctx, ProposeRequest{Title: "Remove", Changes: []FileChange{
		{Path: demoAppsPath + "/minecraft.yaml", Delete: true},
		{Path: demoForwardsPath + "/" + ForwardPrefix + "minecraft-java.yaml", Delete: true},
	}}, "alice"); err != nil {
		t.Fatal(err)
	}
	d.mu.Lock()
	d.tick(time.Now().Add(d.mergeIn + time.Second))
	d.mu.Unlock()
	st, _ := d.State(ctx)
	for _, a := range st.Apps {
		if a.Name == "minecraft" {
			t.Error("minecraft is still there")
		}
	}
	if len(st.Forwards) != 0 {
		t.Errorf("forwards: %+v", st.Forwards)
	}
	snap, _ := d.Snapshot(ctx)
	for _, f := range snap.Router.Forwards {
		if f.ID == "minecraft-java" {
			t.Error("the forward is still on the router")
		}
	}
}

func TestDemoBadFiles(t *testing.T) {
	t.Parallel()
	if _, ok := demoForward("not: [yaml"); ok {
		t.Error("forward from bad YAML")
	}
	if _, ok := demoPolicy("spec: {}"); ok {
		t.Error("policy without a name")
	}
	p, ok := demoPolicy("metadata: {name: x}\nspec: {enabled: false, action: BLOCK}\n")
	if !ok || p.Enabled || p.Protocol != "all" || p.Name != "x" {
		t.Errorf("policy: %+v", p)
	}
}

// ---- DNS ----

func TestWithPort(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{"": "", "192.0.2.1": "192.0.2.1:53", "192.0.2.1:5353": "192.0.2.1:5353", "dns.example": "dns.example:53", "2001:db8::1": "[2001:db8::1]:53"} {
		if got := withPort(in); got != want {
			t.Errorf("withPort(%q) = %q, want %q", in, got, want)
		}
	}
}

// Answers are kept for a while; failures aren't.
func TestResolverCache(t *testing.T) {
	t.Parallel()
	lan := fakeDNS(t, map[string][]string{"nas.home.arpa": {"192.0.2.30"}})
	r := newNetResolver(lan, "")
	ctx := context.Background()
	if a := r.lookup(ctx, r.lan, "nas.home.arpa"); len(a.Addrs) != 1 {
		t.Fatalf("first: %+v", a)
	}
	r.mu.Lock()
	r.cache[r.lan+" nas.home.arpa"] = cachedLookup{Lookup{Addrs: []string{"cached"}}, time.Now()}
	r.mu.Unlock()
	if a := r.lookup(ctx, r.lan, "nas.home.arpa"); a.Addrs[0] != "cached" {
		t.Errorf("not from the cache: %+v", a)
	}
	// An old answer is asked again.
	r.mu.Lock()
	r.cache[r.lan+" nas.home.arpa"] = cachedLookup{Lookup{Addrs: []string{"cached"}}, time.Now().Add(-time.Minute)}
	r.mu.Unlock()
	if a := r.lookup(ctx, r.lan, "nas.home.arpa"); a.Addrs[0] != "192.0.2.30" {
		t.Errorf("stale answer kept: %+v", a)
	}
	// A full cache starts over.
	r.mu.Lock()
	for i := 0; i < 4097; i++ {
		r.cache[fmt.Sprint(i)] = cachedLookup{}
	}
	r.mu.Unlock()
	r.lookup(ctx, r.lan, "other.home.arpa")
	r.mu.Lock()
	n := len(r.cache)
	r.mu.Unlock()
	if n != 1 {
		t.Errorf("cache size %d after a reset", n)
	}
	// Errors aren't cached.
	dead := newNetResolver("127.0.0.1:1", "")
	dead.lookup(ctx, dead.lan, "x.example")
	if len(dead.cache) != 0 {
		t.Error("an error was cached")
	}
}

// ---- GitHub ----

func TestGitHubStateCache(t *testing.T) {
	t.Parallel()
	var calls atomic.Int64
	var fail atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if fail.Load() {
			w.WriteHeader(500)
			w.Write([]byte(`{"message":"down"}`))
			return
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "/contents/apps"):
			w.Write([]byte(`[]`))
		case strings.HasSuffix(r.URL.Path, "/pulls"):
			w.Write([]byte(`[]`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	g, _ := newGitHub("https://github.com/you/homelab", "main", "apps", staticToken("tok"), srv.URL)
	ctx := context.Background()

	// Down before the first read: an error.
	fail.Store(true)
	if _, err := g.State(ctx); err == nil || !strings.Contains(err.Error(), "github: 500 down") {
		t.Fatalf("want the error, got %v", err)
	}
	fail.Store(false)
	if st, err := g.State(ctx); err != nil || st.Error != "" {
		t.Fatalf("%+v %v", st, err)
	}
	n := calls.Load()
	if _, err := g.State(ctx); err != nil || calls.Load() != n {
		t.Errorf("not cached: %d calls, then %d", n, calls.Load())
	}
	// Expired, and GitHub is down: the last state, with the error.
	g.mu.Lock()
	g.at = time.Now().Add(-time.Minute)
	g.mu.Unlock()
	fail.Store(true)
	st, err := g.State(ctx)
	if err != nil || !strings.Contains(st.Error, "500") || st.Apps == nil {
		t.Errorf("stale: %+v %v", st, err)
	}
	// After a proposal, the cache is dropped.
	g.invalidate()
	if g.cached != nil {
		t.Error("invalidate kept the cache")
	}
}

func TestGitHubProposeFailures(t *testing.T) {
	t.Parallel()
	for _, step := range []string{"ref", "commit-get", "tree", "commit", "branch", "pull"} {
		t.Run(step, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				p := strings.TrimPrefix(r.URL.Path, "/repos/you/homelab")
				at := map[string]string{
					"GET /git/ref/heads/main": "ref", "GET /git/commits/base": "commit-get", "POST /git/trees": "tree",
					"POST /git/commits": "commit", "POST /git/refs": "branch", "POST /pulls": "pull",
				}[r.Method+" "+p]
				if at == step {
					w.WriteHeader(422)
					w.Write([]byte(`{"message":"nope"}`))
					return
				}
				switch at {
				case "ref":
					w.Write([]byte(`{"object":{"sha":"base"}}`))
				case "commit-get":
					w.Write([]byte(`{"tree":{"sha":"t0"}}`))
				default:
					w.Write([]byte(`{"sha":"x","number":1,"html_url":"u"}`))
				}
			}))
			defer srv.Close()
			g, _ := newGitHub("https://github.com/you/homelab", "main", "apps", staticToken("tok"), srv.URL)
			_, err := g.Propose(context.Background(), ProposeRequest{Title: "t", Changes: []FileChange{{Path: "apps/a.yaml", Content: "x"}, {Path: "apps/b.yaml", Delete: true}}}, "")
			var ge *ghError
			if err == nil || !errors.As(err, &ge) || ge.Status != 422 || !strings.Contains(err.Error(), "nope") {
				t.Errorf("want a 422, got %v", err)
			}
		})
	}
}

func TestGitHubMisc(t *testing.T) {
	t.Parallel()
	if (&ghError{404, "Not Found"}).Error() != "github: 404 Not Found" {
		t.Error("ghError text")
	}
	if _, err := decodeB64("!!!"); err == nil {
		t.Error("bad base64")
	}
	if b, err := decodeB64("aGVs\nbG8=\r\n"); err != nil || string(b) != "hello" {
		t.Errorf("wrapped base64: %q %v", b, err)
	}
	// Enterprise Server: the API is on the same host.
	g, err := newGitHub("git@github.example.com:you/homelab.git", "main", "/apps/", nil, "") // check-public: ok (a test value)
	if err != nil || g.api != "https://github.example.com/api/v3" || g.appsPath != "apps" || g.repo != "homelab" || g.Writable() {
		t.Errorf("%+v %v", g, err)
	}
	// A token source that fails fails the call.
	g2, _ := newGitHub("https://github.com/you/homelab", "main", "apps", failingToken{}, "http://127.0.0.1:1")
	if _, err := g2.State(context.Background()); err == nil || !strings.Contains(err.Error(), "no token") {
		t.Errorf("want the token error, got %v", err)
	}
}

type failingToken struct{}

func (failingToken) Token(context.Context) (string, error) { return "", errors.New("no token") }

func TestParseRSAKeyErrors(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ name, pem, want string }{
		{"not pem", "hello", "not a PEM"},
		{"garbage", "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----", "private key"}, // check-public: ok (a test value)
	} {
		if _, err := parseRSAKey(c.pem); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", c.name, err)
		}
	}
	if _, err := newAppToken("1", "", "nope"); err == nil {
		t.Error("newAppToken with a bad key")
	}
}

// ---- traffic ----

func TestTraefikURLs(t *testing.T) {
	pods := []corev1.Pod{
		{ObjectMeta: metav1.ObjectMeta{Namespace: "kube-system", Name: "traefik-a", Labels: map[string]string{"app.kubernetes.io/name": "traefik"}},
			Status: corev1.PodStatus{Phase: corev1.PodRunning, PodIP: "10.42.0.5"}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "kube-system", Name: "traefik-b", Labels: map[string]string{"app.kubernetes.io/name": "traefik"}},
			Spec:   corev1.PodSpec{Containers: []corev1.Container{{Ports: []corev1.ContainerPort{{Name: "web", ContainerPort: 8000}, {Name: "metrics", ContainerPort: 9101}}}}},
			Status: corev1.PodStatus{Phase: corev1.PodRunning, PodIP: "10.42.0.6"}},
		{ObjectMeta: metav1.ObjectMeta{Name: "traefik-pending", Labels: map[string]string{"app.kubernetes.io/name": "traefik"}}, Status: corev1.PodStatus{Phase: corev1.PodPending}},
		{ObjectMeta: metav1.ObjectMeta{Name: "other"}, Status: corev1.PodStatus{Phase: corev1.PodRunning, PodIP: "10.42.0.7"}},
	}
	t.Setenv("BALSA_TRAEFIK_METRICS", "")
	got := traefikURLs(pods)
	if len(got) != 2 || got["kube-system/traefik-a"] != "http://10.42.0.5:9100/metrics" || got["kube-system/traefik-b"] != "http://10.42.0.6:9101/metrics" {
		t.Errorf("from pods: %v", got)
	}
	t.Setenv("BALSA_TRAEFIK_METRICS", "http://127.0.0.1:9100/metrics, http://127.0.0.1:9101/metrics")
	if got := traefikURLs(pods); len(got) != 2 {
		t.Errorf("from the environment: %v", got)
	}
}

func TestTrafficScrapeFailures(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer srv.Close()
	m := &trafficMeter{http: srv.Client()}
	ctx := context.Background()
	if _, err := m.scrape(ctx, srv.URL); err == nil || !strings.Contains(err.Error(), "503") {
		t.Errorf("status: %v", err)
	}
	if _, err := m.scrape(ctx, "http://127.0.0.1:1/metrics"); err == nil {
		t.Error("unreachable: no error")
	}
	if _, err := m.scrape(ctx, "::bad url"); err == nil {
		t.Error("bad URL: no error")
	}
}

// ---- small helpers ----

func TestFirstNonNil(t *testing.T) {
	t.Parallel()
	o := map[string]any{"spec": map[string]any{"n": float64(8080), "s": "443", "nil": nil, "i": int64(22)}}
	for path, want := range map[string]any{"n": int64(8080), "s": "443", "nil": "", "missing": "", "i": int64(22)} {
		if got := firstNonNil(o, "spec", path); got != want {
			t.Errorf("%s: %#v, want %#v", path, got, want)
		}
	}
}

func TestTemplateWithoutSpec(t *testing.T) {
	t.Parallel()
	u := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "r/v1", "kind": "PortForward", "metadata": map[string]any{"name": "x"}}}
	if tpl := template(u, perForward); tpl.Spec == nil || len(tpl.Spec) != 0 || tpl.Kind != "PortForward" {
		t.Errorf("%+v", tpl)
	}
}
