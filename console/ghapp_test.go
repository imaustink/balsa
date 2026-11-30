package main

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func testKey(t *testing.T) (*rsa.PrivateKey, string, string) {
	t.Helper()
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pkcs1 := string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)}))
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	pkcs8 := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	return k, pkcs1, pkcs8
}

// checkJWT verifies an App JWT against the key and returns its claims.
func checkJWT(t *testing.T, k *rsa.PrivateKey, tok string) map[string]any {
	t.Helper()
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Fatalf("not a JWT: %q", tok)
	}
	sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(&k.PublicKey, crypto.SHA256, sum[:], sig); err != nil {
		t.Fatalf("JWT signature: %v", err)
	}
	var claims map[string]any
	b, _ := base64.RawURLEncoding.DecodeString(parts[1])
	json.Unmarshal(b, &claims)
	return claims
}

func TestGitHubApp(t *testing.T) {
	key, pkcs1, _ := testKey(t)
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	exchanges := 0
	var tokenBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		switch {
		case r.Method == "GET" && r.URL.Path == "/repos/you/homelab/installation":
			claims := checkJWT(t, key, auth)
			if claims["iss"] != "123" || claims["exp"].(float64)-claims["iat"].(float64) > 600 {
				t.Errorf("claims: %v", claims)
			}
			json.NewEncoder(w).Encode(map[string]any{"id": 42})
		case r.Method == "POST" && r.URL.Path == "/app/installations/42/access_tokens":
			checkJWT(t, key, auth)
			exchanges++
			json.NewDecoder(r.Body).Decode(&tokenBody)
			json.NewEncoder(w).Encode(map[string]any{
				"token":      "ghs_" + string(rune('0'+exchanges)),
				"expires_at": now.Add(time.Hour).Format(time.RFC3339),
			})
		case r.URL.Path == "/repos/you/homelab":
			if auth != "ghs_"+string(rune('0'+exchanges)) {
				t.Errorf("API call with %q, want the current installation token", auth)
			}
			w.Write([]byte(`{}`))
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	// A key pasted with literal \n still parses.
	a, err := newAppToken("123", "", strings.ReplaceAll(pkcs1, "\n", `\n`))
	if err != nil {
		t.Fatal(err)
	}
	a.now = func() time.Time { return now }
	g, err := newGitHub("https://github.com/you/homelab", "main", "apps", a, srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	if !g.Writable() {
		t.Error("an App is writable")
	}
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if err := g.do(ctx, "GET", "/repos/you/homelab", nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	if exchanges != 1 {
		t.Errorf("%d token exchanges for two calls, want 1 (cached)", exchanges)
	}
	if repos, _ := json.Marshal(tokenBody["repositories"]); string(repos) != `["homelab"]` {
		t.Errorf("token not scoped to the repo: %v", tokenBody)
	}
	perms, _ := tokenBody["permissions"].(map[string]any)
	if perms["contents"] != "write" || perms["pull_requests"] != "write" || len(perms) != 3 {
		t.Errorf("permissions: %v", perms)
	}

	// Renewed within five minutes of expiry.
	now = now.Add(56 * time.Minute)
	if err := g.do(ctx, "GET", "/repos/you/homelab", nil, nil); err != nil {
		t.Fatal(err)
	}
	if exchanges != 2 {
		t.Errorf("%d token exchanges, want a renewal near expiry", exchanges)
	}
}

func TestGitHubAuthFromEnv(t *testing.T) {
	_, _, pkcs8 := testKey(t)
	for _, c := range []struct {
		name          string
		env           map[string]string
		kind, failure string
	}{
		{"none", nil, "", ""},
		{"token", map[string]string{"GITHUB_TOKEN": "t"}, "static", ""},
		{"app wins over token", map[string]string{"GITHUB_TOKEN": "t", "GITHUB_APP_ID": "1", "GITHUB_APP_PRIVATE_KEY": pkcs8}, "app", ""},
		{"app id alone", map[string]string{"GITHUB_APP_ID": "1"}, "", "both"},
		{"bad key", map[string]string{"GITHUB_APP_ID": "1", "GITHUB_APP_PRIVATE_KEY": "nope"}, "", "PEM"},
	} {
		t.Run(c.name, func(t *testing.T) {
			for _, k := range []string{"GITHUB_TOKEN", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_INSTALLATION_ID"} {
				t.Setenv(k, c.env[k])
			}
			src, err := githubAuth()
			if c.failure != "" {
				if err == nil || !strings.Contains(err.Error(), c.failure) {
					t.Fatalf("err = %v, want one about %q", err, c.failure)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			kind := ""
			switch src.(type) {
			case staticToken:
				kind = "static"
			case *appToken:
				kind = "app"
			}
			if kind != c.kind {
				t.Errorf("got %q credentials, want %q", kind, c.kind)
			}
		})
	}
}
