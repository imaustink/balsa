package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

// What components/k3s-patroni/gateway renders.
const gatewayCfg = `
    listen primary
      bind :5432
      server db-a 192.0.2.11:5432 check port 8008
      server db-b 192.0.2.12:5432 check port 8008

    listen replicas
      bind :5433
      balance roundrobin
      http-check send meth GET uri /replica
      server db-a 192.0.2.11:5432 check port 8008
      server db-b 192.0.2.12:5432 check port 8008
`

func TestGatewayHosts(t *testing.T) {
	got := gatewayHosts(gatewayCfg)
	want := []dbHost{{"db-a", "192.0.2.11", 8008}, {"db-b", "192.0.2.12", 8008}}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("host %d: got %v, want %v", i, got[i], want[i])
		}
	}
	if h := gatewayHosts("server v6 [2001:db8::1]:5432 check port 9008"); len(h) != 1 || h[0].address != "2001:db8::1" || h[0].apiPort != 9008 {
		t.Errorf("ipv6: %v", h)
	}
	if h := gatewayHosts("server x 192.0.2.1:5432 check"); len(h) != 0 {
		t.Errorf("no check port: %v", h)
	}
}

func TestParseDatastoreSource(t *testing.T) {
	if s, err := parseDatastoreSource(""); s != nil || err != nil {
		t.Errorf("empty: %v %v", s, err)
	}
	if s, err := parseDatastoreSource("postgres/postgres-gateway"); err != nil || s.Namespace != "postgres" || s.ConfigMap != "postgres-gateway" {
		t.Errorf("got %v %v", s, err)
	}
	for _, bad := range []string{"postgres", "/x", "a/", "a/b/c"} {
		if _, err := parseDatastoreSource(bad); err == nil {
			t.Errorf("%q: want an error", bad)
		}
	}
}

// patroni serves /cluster on 127.0.0.1, on a port of its own.
func patroni(t *testing.T, body string) dbHost {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cluster" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	_, port, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	p, _ := strconv.Atoi(port)
	return dbHost{address: "127.0.0.1", apiPort: p}
}

// A port nothing listens on.
func deadHost(t *testing.T) dbHost {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := l.Addr().(*net.TCPAddr).Port
	l.Close()
	return dbHost{address: "127.0.0.1", apiPort: p}
}

func TestDatastoreRead(t *testing.T) {
	up := patroni(t, `{"scope":"k3s-datastore","members":[
		{"name":"pg-a","role":"leader","state":"running","host":"127.0.0.1","timeline":5,"lag":0},
		{"name":"db-b","role":"replica","state":"streaming","host":"192.0.2.12","timeline":5,"lag":2048},
		{"name":"db-c","role":"replica","state":"stopped","host":"192.0.2.13","timeline":4,"lag":"unknown"}]}`)
	up.name = "db-a"
	down := deadHost(t)
	down.name = "db-b" // nothing answers; Patroni's db-b matches it by name

	d := (&datastoreSource{}).read(context.Background(), []dbHost{up, down})
	if d.Error != "" || d.Name != "k3s-datastore" {
		t.Fatalf("got %+v", d)
	}
	if len(d.Members) != 3 {
		t.Fatalf("members: %+v", d.Members)
	}
	a, b, c := d.Members[0], d.Members[1], d.Members[2]
	// Matched by address, under the gateway's name.
	if a.Name != "db-a" || a.Role != "leader" || a.State != "running" || a.Timeline != 5 || a.Lag != nil {
		t.Errorf("db-a: %+v", a)
	}
	if b.Name != "db-b" || b.Role != "replica" || b.Lag == nil || *b.Lag != 2048 {
		t.Errorf("db-b: %+v", b)
	}
	// One the gateway doesn't list; its lag unknown.
	if c.Name != "db-c" || c.Address != "192.0.2.13" || c.State != "stopped" || c.Lag != nil {
		t.Errorf("db-c: %+v", c)
	}
}

func TestDatastoreNoAnswer(t *testing.T) {
	h := deadHost(t)
	h.name = "db-a"
	d := (&datastoreSource{}).read(context.Background(), []dbHost{h})
	if !strings.HasPrefix(d.Error, "no Patroni answered: db-a: ") || len(d.Members) != 1 || d.Members[0].Role != "" {
		t.Errorf("got %+v", d)
	}
}

func TestKubeDatastore(t *testing.T) {
	h := patroni(t, `{"members":[{"name":"db-a","role":"leader","state":"running","host":"127.0.0.1"}]}`)
	cfg := "server db-a 127.0.0.1:5432 check port " + strconv.Itoa(h.apiPort)
	k := &Kube{cs: fake.NewSimpleClientset(&corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Namespace: "postgres", Name: "postgres-gateway"},
		Data:       map[string]string{"haproxy.cfg": cfg},
	})}
	if d, err := k.datastore(context.Background()); d != nil || err != nil {
		t.Errorf("off: %v %v", d, err)
	}
	k.datastoreSrc = &datastoreSource{Namespace: "postgres", ConfigMap: "postgres-gateway"}
	d, err := k.datastore(context.Background())
	if err != nil || len(d.Members) != 1 || d.Members[0].Role != "leader" {
		t.Errorf("got %+v %v", d, err)
	}
	k.datastoreSrc = &datastoreSource{Namespace: "postgres", ConfigMap: "missing"}
	if _, err := k.datastore(context.Background()); err == nil {
		t.Error("missing ConfigMap: want an error")
	}
}
