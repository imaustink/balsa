package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestSiteTargets(t *testing.T) {
	got := siteTargets([]Ingress{
		{Hosts: []string{"a.example.com", "*.example.com"}, TLS: true},
		{Hosts: []string{"b.example.com"}, checkPath: "/healthz"},
		{Hosts: []string{"c.example.com"}, check: "false"},
		{Hosts: []string{"a.example.com"}},
		{Hosts: []string{"d.example.com"}, checkPath: "nope"},
	})
	var s []string
	for _, t := range got {
		s = append(s, t.host+"="+t.url)
	}
	want := "a.example.com=https://a.example.com/ b.example.com=http://b.example.com/healthz d.example.com=http://d.example.com/"
	if strings.Join(s, " ") != want {
		t.Errorf("got %s", strings.Join(s, " "))
	}
}

func TestSiteChecker(t *testing.T) {
	c := newSiteChecker(time.Hour)
	c.fetch = func(ctx context.Context, u string) (int, error) {
		switch {
		case strings.Contains(u, "up"):
			return 302, nil
		case strings.Contains(u, "broken"):
			return 503, nil
		}
		return 0, &url.Error{Op: "Get", URL: u, Err: &net.DNSError{Err: "no such host", Name: u}}
	}
	c.want([]siteTarget{{"up", "https://up/"}, {"broken", "https://broken/"}, {"gone", "https://gone/"}})
	select {
	case <-c.kick:
	default:
		t.Fatal("new sites: no kick")
	}
	c.checkAll(context.Background())
	r := c.read()
	if len(r) != 3 || r[0].Host != "broken" || r[0].Up || r[0].Error != "Service Unavailable" ||
		r[1].Host != "gone" || r[1].Error != "no such host" || !r[2].Up || r[2].Code != 302 {
		t.Fatalf("results: %+v", r)
	}
	// Same sites: no kick. One gone: its result goes.
	c.want([]siteTarget{{"up", "https://up/"}, {"broken", "https://broken/"}})
	c.want([]siteTarget{{"up", "https://up/"}})
	select {
	case <-c.kick:
		t.Error("kicked for nothing new")
	default:
	}
	if r := c.read(); len(r) != 1 || r[0].Host != "up" {
		t.Errorf("after: %+v", r)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { c.run(ctx); close(done) }()
	c.kick <- struct{}{}
	cancel()
	<-done
}

func TestSiteCheckerHTTP(t *testing.T) {
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") != "balsa-console site check" {
			t.Errorf("user agent: %q", r.Header.Get("User-Agent"))
		}
		http.Redirect(w, r, "https://elsewhere.invalid/", http.StatusFound)
	}))
	defer redirect.Close()
	selfSigned := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer selfSigned.Close()
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { time.Sleep(300 * time.Millisecond) }))
	defer slow.Close()

	c := newSiteChecker(time.Hour)
	c.timeout = 100 * time.Millisecond
	if r := c.check(context.Background(), siteTarget{"r", redirect.URL}); !r.Up || r.Code != 302 {
		t.Errorf("a redirect: %+v", r)
	}
	if r := c.check(context.Background(), siteTarget{"s", selfSigned.URL}); r.Up || !strings.HasPrefix(r.Error, "certificate: ") {
		t.Errorf("self-signed: %+v", r)
	}
	if r := c.check(context.Background(), siteTarget{"t", slow.URL}); r.Up || r.Error != "timed out" {
		t.Errorf("slow: %+v", r)
	}
	if r := c.check(context.Background(), siteTarget{"bad", "http://bad host/"}); r.Up || r.Error == "" {
		t.Errorf("bad URL: %+v", r)
	}
}

func TestSiteError(t *testing.T) {
	cert := &tls.CertificateVerificationError{Err: x509.UnknownAuthorityError{}}
	if got := siteError(&url.Error{Err: cert}); !strings.HasPrefix(got, "certificate: ") {
		t.Errorf("cert: %s", got)
	}
	if got := siteError(errors.New("dial tcp 192.0.2.1:443: connect: connection refused")); got != "connection refused" {
		t.Errorf("refused: %s", got)
	}
}

func TestDemoSites(t *testing.T) {
	d := newDemo()
	s, _ := d.Snapshot(context.Background())
	var down, slow int
	for _, r := range s.Sites {
		if !r.Up {
			down++
		}
		if r.Ms > 1000 {
			slow++
		}
	}
	if len(s.Sites) < 5 || down != 1 || slow != 1 {
		t.Errorf("demo sites: %d, %d down, %d slow", len(s.Sites), down, slow)
	}
}
