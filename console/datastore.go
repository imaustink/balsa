package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Datastore is the database k3s keeps the cluster's state in (through
// kine), when it's a Patroni cluster outside the cluster (k3s-patroni):
// its hosts, and which one is the primary.
type Datastore struct {
	// Patroni's scope (the cluster's name), when a member says.
	Name    string            `json:"name,omitempty"`
	Members []DatastoreMember `json:"members"`
	// No member answered: every role and state is unknown.
	Error string `json:"error,omitempty"`
}

// DatastoreMember is one database host.
type DatastoreMember struct {
	Name    string `json:"name"`
	Address string `json:"address"`
	// Patroni's: leader (the primary), replica, sync_standby, ...
	// Empty: unknown (Patroni doesn't list it, or no member answered).
	Role string `json:"role,omitempty"`
	// running, streaming, stopped, starting, ... Empty: as for Role.
	State string `json:"state,omitempty"`
	// Bytes of WAL it's behind the primary (replicas). Nil: unknown.
	Lag      *int64 `json:"lag,omitempty"`
	Timeline int    `json:"timeline,omitempty"`
}

// datastoreSource: where the hosts are listed. The postgres-gateway's
// ConfigMap (k3s-patroni): HAProxy's server lines.
type datastoreSource struct {
	Namespace, ConfigMap string
	http                 *http.Client
}

func parseDatastoreSource(s string) (*datastoreSource, error) {
	if s == "" {
		return nil, nil
	}
	ns, name, ok := strings.Cut(s, "/")
	if !ok || ns == "" || name == "" || strings.Contains(name, "/") {
		return nil, fmt.Errorf("%q: want namespace/configmap", s)
	}
	return &datastoreSource{Namespace: ns, ConfigMap: name}, nil
}

// "server db-a 192.0.2.11:5432 check port 8008"
var haproxyServer = regexp.MustCompile(`(?m)^\s*server\s+(\S+)\s+(\S+):\d+\b[^\n]*?\bport\s+(\d+)`)

type dbHost struct {
	name, address string
	apiPort       int
}

// gatewayHosts reads the hosts from HAProxy's config, each once.
func gatewayHosts(cfg string) []dbHost {
	var out []dbHost
	seen := map[string]bool{}
	for _, m := range haproxyServer.FindAllStringSubmatch(cfg, -1) {
		if seen[m[1]] {
			continue
		}
		seen[m[1]] = true
		port, _ := strconv.Atoi(m[3])
		out = append(out, dbHost{name: m[1], address: strings.Trim(m[2], "[]"), apiPort: port})
	}
	return out
}

func (k *Kube) datastore(ctx context.Context) (*Datastore, error) {
	src := k.datastoreSrc
	if src == nil {
		return nil, nil
	}
	cm, err := k.cs.CoreV1().ConfigMaps(src.Namespace).Get(ctx, src.ConfigMap, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	hosts := gatewayHosts(cm.Data["haproxy.cfg"])
	if len(hosts) == 0 {
		return nil, fmt.Errorf("%s/%s: no servers in haproxy.cfg", src.Namespace, src.ConfigMap)
	}
	return src.read(ctx, hosts), nil
}

// patroniCluster is Patroni's GET /cluster.
type patroniCluster struct {
	Scope   string `json:"scope"`
	Members []struct {
		Name     string          `json:"name"`
		Role     string          `json:"role"`
		State    string          `json:"state"`
		Host     string          `json:"host"`
		Timeline int             `json:"timeline"`
		Lag      json.RawMessage `json:"lag"` // a number, or "unknown"
	} `json:"members"`
}

// read asks every host's Patroni for the cluster at once, and goes by the
// first answer: each member says the same, from the DCS.
func (s *datastoreSource) read(ctx context.Context, hosts []dbHost) *Datastore {
	if s.http == nil {
		s.http = &http.Client{Timeout: 3 * time.Second}
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	type answer struct {
		c   *patroniCluster
		err error
	}
	ch := make(chan answer, len(hosts))
	for _, h := range hosts {
		go func() {
			c, err := s.cluster(ctx, h)
			ch <- answer{c, err}
		}()
	}
	var (
		got  *patroniCluster
		errs []string
	)
	for range hosts {
		a := <-ch
		if a.err != nil {
			errs = append(errs, a.err.Error())
			continue
		}
		got = a.c
		cancel() // the others needn't finish
		break
	}

	d := &Datastore{}
	for _, h := range hosts {
		d.Members = append(d.Members, DatastoreMember{Name: h.name, Address: h.address})
	}
	if got == nil {
		sort.Strings(errs)
		d.Error = "no Patroni answered: " + strings.Join(errs, "; ")
		return d
	}
	d.Name = got.Scope
	for _, m := range got.Members {
		// Patroni's name for a host needn't be HAProxy's: match by address
		// first.
		i := -1
		for j := range d.Members {
			if (m.Host != "" && d.Members[j].Address == m.Host) || d.Members[j].Name == m.Name {
				i = j
				break
			}
		}
		if i < 0 { // a member the gateway doesn't send to
			d.Members = append(d.Members, DatastoreMember{Name: m.Name, Address: m.Host})
			i = len(d.Members) - 1
		}
		x := &d.Members[i]
		x.Role, x.State, x.Timeline = m.Role, m.State, m.Timeline
		var lag int64
		if json.Unmarshal(m.Lag, &lag) == nil && m.Role != "leader" && m.Role != "standby_leader" {
			x.Lag = &lag
		}
	}
	return d
}

func (s *datastoreSource) cluster(ctx context.Context, h dbHost) (*patroniCluster, error) {
	u := "http://" + net.JoinHostPort(h.address, strconv.Itoa(h.apiPort)) + "/cluster"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%s: %v", h.name, shortNetErr(err))
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: %s", h.name, resp.Status)
	}
	var c patroniCluster
	if err := json.NewDecoder(resp.Body).Decode(&c); err != nil {
		return nil, fmt.Errorf("%s: %v", h.name, err)
	}
	if len(c.Members) == 0 {
		return nil, fmt.Errorf("%s: no members", h.name)
	}
	return &c, nil
}

// shortNetErr drops the method and URL Go puts in front of a request's error.
func shortNetErr(err error) string {
	s := err.Error()
	if i := strings.LastIndex(s, ": "); i >= 0 {
		return s[i+2:]
	}
	return s
}
