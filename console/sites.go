package main

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// Each site (Ingress host) is fetched now and then, the way a person would
// open it: is it up, and how quickly does it answer? Anything below 500 is
// up, redirects (a sign-in) and 401s included: the site answered. A TLS
// certificate that doesn't verify is down, with why.
//
// An Ingress can say where to look (balsa.dev/check-path: /healthz) or not
// to look at all (balsa.dev/check: "false"). BALSA_SITE_CHECKS=off turns
// the checks off.

const (
	annCheck     = "balsa.dev/check"
	annCheckPath = "balsa.dev/check-path"
)

// SiteCheck is the last look at one site.
type SiteCheck struct {
	Host    string    `json:"host"`
	URL     string    `json:"url"`
	Up      bool      `json:"up"`
	Code    int       `json:"code,omitempty"`
	Ms      int64     `json:"ms"`
	Error   string    `json:"error,omitempty"`
	Checked time.Time `json:"checked"`
}

// siteTarget: what to fetch for one host.
type siteTarget struct {
	host, url string
}

// siteChecker fetches its targets in the background; the snapshot reads
// the latest results.
type siteChecker struct {
	every   time.Duration
	timeout time.Duration
	client  *http.Client
	fetch   func(ctx context.Context, url string) (int, error) // tests

	mu      sync.Mutex
	targets []siteTarget
	results map[string]SiteCheck
	kick    chan struct{}
}

func newSiteChecker(every time.Duration) *siteChecker {
	c := &siteChecker{
		every: every, timeout: 8 * time.Second,
		results: map[string]SiteCheck{}, kick: make(chan struct{}, 1),
	}
	c.client = &http.Client{
		Transport: &http.Transport{
			Proxy:               http.ProxyFromEnvironment,
			DialContext:         (&net.Dialer{Timeout: 4 * time.Second}).DialContext,
			TLSHandshakeTimeout: 4 * time.Second,
			TLSClientConfig:     &tls.Config{MinVersion: tls.VersionTLS12},
			DisableKeepAlives:   true,
		},
		// A redirect is an answer: the site is up.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	c.fetch = c.get
	return c
}

func (c *siteChecker) get(ctx context.Context, u string) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "balsa-console site check")
	resp, err := c.client.Do(req)
	if err != nil {
		return 0, err
	}
	resp.Body.Close()
	return resp.StatusCode, nil
}

// want sets the sites to check from the cluster's Ingresses. New ones are
// checked straight away.
func (c *siteChecker) want(ings []siteTarget) {
	sort.Slice(ings, func(i, j int) bool { return ings[i].host < ings[j].host })
	c.mu.Lock()
	fresh := false
	keep := map[string]bool{}
	for _, t := range ings {
		keep[t.host] = true
		if r, ok := c.results[t.host]; !ok || r.URL != t.url {
			fresh = true
		}
	}
	for h := range c.results {
		if !keep[h] {
			delete(c.results, h)
		}
	}
	c.targets = ings
	c.mu.Unlock()
	if fresh {
		select {
		case c.kick <- struct{}{}:
		default:
		}
	}
}

// read: the latest results, by host.
func (c *siteChecker) read() []SiteCheck {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]SiteCheck, 0, len(c.results))
	for _, r := range c.results {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Host < out[j].Host })
	return out
}

func (c *siteChecker) run(ctx context.Context) {
	t := time.NewTicker(c.every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-c.kick:
		}
		c.checkAll(ctx)
	}
}

func (c *siteChecker) checkAll(ctx context.Context) {
	c.mu.Lock()
	targets := append([]siteTarget(nil), c.targets...)
	c.mu.Unlock()
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	for _, t := range targets {
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			r := c.check(ctx, t)
			c.mu.Lock()
			if _, still := c.results[t.host]; still || c.wanted(t.host) {
				c.results[t.host] = r
			}
			c.mu.Unlock()
		}()
	}
	wg.Wait()
}

func (c *siteChecker) wanted(host string) bool {
	for _, t := range c.targets {
		if t.host == host {
			return true
		}
	}
	return false
}

func (c *siteChecker) check(ctx context.Context, t siteTarget) SiteCheck {
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	start := time.Now()
	code, err := c.fetch(ctx, t.url)
	r := SiteCheck{Host: t.host, URL: t.url, Code: code, Ms: time.Since(start).Milliseconds(), Checked: time.Now().UTC()}
	switch {
	case err != nil:
		r.Error = siteError(err)
	case code >= 500:
		r.Error = http.StatusText(code)
	default:
		r.Up = true
	}
	return r
}

// siteError says why a site didn't answer, briefly.
func siteError(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	var cert *tls.CertificateVerificationError
	var dns *net.DNSError
	switch {
	case errors.As(err, &cert):
		return "certificate: " + cert.Err.Error()
	case errors.As(err, &dns):
		return "no such host"
	case errors.Is(err, context.DeadlineExceeded):
		return "timed out"
	}
	msg := err.Error()
	if i := strings.LastIndex(msg, ": "); i >= 0 && len(msg)-i < 60 {
		msg = msg[i+2:]
	}
	return msg
}

// siteTargets: the hosts to check, from Ingresses (with their
// annotations), https when the Ingress has TLS.
func siteTargets(ings []Ingress) []siteTarget {
	seen := map[string]bool{}
	var out []siteTarget
	for _, in := range ings {
		if in.check == "false" {
			continue
		}
		path := in.checkPath
		if path == "" || !strings.HasPrefix(path, "/") {
			path = "/"
		}
		scheme := "http"
		if in.TLS {
			scheme = "https"
		}
		for _, h := range in.Hosts {
			if seen[h] || strings.HasPrefix(h, "*") {
				continue
			}
			seen[h] = true
			out = append(out, siteTarget{host: h, url: scheme + "://" + h + path})
		}
	}
	return out
}
