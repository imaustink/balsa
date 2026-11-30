package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// Who's signed in, as the request handlers see it.
type identity struct {
	Name   string   `json:"n"`
	Groups []string `json:"g,omitempty"`
}

type identityKey struct{}

func who(r *http.Request) identity {
	id, _ := r.Context().Value(identityKey{}).(identity)
	return id
}

// auth is how the console knows who's asking:
//
//	oidc   it signs people in itself, with an OpenID Connect provider (Pocket
//	       ID), and keeps them signed in with an encrypted cookie
//	proxy  a proxy in front of it (oauth2-proxy) signed them in and says who
//	       they are in X-Auth-Request-* headers. Only safe when nothing can
//	       reach the console except through that proxy.
//	none   it doesn't: everyone is anonymous
type auth struct {
	mode    string
	writers []string // groups that may stage changes; empty: everyone
	oidc    *oidcAuth
}

// authFromEnv reads BALSA_AUTH (default: oidc when OIDC_ISSUER is set,
// else none) and BALSA_WRITE_GROUPS.
func authFromEnv() (*auth, error) {
	a := &auth{mode: os.Getenv("BALSA_AUTH"), writers: splitList(os.Getenv("BALSA_WRITE_GROUPS"))}
	if a.mode == "" {
		a.mode = "none"
		if os.Getenv("OIDC_ISSUER") != "" {
			a.mode = "oidc"
		}
	}
	switch a.mode {
	case "none", "proxy":
	case "oidc":
		o, err := newOIDCAuth(os.Getenv("OIDC_ISSUER"), os.Getenv("OIDC_CLIENT_ID"), os.Getenv("OIDC_CLIENT_SECRET"),
			os.Getenv("BALSA_URL"), os.Getenv("BALSA_SESSION_KEY"))
		if err != nil {
			return nil, err
		}
		a.oidc = o
	default:
		return nil, fmt.Errorf("BALSA_AUTH must be oidc, proxy or none, not %q", a.mode)
	}
	return a, nil
}

func splitList(s string) []string {
	var out []string
	for _, v := range strings.Split(s, ",") {
		if v = strings.TrimSpace(v); v != "" {
			out = append(out, v)
		}
	}
	return out
}

// canWrite: whether this person may stage changes.
func (a *auth) canWrite(id identity) bool {
	if len(a.writers) == 0 {
		return true
	}
	for _, g := range id.Groups {
		if slices.Contains(a.writers, g) {
			return true
		}
	}
	return false
}

// signOut is where the user chip links to, if anywhere.
func (a *auth) signOut() string {
	if a.mode == "oidc" {
		return "/auth/logout"
	}
	return ""
}

// wrap puts the identity on each request, and with oidc turns away anyone
// not signed in: a page goes to the sign-in, an API call gets a 401 (the
// page then signs in again).
func (a *auth) wrap(mux *http.ServeMux) http.Handler {
	if a.mode == "oidc" {
		mux.HandleFunc("GET /auth/login", a.oidc.login)
		mux.HandleFunc("GET /auth/callback", a.oidc.callback)
		mux.HandleFunc("GET /auth/logout", a.oidc.logout)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var id identity
		switch a.mode {
		case "proxy":
			id = identity{
				Name:   firstNonEmpty(r.Header.Get("X-Auth-Request-Preferred-Username"), r.Header.Get("X-Auth-Request-User"), r.Header.Get("X-Auth-Request-Email")),
				Groups: splitList(r.Header.Get("X-Auth-Request-Groups")),
			}
		case "oidc":
			if r.URL.Path == "/healthz" || strings.HasPrefix(r.URL.Path, "/auth/") {
				break
			}
			s, ok := a.oidc.session(r)
			if !ok {
				if strings.HasPrefix(r.URL.Path, "/api/") || r.Method != http.MethodGet {
					writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "signed out", "login": "/auth/login"})
					return
				}
				http.Redirect(w, r, "/auth/login?next="+url.QueryEscape(r.URL.RequestURI()), http.StatusFound)
				return
			}
			id = s.identity
		}
		mux.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), identityKey{}, id)))
	})
}

const (
	sessionCookie = "balsa_session"
	loginCookie   = "balsa_login"
	sessionTTL    = 8 * time.Hour
	loginTTL      = 10 * time.Minute
)

// oidcAuth: the authorization code flow, with PKCE, against the provider at
// issuer. A session is the signed-in identity in an AES-GCM encrypted
// cookie, good for sessionTTL; there's no server-side state, so group
// changes in the provider apply at the next sign-in.
type oidcAuth struct {
	issuer, clientID, clientSecret string
	base                           *url.URL // the console's own URL
	aead                           cipher.AEAD

	mu       sync.Mutex
	provider *oidc.Provider // discovered on first use, so the console starts without the provider
	now      func() time.Time
}

func newOIDCAuth(issuer, clientID, clientSecret, base, key string) (*oidcAuth, error) {
	if issuer == "" || clientID == "" || clientSecret == "" {
		return nil, errors.New("oidc sign-in needs OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET")
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, fmt.Errorf("oidc sign-in needs BALSA_URL, the console's own URL (https://console.example.com), not %q", base)
	}
	u.Path = strings.TrimRight(u.Path, "/")
	// The cookie key: BALSA_SESSION_KEY, or derived from the client secret,
	// so there's no other secret to keep. A new client secret signs everyone
	// out.
	secret := key
	if secret == "" {
		secret = clientSecret
	}
	k, err := hkdf.Key(sha256.New, []byte(secret), nil, "balsa-console session v1", 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &oidcAuth{issuer: issuer, clientID: clientID, clientSecret: clientSecret, base: u, aead: aead, now: time.Now}, nil
}

func (o *oidcAuth) discover(ctx context.Context) (*oidc.Provider, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.provider != nil {
		return o.provider, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	p, err := oidc.NewProvider(ctx, o.issuer)
	if err != nil {
		return nil, err
	}
	o.provider = p
	return p, nil
}

func (o *oidcAuth) config(p *oidc.Provider) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     o.clientID,
		ClientSecret: o.clientSecret,
		Endpoint:     p.Endpoint(),
		RedirectURL:  o.base.String() + "/auth/callback",
		Scopes:       []string{oidc.ScopeOpenID, "profile", "email", "groups"},
	}
}

// What the login cookie remembers between the redirect and the callback.
type pending struct {
	State    string `json:"s"`
	Nonce    string `json:"n"`
	Verifier string `json:"v"`
	Next     string `json:"x"`
	Expires  int64  `json:"e"`
}

type session struct {
	identity
	Expires int64 `json:"e"`
}

func (o *oidcAuth) login(w http.ResponseWriter, r *http.Request) {
	p, err := o.discover(r.Context())
	if err != nil {
		slog.Warn("oidc discovery", "err", err)
		http.Error(w, "the sign-in provider isn't reachable; try again in a moment", http.StatusBadGateway)
		return
	}
	lp := pending{
		State:    rand.Text(),
		Nonce:    rand.Text(),
		Verifier: oauth2.GenerateVerifier(),
		Next:     safeNext(r.URL.Query().Get("next")),
		Expires:  o.now().Add(loginTTL).Unix(),
	}
	if err := o.setCookie(w, loginCookie, "/auth/", lp, loginTTL); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	http.Redirect(w, r, o.config(p).AuthCodeURL(lp.State, oidc.Nonce(lp.Nonce), oauth2.S256ChallengeOption(lp.Verifier)), http.StatusFound)
}

func (o *oidcAuth) callback(w http.ResponseWriter, r *http.Request) {
	var lp pending
	if !o.readCookie(r, loginCookie, &lp) || lp.Expires < o.now().Unix() {
		// An old tab, or a callback that isn't ours: start over.
		http.Redirect(w, r, "/auth/login", http.StatusFound)
		return
	}
	o.clearCookie(w, loginCookie, "/auth/")
	q := r.URL.Query()
	if e := q.Get("error"); e != "" {
		http.Error(w, "sign-in failed: "+firstNonEmpty(q.Get("error_description"), e), http.StatusForbidden)
		return
	}
	if q.Get("state") == "" || q.Get("state") != lp.State {
		http.Error(w, "sign-in failed: state mismatch", http.StatusBadRequest)
		return
	}
	p, err := o.discover(r.Context())
	if err != nil {
		http.Error(w, "the sign-in provider isn't reachable; try again in a moment", http.StatusBadGateway)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tok, err := o.config(p).Exchange(ctx, q.Get("code"), oauth2.VerifierOption(lp.Verifier))
	if err != nil {
		slog.Warn("oidc exchange", "err", err)
		http.Error(w, "sign-in failed: the provider didn't accept the code", http.StatusBadGateway)
		return
	}
	raw, _ := tok.Extra("id_token").(string)
	idt, err := p.Verifier(&oidc.Config{ClientID: o.clientID, Now: o.now}).Verify(ctx, raw)
	if err != nil {
		slog.Warn("oidc id token", "err", err)
		http.Error(w, "sign-in failed: bad ID token", http.StatusForbidden)
		return
	}
	if idt.Nonce != lp.Nonce {
		http.Error(w, "sign-in failed: nonce mismatch", http.StatusForbidden)
		return
	}
	var c struct {
		Username string   `json:"preferred_username"`
		Email    string   `json:"email"`
		Name     string   `json:"name"`
		Groups   []string `json:"groups"`
	}
	if err := idt.Claims(&c); err != nil {
		http.Error(w, "sign-in failed: "+err.Error(), http.StatusForbidden)
		return
	}
	s := session{identity: identity{Name: firstNonEmpty(c.Username, c.Email, c.Name, idt.Subject), Groups: c.Groups}, Expires: o.now().Add(sessionTTL).Unix()}
	if err := o.setCookie(w, sessionCookie, "/", s, sessionTTL); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	slog.Info("signed in", "user", s.Name, "groups", s.Groups)
	http.Redirect(w, r, lp.Next, http.StatusFound)
}

// logout forgets the session, then signs out of the provider too if it has
// an end-session endpoint (otherwise the next visit would sign straight back
// in).
func (o *oidcAuth) logout(w http.ResponseWriter, r *http.Request) {
	o.clearCookie(w, sessionCookie, "/")
	to := "/"
	if p, err := o.discover(r.Context()); err == nil {
		var meta struct {
			EndSession string `json:"end_session_endpoint"`
		}
		if p.Claims(&meta) == nil && meta.EndSession != "" {
			to = meta.EndSession
		}
	}
	http.Redirect(w, r, to, http.StatusFound)
}

func (o *oidcAuth) session(r *http.Request) (session, bool) {
	var s session
	if !o.readCookie(r, sessionCookie, &s) || s.Expires < o.now().Unix() || s.Name == "" {
		return session{}, false
	}
	return s, true
}

// safeNext keeps a post-sign-in redirect on the console: a path, never
// another site ("//evil", "/\evil", "https://...").
func safeNext(n string) string {
	if !strings.HasPrefix(n, "/") || strings.HasPrefix(n, "//") || strings.HasPrefix(n, "/\\") || strings.ContainsAny(n, "\r\n") {
		return "/"
	}
	return n
}

func (o *oidcAuth) secure() bool { return o.base.Scheme == "https" }

// setCookie seals v (JSON) with AES-GCM; the cookie's name is the
// additional data, so one cookie can't stand in for another.
func (o *oidcAuth) setCookie(w http.ResponseWriter, name, path string, v any, ttl time.Duration) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	nonce := make([]byte, o.aead.NonceSize())
	rand.Read(nonce)
	sealed := o.aead.Seal(nonce, nonce, b, []byte(name))
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: base64.RawURLEncoding.EncodeToString(sealed), Path: path,
		MaxAge: int(ttl.Seconds()), HttpOnly: true, Secure: o.secure(), SameSite: http.SameSiteLaxMode,
	})
	return nil
}

func (o *oidcAuth) readCookie(r *http.Request, name string, v any) bool {
	c, err := r.Cookie(name)
	if err != nil {
		return false
	}
	b, err := base64.RawURLEncoding.DecodeString(c.Value)
	if err != nil || len(b) < o.aead.NonceSize() {
		return false
	}
	plain, err := o.aead.Open(nil, b[:o.aead.NonceSize()], b[o.aead.NonceSize():], []byte(name))
	if err != nil {
		return false
	}
	return json.Unmarshal(plain, v) == nil
}

func (o *oidcAuth) clearCookie(w http.ResponseWriter, name, path string) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: "", Path: path, MaxAge: -1, HttpOnly: true, Secure: o.secure(), SameSite: http.SameSiteLaxMode})
}
