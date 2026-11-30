package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

const traefikSample = `# HELP traefik_service_requests_total How many HTTP requests processed on a service.
traefik_service_requests_total{code="200",method="GET",protocol="http",service="pocket-id-pocket-id-80@kubernetes"} 1200
traefik_service_requests_total{code="302",method="GET",protocol="http",service="pocket-id-pocket-id-80@kubernetes"} 53
traefik_service_requests_total{code="200",method="GET",protocol="http",service="chat-assistant-webui-http@kubernetes"} 261
traefik_service_requests_total{code="200",method="GET",protocol="http",service="dashboard@internal"} 9
traefik_entrypoint_requests_total{code="200",entrypoint="websecure",method="GET",protocol="http"} 1511
traefik_entrypoint_requests_total{code="200",entrypoint="metrics",method="GET",protocol="http"} 400
traefik_entrypoint_requests_total{code="301",entrypoint="web",method="GET",protocol="http"} 3
`

func TestParseTraefik(t *testing.T) {
	c, err := parseTraefik(strings.NewReader(traefikSample))
	if err != nil {
		t.Fatal(err)
	}
	if c["pocket-id-pocket-id-80@kubernetes"] != 1253 || c[""] != 1514 || len(c) != 3 {
		t.Errorf("counters: %v", c)
	}
}

func TestTraefikService(t *testing.T) {
	svcs := []Service{
		{Namespace: "chat", Name: "assistant"},
		{Namespace: "chat", Name: "assistant-webui"},
		{Namespace: "pocket-id", Name: "pocket-id"},
	}
	for key, want := range map[string]string{
		"pocket-id-pocket-id-80@kubernetes":                "pocket-id/pocket-id",
		"chat-assistant-webui-http@kubernetes": "chat/assistant-webui", // the longest match
		"chat-assistant-8090@kubernetes":           "chat/assistant",
		"monitoring-grafana-80@kubernetes":                 "",
	} {
		got := ""
		if s := traefikService(key, svcs); s != nil {
			got = s.Namespace + "/" + s.Name
		}
		if got != want {
			t.Errorf("%s: got %q, want %q", key, got, want)
		}
	}
}

func TestTrafficRate(t *testing.T) {
	var n atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		k := n.Add(1) * 100
		fmt.Fprintf(w, "traefik_service_requests_total{service=\"web-site-80@kubernetes\"} %d\ntraefik_entrypoint_requests_total{entrypoint=\"websecure\"} %d\n", k, k)
	}))
	defer srv.Close()
	t.Setenv("BALSA_TRAEFIK_METRICS", srv.URL)
	var m trafficMeter
	svcs := []Service{{Namespace: "web", Name: "site"}}
	if tr, err := m.read(context.Background(), nil, svcs); err != nil || tr != nil {
		t.Fatalf("first read: %v %v, want nothing yet", tr, err)
	}
	m.at = m.at.Add(-10e9) // ten seconds ago
	tr, err := m.read(context.Background(), nil, svcs)
	if err != nil {
		t.Fatal(err)
	}
	if tr.RPS < 9.9 || tr.RPS > 10.1 || len(tr.Services) != 1 || tr.Services[0].Service != "site" {
		t.Errorf("traffic: %+v", tr)
	}
}
