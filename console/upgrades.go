package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

var gvrPlan = schema.GroupVersionResource{Group: "upgrade.cattle.io", Version: "v1", Resource: "plans"}

// planLabel is the label system-upgrade-controller puts on a node once a
// Plan has run on it: its value is the Plan's hash at the time. A node
// whose value isn't the Plan's latest hash (or that has none) gets the
// Plan again, in its turn.
const planLabel = "plan.upgrade.cattle.io/"

// rollablePlan is the OS Plan balsa's k3s-config chart renders: its
// nodesOs.run is in the script, so a new one gives the Plan a new hash.
const rollablePlan = "nodes-os"

// upgrades reads system-upgrade-controller's Plans. Nil, without an error,
// when it isn't installed.
func (k *Kube) upgrades(ctx context.Context) ([]unstructured.Unstructured, error) {
	l, err := k.dyn.Resource(gvrPlan).Namespace("").List(ctx, metav1.ListOptions{})
	if apierrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return l.Items, nil
}

// applyUpgrades matches the Plans to the nodes: which Plans each node gets,
// and how far each Plan's latest run has got.
func applyUpgrades(plans []unstructured.Unstructured, nodes []corev1.Node, out []Node) *Upgrades {
	if len(plans) == 0 {
		return nil
	}
	sort.Slice(plans, func(i, j int) bool {
		return plans[i].GetNamespace()+"/"+plans[i].GetName() < plans[j].GetNamespace()+"/"+plans[j].GetName()
	})
	byName := map[string]int{}
	for i := range out {
		byName[out[i].Name] = i
	}
	u := &Upgrades{Plans: []UpgradePlan{}}
	for _, p := range plans {
		o := p.Object
		image, _, _ := unstructured.NestedString(o, "spec", "upgrade", "image")
		kind := "os"
		if strings.Contains(image, "k3s-upgrade") || strings.Contains(image, "rke2-upgrade") {
			kind = "k3s"
		}
		// The Plan's own version (v1.34.2+k3s1); the resolved one (with a
		// "-" for the "+") when it follows a channel.
		version, _, _ := unstructured.NestedString(o, "spec", "version")
		if version == "" {
			version, _, _ = unstructured.NestedString(o, "status", "latestVersion")
		}
		hash, _, _ := unstructured.NestedString(o, "status", "latestHash")
		applying, _, _ := unstructured.NestedStringSlice(o, "status", "applying")
		cordon, _, _ := unstructured.NestedBool(o, "spec", "cordon")
		_, drain, _ := unstructured.NestedMap(o, "spec", "drain")
		sel := labels.Nothing()
		if m, ok, _ := unstructured.NestedMap(o, "spec", "nodeSelector"); ok {
			var ls metav1.LabelSelector
			if runtime.DefaultUnstructuredConverter.FromUnstructured(m, &ls) == nil {
				if s, err := metav1.LabelSelectorAsSelector(&ls); err == nil {
					sel = s
				}
			}
		}
		plan := UpgradePlan{
			Namespace: p.GetNamespace(), Name: p.GetName(), Kind: kind, Version: version,
			Nodes: []string{}, Applying: applying, Cordon: cordon, Drain: drain,
			Rollable: p.GetName() == rollablePlan && kind == "os",
		}
		for _, n := range nodes {
			if !sel.Matches(labels.Set(n.Labels)) {
				continue
			}
			plan.Nodes = append(plan.Nodes, n.Name)
			state := "pending"
			switch {
			case contains(applying, n.Name):
				state = "applying"
			case hash != "" && n.Labels[planLabel+p.GetName()] == hash:
				state = "current"
				plan.Current++
			}
			if i, ok := byName[n.Name]; ok {
				out[i].Upgrades = append(out[i].Upgrades, NodeUpgrade{Plan: p.GetName(), Kind: kind, Version: version, State: state})
			}
		}
		u.Plans = append(u.Plans, plan)
	}
	return u
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

// rebootMeter reads kured's kured_reboot_required gauge from each kured
// pod, at most once a minute: it only changes when kured checks the node's
// reboot sentinel (every 10 minutes by default).
type rebootMeter struct {
	http *http.Client
	mu   sync.Mutex
	at   time.Time
	last map[string]bool
	err  error
}

const rebootEvery = time.Minute

// read: whether each node needs a reboot, by node name. Nil without kured.
func (m *rebootMeter) read(ctx context.Context, pods []corev1.Pod) (map[string]bool, error) {
	urls := kuredURLs(pods)
	if len(urls) == 0 {
		return nil, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if time.Since(m.at) < rebootEvery && m.last != nil {
		return m.last, m.err
	}
	if m.http == nil {
		m.http = &http.Client{Timeout: 3 * time.Second}
	}
	type res struct {
		v   map[string]bool
		err error
	}
	ch := make(chan res, len(urls))
	for _, u := range urls {
		go func(u string) {
			v, err := m.scrape(ctx, u)
			ch <- res{v, err}
		}(u)
	}
	out := map[string]bool{}
	var errs []string
	for range urls {
		r := <-ch
		if r.err != nil {
			errs = append(errs, r.err.Error())
			continue
		}
		for n, v := range r.v {
			out[n] = v
		}
	}
	m.at, m.last, m.err = time.Now(), out, nil
	if len(errs) > 0 {
		sort.Strings(errs)
		m.err = fmt.Errorf("kured metrics: %s", strings.Join(errs, "; "))
	}
	return m.last, m.err
}

func (m *rebootMeter) scrape(ctx context.Context, url string) (map[string]bool, error) {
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
	return parseKured(resp.Body)
}

// parseKured reads kured_reboot_required{node="..."} 0|1.
func parseKured(r io.Reader) (map[string]bool, error) {
	out := map[string]bool{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		rest, ok := strings.CutPrefix(line, "kured_reboot_required{")
		if !ok {
			continue
		}
		end := strings.LastIndex(rest, "}")
		if end < 0 {
			continue
		}
		node := ""
		for _, kv := range strings.Split(rest[:end], ",") {
			if v, ok := strings.CutPrefix(kv, `node="`); ok {
				node = strings.TrimSuffix(v, `"`)
			}
		}
		v, err := strconv.ParseFloat(strings.TrimSpace(rest[end+1:]), 64)
		if node == "" || err != nil {
			continue
		}
		out[node] = v != 0
	}
	return out, sc.Err()
}

// kuredURLs finds each running kured pod's metrics endpoint (port
// "metrics", or 8080), or takes them from BALSA_KURED_METRICS (a comma
// separated list, for running outside the cluster).
func kuredURLs(pods []corev1.Pod) []string {
	if v := os.Getenv("BALSA_KURED_METRICS"); v != "" {
		var out []string
		for _, u := range strings.Split(v, ",") {
			out = append(out, strings.TrimSpace(u))
		}
		return out
	}
	var out []string
	for _, p := range pods {
		if p.Labels["app.kubernetes.io/name"] != "kured" || p.Status.Phase != corev1.PodRunning || p.Status.PodIP == "" {
			continue
		}
		port := int32(8080)
		for _, c := range p.Spec.Containers {
			for _, cp := range c.Ports {
				if cp.Name == "metrics" {
					port = cp.ContainerPort
				}
			}
		}
		out = append(out, "http://"+net.JoinHostPort(p.Status.PodIP, strconv.Itoa(int(port)))+"/metrics")
	}
	sort.Strings(out)
	return out
}
