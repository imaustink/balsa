package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Lookup is what one DNS server answers for a name.
type Lookup struct {
	Addrs []string `json:"addrs,omitempty"`
	CNAME string   `json:"cname,omitempty"` // the name it's an alias of
	// NX: no such name (or no address for it).
	NX  bool   `json:"nx,omitempty"`
	Err string `json:"error,omitempty"` // couldn't ask: timeout, refused
}

// Answer is a name as the LAN sees it (Blocky) and as the internet does (a
// public resolver): for split horizon, the two differ on purpose.
type Answer struct {
	Name   string  `json:"name"`
	LAN    Lookup  `json:"lan"`
	Public *Lookup `json:"public,omitempty"`
}

type DNSAnswers struct {
	Server  string   `json:"server"`           // Blocky, as the console reaches it
	Public  string   `json:"public,omitempty"` // the public resolver
	Answers []Answer `json:"answers"`
}

// Resolver looks names up on the LAN's DNS and a public one.
type Resolver interface {
	Resolve(ctx context.Context, names []string) DNSAnswers
}

type netResolver struct {
	lan, public string // host:port; public "": don't ask
	mu          sync.Mutex
	cache       map[string]cachedLookup
}

type cachedLookup struct {
	l  Lookup
	at time.Time
}

func newNetResolver(lan, public string) *netResolver {
	return &netResolver{lan: withPort(lan), public: withPort(public), cache: map[string]cachedLookup{}}
}

func withPort(addr string) string {
	if addr == "" {
		return ""
	}
	if _, _, err := net.SplitHostPort(addr); err != nil {
		return net.JoinHostPort(addr, "53")
	}
	return addr
}

func (r *netResolver) Resolve(ctx context.Context, names []string) DNSAnswers {
	out := DNSAnswers{Server: r.lan, Public: r.public, Answers: make([]Answer, len(names))}
	var wg sync.WaitGroup
	for i, n := range names {
		out.Answers[i].Name = n
		wg.Add(1)
		go func() {
			defer wg.Done()
			out.Answers[i].LAN = r.lookup(ctx, r.lan, n)
		}()
		if r.public != "" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				l := r.lookup(ctx, r.public, n)
				out.Answers[i].Public = &l
			}()
		}
	}
	wg.Wait()
	return out
}

// lookup asks one server, keeping answers for a little while: the page polls,
// and a record changes only when a pull request merges.
func (r *netResolver) lookup(ctx context.Context, server, name string) Lookup {
	key := server + " " + name
	r.mu.Lock()
	if c, ok := r.cache[key]; ok && time.Since(c.at) < 15*time.Second {
		r.mu.Unlock()
		return c.l
	}
	r.mu.Unlock()
	l := ask(ctx, server, name)
	if l.Err == "" {
		r.mu.Lock()
		if len(r.cache) > 4096 {
			r.cache = map[string]cachedLookup{}
		}
		r.cache[key] = cachedLookup{l, time.Now()}
		r.mu.Unlock()
	}
	return l
}

func ask(ctx context.Context, server, name string) Lookup {
	res := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, network, server)
	}}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	fqdn := name + "." // no search domains
	var l Lookup
	addrs, err := res.LookupHost(ctx, fqdn)
	var de *net.DNSError
	switch {
	case err == nil:
		sort.Strings(addrs)
		l.Addrs = addrs
	case errors.As(err, &de) && de.IsNotFound:
		l.NX = true
	default:
		l.Err = strings.TrimPrefix(err.Error(), "lookup "+fqdn+": ")
		return l
	}
	if cn, err := res.LookupCNAME(ctx, fqdn); err == nil && !strings.EqualFold(strings.TrimSuffix(cn, "."), name) {
		l.CNAME = strings.TrimSuffix(cn, ".")
	}
	return l
}

var hostname = regexp.MustCompile(`^([a-z0-9_]([-a-z0-9_]{0,61}[a-z0-9])?\.)*[a-z0-9_]([-a-z0-9_]{0,61}[a-z0-9])?$`)

// handleDNS answers GET /api/dns?name=a&name=b: each name as the LAN and the
// internet see it.
func (s *server) handleDNS(w http.ResponseWriter, r *http.Request) {
	if s.dns == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no DNS server to ask (BALSA_DNS_SERVER)"})
		return
	}
	var names []string
	seen := map[string]bool{}
	for _, n := range r.URL.Query()["name"] {
		n = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(n), "."))
		if seen[n] {
			continue
		}
		if len(n) > 253 || !hostname.MatchString(n) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": n + ": not a DNS name"})
			return
		}
		seen[n] = true
		names = append(names, n)
	}
	if len(names) > 100 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "at most 100 names at once"})
		return
	}
	writeJSON(w, http.StatusOK, s.dns.Resolve(r.Context(), names))
}
