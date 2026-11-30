package main

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

// fakeIssuer is a tiny OpenID provider: discovery, keys, and a token
// endpoint that hands out an ID token for a code it issued, if the PKCE
// verifier matches.
type fakeIssuer struct {
	*httptest.Server
	key    *rsa.PrivateKey
	mu     sync.Mutex
	codes  map[string]fakeGrant
	claims map[string]any
	nonce  string // overrides the requested nonce when set
}

type fakeGrant struct{ nonce, challenge string }

func newFakeIssuer(t *testing.T) *fakeIssuer {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeIssuer{key: key, codes: map[string]fakeGrant{}, claims: map[string]any{
		"sub": "u1", "preferred_username": "alice", "email": "alice@example.com", "groups": []string{"homelab-admins"},
	}}
	mux := http.NewServeMux()
	f.Server = httptest.NewServer(mux)
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"issuer": f.URL, "authorization_endpoint": f.URL + "/authorize", "token_endpoint": f.URL + "/token",
			"jwks_uri": f.URL + "/jwks", "end_session_endpoint": f.URL + "/end-session",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		f.mu.Lock()
		g, ok := f.codes[r.Form.Get("code")]
		delete(f.codes, r.Form.Get("code"))
		f.mu.Unlock()
		sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if !ok || base64.RawURLEncoding.EncodeToString(sum[:]) != g.challenge {
			w.WriteHeader(http.StatusBadRequest)
			json.NewEncoder(w).Encode(map[string]string{"error": "invalid_grant"})
			return
		}
		c := map[string]any{"iss": f.URL, "aud": "console", "exp": time.Now().Add(time.Hour).Unix(), "iat": time.Now().Unix(), "nonce": g.nonce}
		if f.nonce != "" {
			c["nonce"] = f.nonce
		}
		for k, v := range f.claims {
			c[k] = v
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"access_token": "at", "token_type": "Bearer", "id_token": f.sign(t, c)})
	})
	t.Cleanup(f.Close)
	return f
}

func (f *fakeIssuer) sign(t *testing.T, claims map[string]any) string {
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: jose.JSONWebKey{Key: f.key, KeyID: "k1"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(claims)
	jws, err := signer.Sign(b)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := jws.CompactSerialize()
	return s
}

// authorize plays the browser at the provider: it takes the console's
// redirect, and returns the callback URL with a fresh code.
func (f *fakeIssuer) authorize(t *testing.T, loc string) string {
	t.Helper()
	u, err := url.Parse(loc)
	if err != nil || !strings.HasPrefix(loc, f.URL+"/authorize") {
		t.Fatalf("not sent to the provider: %s", loc)
	}
	q := u.Query()
	if q.Get("code_challenge_method") != "S256" || q.Get("client_id") != "console" || !strings.Contains(q.Get("scope"), "groups") {
		t.Fatalf("authorize request: %v", q)
	}
	code := rand.Text()
	f.mu.Lock()
	f.codes[code] = fakeGrant{nonce: q.Get("nonce"), challenge: q.Get("code_challenge")}
	f.mu.Unlock()
	return q.Get("redirect_uri") + "?code=" + code + "&state=" + url.QueryEscape(q.Get("state"))
}

type browser struct {
	t       *testing.T
	h       http.Handler
	cookies map[string]*http.Cookie
}

func (b *browser) get(target string) *httptest.ResponseRecorder {
	b.t.Helper()
	r := httptest.NewRequest("GET", target, nil)
	for _, c := range b.cookies {
		r.AddCookie(c)
	}
	w := httptest.NewRecorder()
	b.h.ServeHTTP(w, r)
	for _, c := range w.Result().Cookies() {
		if c.MaxAge < 0 {
			delete(b.cookies, c.Name)
		} else {
			b.cookies[c.Name] = c
		}
	}
	return w
}

func testAuth(t *testing.T, writers ...string) (*fakeIssuer, *browser) {
	t.Helper()
	f := newFakeIssuer(t)
	o, err := newOIDCAuth(f.URL, "console", "s3cret", "https://console.example.com", "")
	if err != nil {
		t.Fatal(err)
	}
	a := &auth{mode: "oidc", oidc: o, writers: writers}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/me", func(w http.ResponseWriter, r *http.Request) {
		id := who(r)
		writeJSON(w, 200, map[string]any{"name": id.Name, "groups": id.Groups, "write": a.canWrite(id)})
	})
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("page")) })
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	return f, &browser{t: t, h: &testHandler{a.wrap(mux), o}, cookies: map[string]*http.Cookie{}}
}

// testHandler keeps the oidcAuth at hand, to move its clock.
type testHandler struct {
	http.Handler
	oidc *oidcAuth
}

func (b *browser) signIn(f *fakeIssuer, next string) *httptest.ResponseRecorder {
	b.t.Helper()
	w := b.get("/auth/login?next=" + url.QueryEscape(next))
	if w.Code != http.StatusFound {
		b.t.Fatalf("login: %d %s", w.Code, w.Body)
	}
	cb := f.authorize(b.t, w.Header().Get("Location"))
	u, _ := url.Parse(cb)
	if u.Host != "console.example.com" || u.Path != "/auth/callback" {
		b.t.Fatalf("redirect_uri: %s", cb)
	}
	return b.get(u.RequestURI())
}

func TestOIDCSignIn(t *testing.T) {
	f, b := testAuth(t)

	if w := b.get("/healthz"); w.Code != 200 {
		t.Fatalf("healthz needs no sign-in: %d", w.Code)
	}
	if w := b.get("/api/me"); w.Code != http.StatusUnauthorized {
		t.Fatalf("api without a session: %d", w.Code)
	}
	if w := b.get("/apps?x=1"); w.Code != http.StatusFound || w.Header().Get("Location") != "/auth/login?next=%2Fapps%3Fx%3D1" {
		t.Fatalf("page without a session: %d %s", w.Code, w.Header().Get("Location"))
	}

	w := b.signIn(f, "/apps?x=1")
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/apps?x=1" {
		t.Fatalf("callback: %d %s %s", w.Code, w.Header().Get("Location"), w.Body)
	}
	s := b.cookies[sessionCookie]
	if s == nil || !s.HttpOnly || !s.Secure || s.SameSite != http.SameSiteLaxMode {
		t.Fatalf("session cookie: %+v", s)
	}
	if _, ok := b.cookies[loginCookie]; ok {
		t.Fatal("the login cookie should be gone after the callback")
	}
	w = b.get("/api/me")
	var me struct {
		Name   string
		Groups []string
		Write  bool
	}
	json.Unmarshal(w.Body.Bytes(), &me)
	if w.Code != 200 || me.Name != "alice" || len(me.Groups) != 1 || me.Groups[0] != "homelab-admins" || !me.Write {
		t.Fatalf("me: %d %s", w.Code, w.Body)
	}

	// The cookie is sealed: change a byte and it's no session at all.
	v := []byte(s.Value)
	v[len(v)/2] ^= 1
	b.cookies[sessionCookie] = &http.Cookie{Name: sessionCookie, Value: string(v)}
	if w := b.get("/api/me"); w.Code != http.StatusUnauthorized {
		t.Fatalf("tampered cookie: %d", w.Code)
	}

	// Sign out: the cookie goes, and so does the provider's session.
	b.cookies[sessionCookie] = s
	w = b.get("/auth/logout")
	if w.Header().Get("Location") != f.URL+"/end-session" || b.cookies[sessionCookie] != nil {
		t.Fatalf("logout: %s %v", w.Header().Get("Location"), b.cookies)
	}
}

func TestOIDCSessionExpires(t *testing.T) {
	f, b := testAuth(t)
	b.signIn(f, "/")
	if w := b.get("/api/me"); w.Code != 200 {
		t.Fatalf("fresh session: %d", w.Code)
	}
	o := b.h.(*testHandler).oidc
	o.now = func() time.Time { return time.Now().Add(sessionTTL + time.Minute) }
	if w := b.get("/api/me"); w.Code != http.StatusUnauthorized {
		t.Fatalf("expired session: %d", w.Code)
	}
}

func TestOIDCRejects(t *testing.T) {
	t.Run("state mismatch", func(t *testing.T) {
		f, b := testAuth(t)
		cb := f.authorize(t, b.get("/auth/login").Header().Get("Location"))
		cb = strings.Replace(cb, "&state=", "&state=x", 1)
		u, _ := url.Parse(cb)
		if w := b.get(u.RequestURI()); w.Code != http.StatusBadRequest || b.cookies[sessionCookie] != nil {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
	})
	t.Run("nonce mismatch", func(t *testing.T) {
		f, b := testAuth(t)
		f.nonce = "someone-elses"
		if w := b.signIn(f, "/"); w.Code != http.StatusForbidden || b.cookies[sessionCookie] != nil {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
	})
	t.Run("callback without a login", func(t *testing.T) {
		_, b := testAuth(t)
		if w := b.get("/auth/callback?code=x&state=y"); w.Code != http.StatusFound || w.Header().Get("Location") != "/auth/login" {
			t.Fatalf("%d %s", w.Code, w.Header().Get("Location"))
		}
	})
	t.Run("provider error", func(t *testing.T) {
		f, b := testAuth(t)
		cb := f.authorize(t, b.get("/auth/login").Header().Get("Location"))
		u, _ := url.Parse(strings.Replace(cb, "?code=", "?error=access_denied&code=", 1))
		if w := b.get(u.RequestURI()); w.Code != http.StatusForbidden || b.cookies[sessionCookie] != nil {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
	})
	t.Run("another client's cookie key", func(t *testing.T) {
		f, b := testAuth(t)
		b.signIn(f, "/")
		o, _ := newOIDCAuth(f.URL, "console", "other-secret", "https://console.example.com", "")
		mux := http.NewServeMux()
		mux.HandleFunc("GET /api/me", func(w http.ResponseWriter, r *http.Request) {})
		b.h = (&auth{mode: "oidc", oidc: o}).wrap(mux)
		if w := b.get("/api/me"); w.Code != http.StatusUnauthorized {
			t.Fatalf("%d", w.Code)
		}
	})
}

func TestWriteGroups(t *testing.T) {
	f, b := testAuth(t, "console-writers")
	b.signIn(f, "/")
	if w := b.get("/api/me"); !strings.Contains(w.Body.String(), `"write":false`) {
		t.Fatalf("not a writer: %s", w.Body)
	}
	f, b = testAuth(t, "console-writers")
	f.claims["groups"] = []string{"homelab-admins", "console-writers"}
	b.signIn(f, "/")
	if w := b.get("/api/me"); !strings.Contains(w.Body.String(), `"write":true`) {
		t.Fatalf("a writer: %s", w.Body)
	}
}

func TestSafeNext(t *testing.T) {
	for in, want := range map[string]string{
		"/apps?x=1#/forge":     "/apps?x=1#/forge",
		"":                     "/",
		"//evil.example":       "/",
		"/\\evil.example":      "/",
		"https://evil.example": "/",
		"apps":                 "/",
		"/a\r\nSet-Cookie: x":  "/",
	} {
		if got := safeNext(in); got != want {
			t.Errorf("safeNext(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestProxyAndNone(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/me", func(w http.ResponseWriter, r *http.Request) {
		id := who(r)
		w.Write([]byte(id.Name + "|" + strings.Join(id.Groups, ",")))
	})
	r := httptest.NewRequest("GET", "/api/me", nil)
	r.Header.Set("X-Auth-Request-Preferred-Username", "bob")
	r.Header.Set("X-Auth-Request-Groups", "a, b")
	for mode, want := range map[string]string{"proxy": "bob|a,b", "none": "|"} {
		w := httptest.NewRecorder()
		(&auth{mode: mode}).wrap(mux).ServeHTTP(w, r)
		if w.Body.String() != want {
			t.Errorf("%s: %q, want %q", mode, w.Body, want)
		}
	}
}

// Read-only for someone outside the write groups: in the snapshot, and the
// API refuses them even if the page didn't.
func TestRepoForWriters(t *testing.T) {
	s := &server{repo: Repo{Writable: true}, auth: &auth{mode: "proxy", writers: []string{"console-writers"}}}
	if r := s.repoFor(identity{Name: "bob", Groups: []string{"homelab-admins"}}); r.Writable || !strings.Contains(r.ReadOnly, "console-writers") {
		t.Fatalf("not a writer: %+v", r)
	}
	if r := s.repoFor(identity{Name: "alice", Groups: []string{"console-writers"}}); !r.Writable || r.ReadOnly != "" {
		t.Fatalf("a writer: %+v", r)
	}
	s.git = newDemo()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/proposals", s.handlePropose)
	r := httptest.NewRequest("POST", "/api/proposals", strings.NewReader(`{"title":"x","changes":[]}`))
	r.Header.Set("X-Auth-Request-User", "bob")
	r.Header.Set("X-Auth-Request-Groups", "homelab-admins")
	w := httptest.NewRecorder()
	s.auth.wrap(mux).ServeHTTP(w, r)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "console-writers") {
		t.Fatalf("propose as a non-writer: %d %s", w.Code, w.Body)
	}
}
