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
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

// tokenSource gives the token for GitHub API calls: a fixed token, or a
// GitHub App installation token that it mints and renews.
type tokenSource interface {
	Token(ctx context.Context) (string, error)
}

type staticToken string

func (t staticToken) Token(context.Context) (string, error) { return string(t), nil }

// appToken authenticates as a GitHub App installation. Its tokens last an
// hour; each is asked for with only the permissions the console uses, on
// the config repo alone, whatever else the installation may reach.
type appToken struct {
	gh           *GitHub // for the API URL, owner, repo and HTTP client
	appID        string  // the App ID or its Client ID: either is a valid JWT issuer
	installation string  // found from the repo when empty
	key          *rsa.PrivateKey
	now          func() time.Time

	mu      sync.Mutex
	token   string
	expires time.Time
}

func parseRSAKey(pemData string) (*rsa.PrivateKey, error) {
	// A key pasted into an environment variable may have lost its newlines
	// to literal "\n".
	pemData = strings.ReplaceAll(strings.TrimSpace(pemData), `\n`, "\n")
	b, _ := pem.Decode([]byte(pemData))
	if b == nil {
		return nil, errors.New("not a PEM private key")
	}
	if k, err := x509.ParsePKCS1PrivateKey(b.Bytes); err == nil {
		return k, nil // GitHub's download: "RSA PRIVATE KEY"
	}
	k, err := x509.ParsePKCS8PrivateKey(b.Bytes)
	if err != nil {
		return nil, fmt.Errorf("private key: %w", err)
	}
	rk, ok := k.(*rsa.PrivateKey)
	if !ok {
		return nil, errors.New("private key: not RSA")
	}
	return rk, nil
}

func newAppToken(appID, installation, privateKey string) (*appToken, error) {
	key, err := parseRSAKey(privateKey)
	if err != nil {
		return nil, err
	}
	return &appToken{appID: appID, installation: installation, key: key, now: time.Now}, nil
}

// jwt is the App's own credential (RS256, at most 10 minutes), used only to
// ask for installation tokens.
func (a *appToken) jwt() (string, error) {
	now := a.now()
	enc := base64.RawURLEncoding
	header := enc.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	claims, _ := json.Marshal(map[string]any{
		"iat": now.Add(-time.Minute).Unix(), // GitHub allows for clock drift
		"exp": now.Add(9 * time.Minute).Unix(),
		"iss": a.appID,
	})
	signing := header + "." + enc.EncodeToString(claims)
	sum := sha256.Sum256([]byte(signing))
	sig, err := rsa.SignPKCS1v15(rand.Reader, a.key, crypto.SHA256, sum[:])
	if err != nil {
		return "", err
	}
	return signing + "." + enc.EncodeToString(sig), nil
}

func (a *appToken) Token(ctx context.Context) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.token != "" && a.now().Before(a.expires.Add(-5*time.Minute)) {
		return a.token, nil
	}
	jwt, err := a.jwt()
	if err != nil {
		return "", err
	}
	g := a.gh
	if a.installation == "" {
		var inst struct {
			ID int64 `json:"id"`
		}
		if err := g.doAs(ctx, jwt, "GET", g.repoPath("/installation"), nil, &inst); err != nil {
			return "", fmt.Errorf("github app: no installation on %s/%s: %w", g.owner, g.repo, err)
		}
		a.installation = fmt.Sprint(inst.ID)
	}
	var out struct {
		Token     string    `json:"token"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	body := map[string]any{
		"repositories": []string{g.repo},
		"permissions":  map[string]string{"contents": "write", "pull_requests": "write", "metadata": "read"},
	}
	if err := g.doAs(ctx, jwt, "POST", "/app/installations/"+a.installation+"/access_tokens", body, &out); err != nil {
		return "", fmt.Errorf("github app: installation token: %w", err)
	}
	a.token, a.expires = out.Token, out.ExpiresAt
	return a.token, nil
}
