package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
)

// trafficMeter turns Traefik's request counters into requests per second:
// it reads each Traefik pod's Prometheus endpoint and compares the counters
// with the previous read.
type trafficMeter struct {
	mu   sync.Mutex
	prev map[string]counters // by source (pod or URL)
	at   time.Time
	http *http.Client
}

// counters is one read: requests per Traefik service ("ns-svc-port@kubernetes"),
// and the entrypoints' total under "".
type counters map[string]float64

func (m *trafficMeter) read(ctx context.Context, pods []corev1.Pod, services []Service) (*Traffic, error) {
	urls := traefikURLs(pods)
	if len(urls) == 0 {
		return nil, nil // no Traefik, or not one we can find
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.http == nil {
		m.http = &http.Client{Timeout: 3 * time.Second}
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	now := time.Now()
	cur := map[string]counters{}
	var (
		wg   sync.WaitGroup
		lock sync.Mutex
		errs []string
	)
	for src, u := range urls {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c, err := m.scrape(ctx, u)
			lock.Lock()
			defer lock.Unlock()
			if err != nil {
				errs = append(errs, err.Error())
				return
			}
			cur[src] = c
		}()
	}
	wg.Wait()
	if len(cur) == 0 {
		return nil, fmt.Errorf("traefik metrics: %s", strings.Join(errs, "; "))
	}
	prev, dt := m.prev, now.Sub(m.at).Seconds()
	m.prev, m.at = cur, now
	if prev == nil || dt <= 0 {
		return nil, nil // the first read: nothing to compare yet
	}

	delta := counters{}
	for src, c := range cur {
		p := prev[src] // a new pod: everything since it started is too much
		if p == nil {
			continue
		}
		for k, v := range c {
			d := v - p[k]
			if d < 0 { // restarted
				d = v
			}
			delta[k] += d
		}
	}
	t := &Traffic{RPS: round(delta[""] / dt), Services: []Flow{}}
	byService := map[[2]string]float64{}
	for k, v := range delta {
		if k == "" || v == 0 {
			continue
		}
		if s := traefikService(k, services); s != nil {
			byService[[2]string{s.Namespace, s.Name}] += v
		}
	}
	for k, v := range byService {
		t.Services = append(t.Services, Flow{Namespace: k[0], Service: k[1], RPS: round(v / dt)})
	}
	return t, nil
}

func round(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }

// traefikURLs finds the metrics endpoint of each running Traefik pod (port
// "metrics", or 9100), or takes them from BALSA_TRAEFIK_METRICS (a comma
// separated list, for running outside the cluster).
func traefikURLs(pods []corev1.Pod) map[string]string {
	out := map[string]string{}
	if v := os.Getenv("BALSA_TRAEFIK_METRICS"); v != "" {
		for _, u := range strings.Split(v, ",") {
			out[u] = strings.TrimSpace(u)
		}
		return out
	}
	for _, p := range pods {
		if p.Labels["app.kubernetes.io/name"] != "traefik" || p.Status.Phase != corev1.PodRunning || p.Status.PodIP == "" {
			continue
		}
		port := int32(9100)
		for _, c := range p.Spec.Containers {
			for _, cp := range c.Ports {
				if cp.Name == "metrics" {
					port = cp.ContainerPort
				}
			}
		}
		out[p.Namespace+"/"+p.Name] = "http://" + net.JoinHostPort(p.Status.PodIP, strconv.Itoa(int(port))) + "/metrics"
	}
	return out
}

func (m *trafficMeter) scrape(ctx context.Context, url string) (counters, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := m.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("%s: %s", url, resp.Status)
	}
	return parseTraefik(resp.Body)
}

// parseTraefik sums the request counters of a Prometheus text exposition:
// traefik_service_requests_total by service, and
// traefik_entrypoint_requests_total (all of them) under "".
func parseTraefik(r io.Reader) (counters, error) {
	out := counters{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		var key string
		switch {
		case strings.HasPrefix(line, "traefik_service_requests_total{"):
			i := strings.Index(line, `service="`)
			if i < 0 {
				continue
			}
			rest := line[i+9:]
			key = rest[:strings.IndexByte(rest, '"')]
			if strings.HasSuffix(key, "@internal") {
				continue
			}
		case strings.HasPrefix(line, "traefik_entrypoint_requests_total{"):
			if strings.Contains(line, `entrypoint="metrics"`) || strings.Contains(line, `entrypoint="traefik"`) {
				continue // scrapes and the dashboard, not traffic
			}
			key = ""
		default:
			continue
		}
		sp := strings.LastIndexByte(line, ' ')
		v, err := strconv.ParseFloat(line[sp+1:], 64)
		if err != nil {
			continue
		}
		out[key] += v
	}
	return out, sc.Err()
}

// traefikService maps a Traefik service name back to the Kubernetes Service:
// the Ingress provider names them "<namespace>-<name>-<port>@kubernetes".
func traefikService(key string, services []Service) *Service {
	name, _, _ := strings.Cut(key, "@")
	var best *Service
	for i := range services {
		s := &services[i]
		prefix := s.Namespace + "-" + s.Name
		if (name == prefix || strings.HasPrefix(name, prefix+"-")) && (best == nil || len(prefix) > len(best.Namespace)+len(best.Name)+1) {
			best = s
		}
	}
	return best
}
