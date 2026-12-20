package main

import (
	"context"
	"crypto/sha1"
	"fmt"
	"hash/fnv"
	"math"
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	"sigs.k8s.io/yaml"
)

// Demo is a pretend cluster and config repo, for running the console without
// either (`--demo`). Proposals "merge" themselves after a little while and
// their apps roll out, so the whole loop can be seen end to end.
type Demo struct {
	mu        sync.Mutex
	start     time.Time
	apps      map[string]*demoApp
	proposals []*demoProposal
	nextPR    int
	lbs       map[string]string  // app -> assigned address
	forwards  map[string]AppFile // port forward files, by forward name
	mergeIn   time.Duration      // how long a proposal waits to merge itself
	policies  map[string]AppFile // firewall policy files, by policy name
	dns       AppFile            // Blocky's values file
	// k3s-config's values file, and what node actions would have done.
	upgradesFile AppFile
	sim          *nodeSim
	devices      AppFile // the network's device objects (demo_devices.go)
}

type demoApp struct {
	file     AppFile
	spec     map[string]any
	deployed time.Time
}

type demoProposal struct {
	Proposal
	mergeAt time.Time
}

const (
	demoDomain       = "example.com"
	demoMergeIn      = 45 * time.Second
	demoRepoURL      = "https://github.com/example/homelab"
	demoAppsPath     = "apps"
	demoForwardsPath = "router/forwards"
)

// The demo router's forwards that live elsewhere in git (not the console's
// files), and what a new one looks like.
var (
	demoStaticForwards = []Forward{
		{ID: "bastion-ssh", Namespace: "router", Name: "SSH to the bastion", Protocol: "tcp", WANPort: "2222", ForwardIP: "192.0.2.11", ForwardPort: "22", Enabled: true, Ready: true},
		{ID: "cluster-http", Namespace: "router", Name: "Cluster HTTP", Protocol: "tcp", WANPort: "80", ForwardIP: "192.0.2.4", Enabled: true, Ready: true},
		{ID: "cluster-https", Namespace: "router", Name: "Cluster HTTPS", Protocol: "tcp", WANPort: "443", ForwardIP: "192.0.2.4", Enabled: true, Ready: true},
	}
	demoTemplate = &ForwardTemplate{
		APIVersion: "router.example.com/v1alpha1", Kind: "PortForward", Namespace: "router",
		Spec: map[string]any{"controllerRef": map[string]any{"name": "gateway"}, "wanInterface": "wan", "source": "any", "mode": "Manage"},
	}
)

const demoMinecraftForward = `# Router port forward, staged by balsa console.
apiVersion: router.example.com/v1alpha1
kind: PortForward
metadata:
  name: minecraft-java
  namespace: router
spec:
  controllerRef:
    name: gateway
  mode: Manage
  source: any
  wanInterface: wan
  name: minecraft java
  protocol: tcp
  wanPort: "25565"
  forwardIP: 192.0.2.210
  enabled: true
`

// demoForward reads a port forward file the way the operator would apply it.
func demoForward(content string) (Forward, bool) {
	var o struct {
		Metadata struct{ Name, Namespace string } `json:"metadata"`
		Spec     struct {
			Name, Protocol, ForwardIP string
			WANPort                   any   `json:"wanPort"`
			ForwardPort               any   `json:"forwardPort"`
			Enabled                   *bool `json:"enabled"`
		} `json:"spec"`
	}
	if err := yaml.Unmarshal([]byte(content), &o); err != nil || o.Metadata.Name == "" {
		return Forward{}, false
	}
	f := Forward{
		ID: o.Metadata.Name, Namespace: o.Metadata.Namespace, Name: firstNonEmpty(o.Spec.Name, o.Metadata.Name),
		Protocol: firstNonEmpty(o.Spec.Protocol, "tcp_udp"), WANPort: fmt.Sprint(o.Spec.WANPort), ForwardIP: o.Spec.ForwardIP,
		Enabled: o.Spec.Enabled == nil || *o.Spec.Enabled, Ready: true,
	}
	if o.Spec.ForwardPort != nil && fmt.Sprint(o.Spec.ForwardPort) != f.WANPort {
		f.ForwardPort = fmt.Sprint(o.Spec.ForwardPort)
	}
	return f, true
}

var demoAppFiles = map[string]string{
	"whoami": `# The smallest useful app: a public web page at https://whoami.<domain>.
name: whoami
image: traefik/whoami:v1.11.0
port: 80
host: whoami
health:
  path: /health
`,
	"reader": `# Miniflux, an RSS reader, with a Postgres database and Pocket ID sign-in.
name: reader
image: ghcr.io/miniflux/miniflux:2.2.12
port: 8080
host: reader
health:
  path: /healthcheck
env:
  RUN_MIGRATIONS: "1"
  BASE_URL: https://reader.example.com
sso: oidc
oidc:
  callbackPaths: [/oauth2/oidc/callback]
  groups: [reader-users]
database:
  enabled: true
  size: 2Gi
resources:
  requests: { cpu: 20m, memory: 64Mi }
  limits: { memory: 256Mi }
`,
	"dashboard": `# A LAN-only admin page behind a sign-in.
name: dashboard
image: ghcr.io/gethomepage/homepage:v1.4.0
port: 3000
host: dashboard
exposure: lan
sso: proxy
secretEnv:
  - dashboard/config
env:
  HOMEPAGE_ALLOWED_HOSTS: dashboard.example.com
`,
	"podinfo": `# Brings its own chart: balsa only adds the Application.
name: podinfo
namespace: web
chart:
  repoURL: https://stefanprodan.github.io/podinfo
  name: podinfo
  version: 6.9.2
  values:
    replicaCount: 2
`,
	"minecraft": `# A game server: ports on a LAN address, no website.
name: minecraft
image: itzg/minecraft-server:2025.10.0
port: 8080
ports:
  - name: java
    port: 25565
  - name: bedrock
    port: 19132
    protocol: UDP
loadBalancer:
  enabled: true
  address: 192.0.2.210
env:
  EULA: "TRUE"
  TYPE: PAPER
volumes:
  data:
    size: 10Gi
    mountPath: /data
    backup: true
resources:
  requests: { cpu: 500m, memory: 2Gi }
  limits: { memory: 3Gi }
`,
}

func newDemo() *Demo {
	d := &Demo{start: time.Now(), mergeIn: demoMergeIn, apps: map[string]*demoApp{}, nextPR: 41, lbs: map[string]string{"traefik": "192.0.2.200", "blocky": "192.0.2.207"}, forwards: map[string]AppFile{}, policies: map[string]AppFile{}}
	d.setForward("minecraft-java", demoMinecraftForward)
	d.setPolicy("guest-to-printer", demoGuestPolicy)
	d.setDNS(demoDNSValues)
	d.setUpgrades(demoUpgradesValues)
	d.setDevices(demoDevicesYAML)
	d.sim = newNodeSim()
	for name, content := range demoAppFiles {
		d.setApp(name, content, d.start.Add(-72*time.Hour))
	}
	// One open proposal from "earlier", so there's something staged.
	d.proposals = append(d.proposals, &demoProposal{
		Proposal: Proposal{
			Number: 40, Title: "Add uptime-kuma", URL: demoRepoURL + "/pull/40",
			Branch: BranchPrefix + "add-uptime-kuma-20261127-210405", Author: "balsa-console",
			Created: d.start.Add(-14 * time.Hour), Checks: "success",
			Changes: []FileChange{{Path: "apps/uptime.yaml", Content: `name: uptime
image: louislam/uptime-kuma:1.23.16
port: 3001
host: uptime
exposure: lan
sso: proxy
volumes:
  data:
    size: 1Gi
    mountPath: /app/data
`}},
		},
		mergeAt: time.Time{}, // waits for a human
	})
	return d
}

func (d *Demo) setForward(name, content string) {
	p := demoForwardsPath + "/" + ForwardPrefix + name + ".yaml"
	d.forwards[name] = AppFile{Name: name, Path: p, SHA: fmt.Sprintf("%x", sha1.Sum([]byte(content))), Content: content}
}

func (d *Demo) setApp(name, content string, at time.Time) {
	var spec map[string]any
	_ = yaml.Unmarshal([]byte(content), &spec)
	d.apps[name] = &demoApp{
		file:     AppFile{Name: name, Path: demoAppsPath + "/" + name + ".yaml", SHA: fmt.Sprintf("%x", sha1.Sum([]byte(content))), Content: content},
		spec:     spec,
		deployed: at,
	}
}

// tick merges proposals that are due.
func (d *Demo) tick(now time.Time) {
	var open []*demoProposal
	for _, p := range d.proposals {
		if p.mergeAt.IsZero() || now.Before(p.mergeAt) {
			open = append(open, p)
			continue
		}
		for _, c := range p.Changes {
			if c.Path == demoDNSFile {
				d.setDNS(c.Content)
				continue
			}
			if c.Path == demoDevicesFile {
				// The operator picks up spec.firmware (applyFirmware).
				d.setDevices(c.Content)
				continue
			}
			if c.Path == demoUpgradesFile {
				// A new nodesOs.run: the OS Plan rolls across the nodes.
				d.setUpgrades(c.Content)
				d.sim.rollOut(rollablePlan, now)
				continue
			}
			if pol, ok := strings.CutPrefix(c.Path, demoForwardsPath+"/"+PolicyPrefix); ok {
				name := strings.TrimSuffix(pol, ".yaml")
				if c.Delete {
					delete(d.policies, name)
				} else {
					d.setPolicy(name, c.Content)
				}
				continue
			}
			if fw, ok := strings.CutPrefix(c.Path, demoForwardsPath+"/"+ForwardPrefix); ok {
				name := strings.TrimSuffix(fw, ".yaml")
				if c.Delete {
					delete(d.forwards, name)
				} else {
					d.setForward(name, c.Content)
				}
				continue
			}
			name := strings.TrimSuffix(strings.TrimPrefix(c.Path, demoAppsPath+"/"), ".yaml")
			if c.Delete {
				delete(d.apps, name)
				delete(d.lbs, name)
			} else {
				d.setApp(name, c.Content, now)
			}
		}
	}
	d.proposals = open
}

func (d *Demo) State(ctx context.Context) (*RepoState, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.tick(time.Now())
	dns, up := d.dns, d.upgradesFile
	st := &RepoState{Apps: []AppFile{}, Proposals: []Proposal{}, Forwards: []AppFile{}, Policies: []AppFile{}, DNS: &dns, Upgrades: &up}
	for _, f := range d.forwards {
		st.Forwards = append(st.Forwards, f)
	}
	for _, f := range d.policies {
		st.Policies = append(st.Policies, f)
	}
	sort.Slice(st.Policies, func(i, j int) bool { return st.Policies[i].Name < st.Policies[j].Name })
	st.Devices = []AppFile{d.devices}
	sort.Slice(st.Forwards, func(i, j int) bool { return st.Forwards[i].Name < st.Forwards[j].Name })
	for _, a := range d.apps {
		st.Apps = append(st.Apps, a.file)
	}
	sort.Slice(st.Apps, func(i, j int) bool { return st.Apps[i].Name < st.Apps[j].Name })
	for i := len(d.proposals) - 1; i >= 0; i-- {
		st.Proposals = append(st.Proposals, d.proposals[i].Proposal)
	}
	return st, nil
}

func (d *Demo) Propose(ctx context.Context, req ProposeRequest, user string) (*ProposeResult, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.nextPR++
	now := time.Now()
	p := &demoProposal{
		Proposal: Proposal{
			Number: d.nextPR, Title: req.Title, URL: fmt.Sprintf("%s/pull/%d", demoRepoURL, d.nextPR),
			Branch: BranchPrefix + slug(req.Title) + "-" + now.UTC().Format("20060102-150405"),
			Author: firstNonEmpty(user, "balsa-console"), Created: now, Changes: req.Changes, Checks: "pending",
		},
		mergeAt: now.Add(d.mergeIn),
	}
	d.proposals = append(d.proposals, p)
	go func() { // CI goes green halfway
		time.Sleep(d.mergeIn / 2)
		d.mu.Lock()
		p.Checks = "success"
		d.mu.Unlock()
	}()
	return &ProposeResult{Number: p.Number, URL: p.URL, Branch: p.Branch}, nil
}

// --- the pretend cluster ---

type demoNode struct {
	name, arch, role string
	cpu              int64 // millicores
	mem              int64 // bytes
	ip               string
}

const gi = int64(1) << 30
const mi = int64(1) << 20

var demoNodes = []demoNode{
	{"pi-01", "arm64", "control-plane", 4000, 8 * gi, "192.0.2.11"},
	{"pi-02", "arm64", "control-plane", 4000, 8 * gi, "192.0.2.12"},
	{"pi-03", "arm64", "control-plane", 4000, 8 * gi, "192.0.2.13"},
	{"nuc-01", "amd64", "", 8000, 32 * gi, "192.0.2.21"},
	{"pi-04", "arm64", "", 4000, 8 * gi, "192.0.2.14"}, // cordoned, drained
}

// The demo's last node is cordoned and drained: only per-node pods are left.
var demoSchedulable = len(demoNodes) - 1

// skiff's Macs keep every pod but its own off.
var demoMacTaints = []Taint{{Key: "skiff.kurpuis.com/managed", Value: "true", Effect: "NoSchedule"}}

// A platform workload: n pods (or one per node for daemonsets).
type demoWorkload struct {
	ns, app, component string
	n                  int // 0: daemonset
	cpu, mem           int64
	image              string
}

var demoPlatform = []demoWorkload{
	{"argocd", "argocd-server", "argocd", 1, 12, 90 * mi, "quay.io/argoproj/argocd:v3.2.0"},
	{"argocd", "argocd-repo-server", "argocd", 1, 25, 140 * mi, "quay.io/argoproj/argocd:v3.2.0"},
	{"argocd", "argocd-application-controller", "argocd", 1, 80, 380 * mi, "quay.io/argoproj/argocd:v3.2.0"},
	{"argocd", "argocd-applicationset-controller", "argocd", 1, 4, 40 * mi, "quay.io/argoproj/argocd:v3.2.0"},
	{"argocd", "argocd-redis", "argocd", 1, 6, 20 * mi, "redis:7.4-alpine"},
	{"cert-manager", "cert-manager", "cert-manager", 1, 3, 45 * mi, "quay.io/jetstack/cert-manager-controller:v1.19.1"},
	{"cert-manager", "cert-manager-cainjector", "cert-manager", 1, 2, 38 * mi, "quay.io/jetstack/cert-manager-cainjector:v1.19.1"},
	{"cert-manager", "cert-manager-webhook", "cert-manager", 1, 1, 18 * mi, "quay.io/jetstack/cert-manager-webhook:v1.19.1"},
	{"external-dns", "external-dns", "external-dns", 1, 1, 28 * mi, "registry.k8s.io/external-dns/external-dns:v0.19.0"},
	{"external-secrets", "external-secrets", "external-secrets", 1, 4, 60 * mi, "ghcr.io/external-secrets/external-secrets:v0.20.4"},
	{"external-secrets", "external-secrets-webhook", "external-secrets", 1, 1, 30 * mi, "ghcr.io/external-secrets/external-secrets:v0.20.4"},
	{"vault", "vault", "vault", 1, 18, 160 * mi, "hashicorp/vault:1.20.4"},
	{"vault", "vault-operator", "vault", 1, 3, 40 * mi, "ghcr.io/bank-vaults/vault-operator:v1.23.0"},
	{"kube-system", "traefik", "traefik", 1, 30, 70 * mi, "rancher/mirrored-library-traefik:3.5.1"},
	{"kube-system", "coredns", "", 1, 6, 24 * mi, "rancher/mirrored-coredns-coredns:1.12.3"},
	{"kube-system", "metrics-server", "", 1, 8, 30 * mi, "rancher/mirrored-metrics-server:v0.8.0"},
	{"kube-system", "svclb-traefik", "traefik", 0, 1, 2 * mi, "rancher/klipper-lb:v0.4.13"},
	{"metallb-system", "metallb-controller", "metallb", 1, 2, 30 * mi, "quay.io/metallb/controller:v0.16.2"},
	{"metallb-system", "metallb-speaker", "metallb", 0, 6, 34 * mi, "quay.io/metallb/speaker:v0.16.2"},
	{"longhorn-system", "longhorn-manager", "longhorn", 0, 40, 130 * mi, "longhornio/longhorn-manager:v1.10.0"},
	{"longhorn-system", "instance-manager", "longhorn", 0, 60, 180 * mi, "longhornio/longhorn-instance-manager:v1.10.0"},
	{"longhorn-system", "longhorn-ui", "longhorn", 1, 1, 12 * mi, "longhornio/longhorn-ui:v1.10.0"},
	{"longhorn-system", "csi-provisioner", "longhorn", 1, 2, 22 * mi, "longhornio/csi-provisioner:v5.3.0"},
	{"cnpg-system", "cloudnative-pg", "cloudnative-pg", 1, 5, 50 * mi, "ghcr.io/cloudnative-pg/cloudnative-pg:1.27.1"},
	{"pocket-id", "pocket-id", "pocket-id", 1, 2, 40 * mi, "ghcr.io/pocket-id/pocket-id:v1.13.1"},
	{"pocket-id-operator", "pocket-id-operator", "pocket-id", 1, 2, 30 * mi, "ghcr.io/aclerici38/pocket-id-operator:v0.16.3"},
	{"oauth2-proxy", "oauth2-proxy", "oauth2-proxy", 1, 2, 22 * mi, "quay.io/oauth2-proxy/oauth2-proxy:v7.12.0"},
	{"monitoring", "prometheus", "monitoring", 1, 180, 900 * mi, "quay.io/prometheus/prometheus:v3.7.2"},
	{"monitoring", "alertmanager", "monitoring", 1, 3, 30 * mi, "quay.io/prometheus/alertmanager:v0.28.1"},
	{"monitoring", "grafana", "monitoring", 1, 12, 160 * mi, "docker.io/grafana/grafana:12.2.1"},
	{"monitoring", "kube-state-metrics", "monitoring", 1, 4, 40 * mi, "registry.k8s.io/kube-state-metrics/kube-state-metrics:v2.17.0"},
	{"monitoring", "kps-operator", "monitoring", 1, 4, 45 * mi, "quay.io/prometheus-operator/prometheus-operator:v0.86.1"},
	{"monitoring", "node-exporter", "monitoring", 0, 6, 18 * mi, "quay.io/prometheus/node-exporter:v1.10.2"},
	{"kured", "kured", "kured", 0, 1, 12 * mi, "ghcr.io/kubereboot/kured:1.20.0"},
	{"blocky-system", "blocky", "blocky", 2, 3, 40 * mi, "ghcr.io/0xerr0r/blocky:v0.37.0"},
}

var demoPlatformApps = []struct{ name, component, ns string }{
	{"argocd", "argocd", "argocd"},
	{"cert-manager", "cert-manager", "cert-manager"},
	{"cert-manager-config", "cert-manager", "cert-manager"},
	{"external-dns", "external-dns", "external-dns"},
	{"external-secrets", "external-secrets", "external-secrets"},
	{"external-secrets-config", "external-secrets", "external-secrets"},
	{"vault-operator", "vault", "vault"},
	{"vault", "vault", "vault"},
	{"traefik-config", "traefik", "kube-system"},
	{"metallb", "metallb", "metallb-system"},
	{"metallb-config", "metallb", "metallb-system"},
	{"longhorn", "longhorn", "longhorn-system"},
	{"longhorn-config", "longhorn", "longhorn-system"},
	{"cloudnative-pg", "cloudnative-pg", "cnpg-system"},
	{"pocket-id-operator", "pocket-id", "pocket-id-operator"},
	{"pocket-id", "pocket-id", "pocket-id"},
	{"pocket-id-config", "pocket-id", "pocket-id"},
	{"oauth2-proxy", "oauth2-proxy", "oauth2-proxy"},
	{"kube-prometheus-stack", "monitoring", "monitoring"},
	{"monitoring-config", "monitoring", "monitoring"},
	{"kured", "kured", "kured"},
	{"reloader", "reloader", "reloader"},
	{"blocky", "blocky", "blocky-system"},
	{"tenants", "tenants", "argocd"},
}

func hash(s string) uint64 {
	h := fnv.New64a()
	h.Write([]byte(s))
	return h.Sum64()
}

func suffix(s string, n int) string {
	const chars = "bcdfghjklmnpqrstvwxz2456789"
	h := hash(s)
	out := make([]byte, n)
	for i := range out {
		out[i] = chars[h%uint64(len(chars))]
		h /= uint64(len(chars))
	}
	return string(out)
}

// wobble is a smooth pseudo-random factor around 1 for live-looking metrics.
func wobble(key string, t time.Time) float64 {
	ph := float64(hash(key)%1000) / 1000 * 2 * math.Pi
	s := t.Sub(time.Unix(0, 0)).Seconds()
	return 1 + 0.18*math.Sin(s/9+ph) + 0.07*math.Sin(s/2.3+ph*3)
}

func (d *Demo) Snapshot(ctx context.Context) (*Snapshot, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := time.Now()
	d.tick(now)

	s := &Snapshot{
		Time: now.UTC(),
		Cluster: Cluster{
			Domain: demoDomain, Version: "v1.34.1+k3s1", Demo: true,
			LANCIDRs: []string{"192.0.2.0/24"},
		},
		Pools: []Pool{{Name: "default-pool", Addresses: []string{"192.0.2.200-192.0.2.249"}, AutoAssign: true}},
	}
	for i, n := range demoNodes {
		node := Node{
			Name: n.name, Ready: true, Arch: n.arch, IP: n.ip,
			OS: "Ubuntu 24.04.3 LTS", Kernel: "6.8.0-1031-raspi", Kubelet: "v1.34.1+k3s1",
			CPU: Resource{Capacity: n.cpu}, Memory: Resource{Capacity: n.mem}, PodCapacity: 110,
			Created: d.start.Add(-time.Duration(400-i*30) * 24 * time.Hour),
		}
		if n.role != "" {
			node.Roles = []string{"control-plane", "master"}
		}
		node.Unschedulable = i >= demoSchedulable
		if n.arch == "amd64" {
			node.OS, node.Kernel = "Debian GNU/Linux 13 (trixie)", "6.12.48+deb13-amd64"
		}
		s.Nodes = append(s.Nodes, node)
	}
	// A Mac away from home (skiff's), in through a WireGuard tunnel to the
	// router. After the others: the pods are spread by their index.
	s.Nodes = append(s.Nodes, Node{
		Name: "mac-01", Ready: true, Taints: demoMacTaints, Arch: "arm64", IP: "100.64.0.10",
		OS: "macOS 15.6", Kernel: "Darwin 24.6.0", Kubelet: "v0.4.0-skiff",
		CPU: Resource{Capacity: 10000}, Memory: Resource{Capacity: 16 * gi}, PodCapacity: 0,
		Created: d.start.Add(-40 * 24 * time.Hour),
		VPN: &NodeVPN{
			Kind: "wireguard", Name: "home", Address: "100.64.0.10/32", Endpoint: "vpn." + demoDomain + ":51820",
			Networks: []string{"192.0.2.0/24"}, Phase: "Applied", From: "MacWireGuard mac-system/mac-01",
		},
	})
	// And one at home on the Wi-Fi (the Default network, not the servers'),
	// its tunnel up all the same: the router's client list finds it by the
	// hardware address skiff reports.
	s.Nodes = append(s.Nodes, Node{
		Name: "mac-02", Ready: true, Taints: demoMacTaints, Arch: "arm64", IP: "100.64.0.11",
		OS: "macOS 26.1", Kernel: "Darwin 25.1.0", Kubelet: "v0.4.0-skiff",
		CPU: Resource{Capacity: 12000}, Memory: Resource{Capacity: 24 * gi}, PodCapacity: 0,
		Created: d.start.Add(-12 * 24 * time.Hour),
		MACs:    []string{demoMAC("mac-02")},
		VPN: &NodeVPN{
			Kind: "wireguard", Name: "home", Address: "100.64.0.11/32", Endpoint: "vpn." + demoDomain + ":51820",
			Networks: []string{"192.0.2.0/24"}, Phase: "Applied", From: "MacWireGuard mac-system/mac-02",
		},
	})

	addPod := func(p Pod, node int) {
		p.Node = demoNodes[node].name
		if p.Containers == nil {
			p.Containers = demoContainers(p)
		}
		p.CPU, p.Memory = 0, 0
		for i := range p.Containers {
			c := &p.Containers[i]
			if p.Status == "running" {
				c.CPU = int64(float64(c.CPU) * wobble(p.Name+c.Name+"c", now))
				c.Memory = int64(float64(c.Memory) * (0.5 + 0.5*wobble(p.Name+c.Name+"m", now)))
			} else {
				c.CPU, c.Memory = 0, 0
			}
			c.Ready = p.Status == "running"
			c.State = map[bool]string{true: "running", false: "waiting"}[p.Status == "running" || p.Status == "crash"]
			c.Reason = p.Reason
			c.Restarts = p.Restarts
			p.CPU += c.CPU
			p.Memory += c.Memory
		}
		if p.Status == "running" {
			p.Ready = fmt.Sprintf("%d/%d", len(p.Containers), len(p.Containers))
		}
		s.Pods = append(s.Pods, p)
		s.Nodes[node].CPU.Used += p.CPU
		s.Nodes[node].Memory.Used += p.Memory
	}

	for _, w := range demoPlatform {
		base := Pod{
			Namespace: w.ns, App: w.app, Status: "running", Ready: "1/1",
			Image: w.image, CPU: w.cpu, Memory: w.mem, Created: d.start.Add(-30 * time.Hour),
		}
		if w.n == 0 {
			for i := range demoNodes {
				p := base
				p.Name = w.app + "-" + suffix(w.app+demoNodes[i].name, 5)
				p.PerNode = true
				addPod(p, i)
			}
			continue
		}
		for r := 0; r < w.n; r++ {
			p := base
			if w.app == "vault" || w.app == "prometheus" || w.app == "alertmanager" {
				p.Name = fmt.Sprintf("%s-%d", w.app, r)
			} else {
				p.Name = fmt.Sprintf("%s-%s-%s", w.app, suffix(w.app, 9), suffix(w.app+fmt.Sprint(r), 5))
			}
			addPod(p, int(hash(p.Name)%uint64(demoSchedulable)))
		}
	}
	// k3s's system load.
	for i := range s.Nodes {
		s.Nodes[i].CPU.Used += int64(220 * wobble(s.Nodes[i].Name, now))
		s.Nodes[i].Memory.Used += 900 * mi
	}

	for _, a := range demoPlatformApps {
		s.Apps = append(s.Apps, App{
			Name: a.name, Kind: "platform", Component: a.component, Namespace: a.ns,
			Sync: "Synced", Health: "Healthy", Revision: "609395b8c1e2", Operation: "Succeeded", Resources: 8 + int(hash(a.name)%30),
		})
	}
	s.Apps = append(s.Apps, App{Name: "balsa", Kind: "root", Namespace: "argocd", Sync: "Synced", Health: "Healthy", Revision: "609395b8c1e2", Resources: len(demoPlatformApps)})

	s.Services = append(s.Services,
		Service{Namespace: "kube-system", Name: "traefik", Type: "LoadBalancer", ClusterIP: "10.43.12.88", Addresses: []string{"192.0.2.200"},
			Ports: []Port{{Name: "web", Port: 80, Protocol: "TCP", NodePort: 31080}, {Name: "websecure", Port: 443, Protocol: "TCP", NodePort: 31443}}},
		// The same Traefik on a second address, the one the router forwards to.
		Service{Namespace: "kube-system", Name: "traefik-wan", Type: "LoadBalancer", ClusterIP: "10.43.12.89", Addresses: []string{"192.0.2.4"},
			Ports: []Port{{Name: "web", Port: 80, Protocol: "TCP", NodePort: 32080}, {Name: "websecure", Port: 443, Protocol: "TCP", NodePort: 32443}}},
		// The LAN's DNS, on a fixed address that DHCP hands out.
		Service{Namespace: "blocky-system", Name: "blocky-lb", Type: "LoadBalancer", ClusterIP: "10.43.20.53", Addresses: []string{"192.0.2.207"},
			Ports: []Port{{Name: "dns", Port: 53, Protocol: "UDP"}, {Name: "dns-tcp", Port: 53, Protocol: "TCP"}}},
		Service{Namespace: "argocd", Name: "argocd-server", Type: "ClusterIP", ClusterIP: "10.43.7.20", Ports: []Port{{Name: "https", Port: 443, Protocol: "TCP"}}},
		Service{Namespace: "monitoring", Name: "kps-grafana", Type: "ClusterIP", ClusterIP: "10.43.90.4", Ports: []Port{{Name: "http-web", Port: 80, Protocol: "TCP"}}},
		Service{Namespace: "vault", Name: "vault", Type: "ClusterIP", ClusterIP: "10.43.55.1", Ports: []Port{{Name: "api-port", Port: 8200, Protocol: "TCP"}}},
	)
	pi := func(ns, name, host string, lan, sso bool) Ingress {
		return Ingress{Namespace: ns, Name: name, Hosts: []string{host + "." + demoDomain}, TLS: true, LAN: lan, SSO: sso, Backends: []string{name}}
	}
	s.Ingresses = append(s.Ingresses,
		pi("argocd", "argocd-server", "argocd", false, false),
		pi("monitoring", "kps-grafana", "grafana", false, false),
		pi("monitoring", "kps-prometheus", "prometheus", true, true),
		pi("monitoring", "kps-alertmanager", "alertmanager", true, true),
		pi("longhorn-system", "longhorn-ing-traefik", "longhorn", true, true),
		pi("vault", "vault", "vault", true, false),
		pi("pocket-id", "pocket-id", "pocket-id", false, false),
	)
	s.Volumes = append(s.Volumes,
		Volume{Namespace: "monitoring", Name: "prometheus-kps-prometheus-db-prometheus-0", Size: "20Gi", StorageClass: "longhorn-single", Phase: "Bound"},
		Volume{Namespace: "monitoring", Name: "alertmanager-kps-alertmanager-db-alertmanager-0", Size: "1Gi", StorageClass: "longhorn-single", Phase: "Bound"},
		Volume{Namespace: "vault", Name: "vault-raft-vault-0", Size: "5Gi", StorageClass: "longhorn", Phase: "Bound"},
		Volume{Namespace: "pocket-id", Name: "pocket-id-data", Size: "1Gi", StorageClass: "longhorn", Phase: "Bound"},
	)

	s.Backups = demoPlatformBackups(s, now)
	s.Providers = demoProviders(s)

	// Tenant apps, from their files.
	names := make([]string, 0, len(d.apps))
	for n := range d.apps {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, name := range names {
		d.tenant(s, d.apps[name], now, addPod)
	}

	demoEndpoints(s)
	s.Router = &Router{
		Name: "gateway", Address: "https://192.0.2.1", Version: "9.4.19", Ready: true,
		Forwards: append([]Forward{}, demoStaticForwards...), Template: demoTemplate,
		Firewall: d.firewall(),
	}
	for _, f := range d.forwards {
		if fw, ok := demoForward(f.Content); ok {
			s.Router.Forwards = append(s.Router.Forwards, fw)
		}
	}
	sort.Slice(s.Router.Forwards, func(i, j int) bool { return s.Router.Forwards[i].ID < s.Router.Forwards[j].ID })
	s.Traffic = &Traffic{Services: []Flow{}}
	for _, in := range s.Ingresses {
		for _, b := range in.Backends {
			rps := float64(hash(in.Namespace+b)%40) / 4 * wobble(b+"rps", now)
			if in.LAN {
				rps /= 6
			}
			rps = round(rps)
			s.Traffic.Services = append(s.Traffic.Services, Flow{Namespace: in.Namespace, Service: b, RPS: rps})
			s.Traffic.RPS += rps
		}
	}
	s.Traffic.RPS = round(s.Traffic.RPS)

	demoMounts(s)
	demoUpgrades(s)
	s.Events = d.events(now)
	s.Network = demoLAN(now)
	s.Datastore = demoDatastore()
	s.Records = demoRecords(s)
	s.Sites = demoSites(s, now)
	fw := deviceFirmware(d.devices.Content)
	applyFirmware(s.Network, fw, d.sim, now, false)
	d.sim.apply(s, now)
	applyFirmware(s.Network, fw, d.sim, now, true)
	applyPower(s, demoPower, true)
	applyLAN(s)
	sort.Slice(s.Apps, func(i, j int) bool { return s.Apps[i].Name < s.Apps[j].Name })
	return s, nil
}

// demoContainers gives a pod its containers: the app's, with requests and
// limits, and the sidecars some charts add.
func demoContainers(p Pod) []Container {
	main := Container{
		Name: p.App, Image: p.Image, CPU: p.CPU, Memory: p.Memory,
		CPURequest: p.CPU * 3 / 2, MemoryRequest: p.Memory, MemoryLimit: p.Memory * 2,
	}
	if p.PerNode {
		main.MemoryLimit = 0 // agents often run without one
	}
	out := []Container{main}
	side := func(name, image string, cpu, mem int64) {
		out = append(out, Container{Name: name, Image: image, Sidecar: true, CPU: cpu, Memory: mem, CPURequest: cpu * 2, MemoryRequest: mem, MemoryLimit: mem * 3})
	}
	switch p.App {
	case "prometheus", "alertmanager":
		out[0].Memory = p.Memory * 9 / 10
		side("config-reloader", "quay.io/prometheus-operator/prometheus-config-reloader:v0.86.1", 1, p.Memory/10)
	case "grafana":
		out[0].Memory = p.Memory * 3 / 4
		side("grafana-sc-dashboard", "quay.io/kiwigrid/k8s-sidecar:1.30.10", 2, p.Memory/8)
		side("grafana-sc-datasources", "quay.io/kiwigrid/k8s-sidecar:1.30.10", 1, p.Memory/8)
	case "argocd-repo-server":
		out[0].Memory = p.Memory * 4 / 5
		side("copyutil", "quay.io/argoproj/argocd:v3.2.0", 1, p.Memory/5)
	}
	return out
}

// demoMounts gives each volume to the pod that mounts it: a StatefulSet's
// pod by its claim's name (<template>-<pod>), otherwise its namespace's first
// workload.
func demoMounts(s *Snapshot) {
	for _, v := range s.Volumes {
		at := -1
		for i, p := range s.Pods {
			if p.Namespace != v.Namespace || p.PerNode {
				continue
			}
			if strings.HasSuffix(v.Name, "-"+p.Name) || v.Name == p.Name {
				at = i
				break
			}
			if at < 0 && !strings.Contains(v.Name, "postgres") == !strings.Contains(p.Name, "postgres") {
				at = i
			}
		}
		if at >= 0 {
			s.Pods[at].Volumes = append(s.Pods[at].Volumes, v.Name)
		}
	}
}

// demoEndpoints points each Service at its pods, as a selector would.
func demoEndpoints(s *Snapshot) {
	app := map[string]string{"kps-grafana": "grafana"}
	for i := range s.Services {
		sv := &s.Services[i]
		want := strings.TrimSuffix(sv.Name, "-lb")
		if a, ok := app[sv.Name]; ok {
			want = a
		}
		for _, p := range s.Pods {
			if p.Namespace == sv.Namespace && p.App == want {
				sv.Pods = append(sv.Pods, p.Name)
			}
		}
	}
}

func getStr(m map[string]any, k, def string) string {
	if v, ok := m[k].(string); ok && v != "" {
		return v
	}
	return def
}

func getNum(m map[string]any, k string, def int64) int64 {
	if v, ok := m[k].(float64); ok {
		return int64(v)
	}
	return def
}

func getMap(m map[string]any, k string) map[string]any {
	v, _ := m[k].(map[string]any)
	if v == nil {
		return map[string]any{}
	}
	return v
}

func (d *Demo) tenant(s *Snapshot, a *demoApp, now time.Time, addPod func(Pod, int)) {
	spec, name := a.spec, a.file.Name
	ns := getStr(spec, "namespace", name)
	age := now.Sub(a.deployed)
	app := App{Name: name, Kind: "tenant", Tenant: "apps", Namespace: ns, Revision: a.file.SHA[:12], Resources: 3}
	status, ready := "running", true
	switch {
	case age < 6*time.Second:
		app.Sync, app.Health, app.Operation = "OutOfSync", "Missing", "Running"
		status, ready = "pending", false
	case age < 20*time.Second:
		app.Sync, app.Health, app.Operation = "Synced", "Progressing", "Running"
		app.Message = "Waiting for rollout to finish: 0 of 1 updated replicas are available..."
		status, ready = "starting", false
	default:
		app.Sync, app.Health, app.Operation = "Synced", "Healthy", "Succeeded"
	}
	if name == "dashboard" && a.deployed.Before(d.start) {
		app.Health, app.Message = "Degraded", "Deployment \"dashboard\" exceeded its progress deadline"
		status, ready = "crash", false
	}
	s.Apps = append(s.Apps, app)

	image := getStr(spec, "image", "")
	if c := getMap(spec, "chart"); image == "" && c != nil {
		image = getStr(c, "name", name) + ":" + getStr(c, "version", "latest") // its own chart
	}
	replicas := getNum(spec, "replicas", 1)
	res := getMap(getMap(spec, "resources"), "requests")
	cpu, mem := int64(15), int64(48*mi)
	if v := getStr(res, "cpu", ""); strings.HasSuffix(v, "m") {
		fmt.Sscanf(v, "%dm", &cpu)
	}
	if v := getStr(res, "memory", ""); v != "" {
		var n int64
		if _, err := fmt.Sscanf(v, "%dGi", &n); err == nil {
			mem = n * gi
		} else if _, err := fmt.Sscanf(v, "%dMi", &n); err == nil {
			mem = n * mi
		}
	}
	var memLimit int64
	if v := getStr(getMap(getMap(spec, "resources"), "limits"), "memory", ""); v != "" {
		var n int64
		if _, err := fmt.Sscanf(v, "%dGi", &n); err == nil {
			memLimit = n * gi
		} else if _, err := fmt.Sscanf(v, "%dMi", &n); err == nil {
			memLimit = n * mi
		}
	}
	for r := int64(0); r < replicas; r++ {
		p := Pod{
			Namespace: ns, App: name, Status: status, Image: image, CPU: cpu, Memory: mem, Created: a.deployed,
			Name: fmt.Sprintf("%s-%s-%s", name, suffix(name+a.file.SHA, 9), suffix(name+fmt.Sprint(r), 5)),
		}
		// Running near its requests; the limit (if any) is the app file's.
		used := mem * 3 / 4
		if name == "minecraft" {
			used = mem * 13 / 10 // a hungry one, close to its limit
		}
		p.Containers = []Container{{Name: name, Image: image, CPU: cpu * 2 / 3, Memory: used, CPURequest: cpu, MemoryRequest: mem, MemoryLimit: memLimit}}
		p.Ready = map[bool]string{true: "1/1", false: "0/1"}[ready]
		switch status {
		case "crash":
			p.Reason, p.Restarts = "CrashLoopBackOff", 7+int32(now.Sub(d.start).Minutes()/5)
		case "starting":
			p.Reason = "ContainerCreating"
		}
		addPod(p, int(hash(p.Name)%uint64(demoSchedulable)))
	}
	db := getMap(spec, "database")
	if db["enabled"] == true {
		inst := getNum(db, "instances", 1)
		for i := int64(1); i <= inst; i++ {
			p := Pod{
				Namespace: ns, App: name + "-postgres", Status: map[bool]string{true: "running", false: "pending"}[age > 6*time.Second],
				Ready: "1/1", Image: "ghcr.io/cloudnative-pg/postgresql:17.6", CPU: 12, Memory: 90 * mi, Created: a.deployed,
				Name: fmt.Sprintf("%s-postgres-%d", name, i),
			}
			addPod(p, int(hash(p.Name)%uint64(demoSchedulable)))
		}
		s.Volumes = append(s.Volumes, Volume{Namespace: ns, Name: name + "-postgres-1", Size: getStr(db, "size", "5Gi"), StorageClass: "longhorn", Phase: "Bound"})
		if bk := getMap(db, "backup"); bk["enabled"] != false {
			job := BackupJob{
				Controller: "cloudnative-pg", ControllerNamespace: "cnpg-system", Kind: "database", Namespace: ns, Name: name + "-postgres",
				Target: demoBucket, Path: "cnpg/" + name, Schedule: getStr(bk, "schedule", "0 30 2 * * *"), Retention: getStr(bk, "retention", "30d"), Continuous: true,
			}
			for i := int64(1); i <= getNum(db, "instances", 1); i++ {
				job.Pods = append(job.Pods, fmt.Sprintf("%s-postgres-%d", name, i))
			}
			if age > 20*time.Second {
				job.LastSuccess = demoLastRun(now, 2, 31)
			}
			s.Backups.Jobs = append(s.Backups.Jobs, job)
		}
	}
	vnames := make([]string, 0)
	for vname := range getMap(spec, "volumes") {
		vnames = append(vnames, vname)
	}
	sort.Strings(vnames)
	for _, vname := range vnames {
		vm, _ := getMap(spec, "volumes")[vname].(map[string]any)
		s.Volumes = append(s.Volumes, Volume{Namespace: ns, Name: name + "-" + vname, Size: getStr(vm, "size", "1Gi"), StorageClass: "longhorn", Phase: "Bound"})
		if b := vm["backup"]; b == true || (b != nil && b != false && fmt.Sprint(b) != "") {
			job := BackupJob{
				Controller: "longhorn", ControllerNamespace: "longhorn-system", Kind: "volume", Namespace: ns, Name: name + "-" + vname,
				Target: demoBucket, Path: "longhorn/", Schedule: "0 5 * * *", Retention: "7 backups", Via: "nightly-backups",
			}
			if g, ok := b.(string); ok && g != "backup" {
				job.Via = g
			}
			for _, p := range s.Pods {
				if p.Namespace == ns && p.App == name {
					job.Pods = append(job.Pods, p.Name)
				}
			}
			if age > 20*time.Second {
				job.LastSuccess = demoLastRun(now, 5, 3)
			}
			s.Backups.Jobs = append(s.Backups.Jobs, job)
		}
	}

	svc := Service{Namespace: ns, Name: name, Type: "ClusterIP", ClusterIP: fmt.Sprintf("10.43.%d.%d", hash(name)%250, hash(name+"ip")%250+2),
		Ports: []Port{{Name: "http", Port: 80, Target: "http", Protocol: "TCP"}}}
	var extra []Port
	if ports, ok := spec["ports"].([]any); ok {
		for _, x := range ports {
			pm, _ := x.(map[string]any)
			p := Port{Name: getStr(pm, "name", ""), Port: int32(getNum(pm, "servicePort", getNum(pm, "port", 0))), Target: getStr(pm, "name", ""), Protocol: getStr(pm, "protocol", "TCP")}
			svc.Ports = append(svc.Ports, p)
			extra = append(extra, p)
		}
	}
	s.Services = append(s.Services, svc)
	if lb := getMap(spec, "loadBalancer"); lb["enabled"] == true {
		want := map[string]bool{}
		if l, ok := lb["ports"].([]any); ok {
			for _, x := range l {
				want[fmt.Sprint(x)] = true
			}
		}
		lbs := Service{Namespace: ns, Name: name + "-lb", Type: "LoadBalancer", ClusterIP: svc.ClusterIP, Requested: getStr(lb, "address", ""), Pool: getStr(lb, "pool", "")}
		if want["http"] {
			lbs.Ports = append(lbs.Ports, Port{Name: "http", Port: int32(getNum(spec, "port", 8080)), Target: "http", Protocol: "TCP"})
		}
		for _, p := range extra {
			if len(want) == 0 || want[p.Name] {
				lbs.Ports = append(lbs.Ports, p)
			}
		}
		for i := range lbs.Ports {
			lbs.Ports[i].NodePort = 30000 + int32(hash(name+lbs.Ports[i].Name)%2767)
		}
		if age > 6*time.Second {
			addr := lbs.Requested
			if addr == "" {
				addr = d.lbs[name]
				if addr == "" {
					addr = d.freeAddress()
					d.lbs[name] = addr
				}
			}
			lbs.Addresses = []string{addr}
		}
		s.Services = append(s.Services, lbs)
	}

	host := getStr(spec, "hostname", "")
	if h := getStr(spec, "host", ""); host == "" && h != "" {
		host = h + "." + demoDomain
	}
	if host != "" {
		s.Ingresses = append(s.Ingresses, Ingress{
			Namespace: ns, Name: name, Hosts: []string{host}, TLS: true,
			LAN: getStr(spec, "exposure", "public") == "lan", SSO: getStr(spec, "sso", "none") == "proxy", Backends: []string{name},
		})
	}
}

func (d *Demo) freeAddress() string {
	used := map[string]bool{}
	for _, a := range d.lbs {
		used[a] = true
	}
	for _, a := range d.apps {
		if lb := getMap(a.spec, "loadBalancer"); lb["enabled"] == true {
			if addr := getStr(lb, "address", ""); addr != "" {
				used[addr] = true
			}
		}
	}
	ip := net.ParseIP("192.0.2.201").To4()
	for i := 0; i < 49; i++ {
		c := net.IPv4(ip[0], ip[1], ip[2], ip[3]+byte(i)).String()
		if !used[c] {
			return c
		}
	}
	return ""
}

func (d *Demo) events(now time.Time) []Event {
	ev := []Event{
		{Time: now.Add(-14 * time.Second), Type: "Warning", Namespace: "dashboard", Object: "Pod/dashboard", Reason: "BackOff", Message: "Back-off restarting failed container dashboard in pod dashboard", Count: 7},
		{Time: now.Add(-2 * time.Minute), Type: "Normal", Namespace: "argocd", Object: "Application/kube-prometheus-stack", Reason: "ResourceUpdated", Message: "Updated health status: Progressing -> Healthy", Count: 1},
		{Time: now.Add(-6 * time.Minute), Type: "Normal", Namespace: "longhorn-system", Object: "Volume/pvc-reader-postgres-1", Reason: "Backup", Message: "Snapshot backup completed to s3://example-backups", Count: 1},
		{Time: now.Add(-11 * time.Minute), Type: "Normal", Namespace: "cert-manager", Object: "Certificate/grafana-tls", Reason: "Issuing", Message: "The certificate has been successfully issued", Count: 1},
		{Time: now.Add(-23 * time.Minute), Type: "Normal", Namespace: "kured", Object: "Node/pi-02", Reason: "Reboot", Message: "Node pi-02 rebooted after kernel update, uncordoned", Count: 1},
		{Time: now.Add(-41 * time.Minute), Type: "Normal", Namespace: "reader", Object: "Cluster/reader-postgres", Reason: "WALArchive", Message: "WAL archiving working, last archived 000000010000000000000042", Count: 3},
	}
	for name, a := range d.apps {
		age := now.Sub(a.deployed)
		if age < 2*time.Minute {
			ev = append(ev,
				Event{Time: a.deployed.Add(2 * time.Second), Type: "Normal", Namespace: "argocd", Object: "Application/" + name, Reason: "OperationStarted", Message: "Initiated automated sync to " + a.file.SHA[:7], Count: 1},
			)
			if age > 6*time.Second {
				ev = append(ev, Event{Time: a.deployed.Add(6 * time.Second), Type: "Normal", Namespace: getStr(a.spec, "namespace", name), Object: "Pod/" + name, Reason: "Pulling", Message: "Pulling image \"" + getStr(a.spec, "image", "") + "\"", Count: 1})
			}
			if age > 20*time.Second {
				ev = append(ev, Event{Time: a.deployed.Add(20 * time.Second), Type: "Normal", Namespace: getStr(a.spec, "namespace", name), Object: "Pod/" + name, Reason: "Started", Message: "Started container " + name, Count: 1})
			}
		}
	}
	sort.Slice(ev, func(i, j int) bool { return ev[i].Time.After(ev[j].Time) })
	return ev
}

const demoBucket = "example-backups"

// demoLastRun is the last time a daily job at hh:mm (UTC) finished.
func demoLastRun(now time.Time, hh, mm int) *time.Time {
	now = now.UTC()
	t := time.Date(now.Year(), now.Month(), now.Day(), hh, mm, 0, 0, time.UTC)
	if t.After(now) {
		t = t.Add(-24 * time.Hour)
	}
	return &t
}

// demoPlatformBackups: the bucket, and what the platform backs up to it
// (Vault's snapshots, Pocket ID's volume).
func demoPlatformBackups(s *Snapshot, now time.Time) *Backups {
	b := &Backups{
		Targets: []BackupTarget{{ID: demoBucket, Provider: "Cloudflare R2", Endpoint: "https://0123456789abcdef.r2.cloudflarestorage.com", Bucket: demoBucket}},
	}
	vault := BackupJob{
		Controller: "cronjob", ControllerNamespace: "vault", Kind: "snapshot", Namespace: "vault", Name: "vault-snapshot",
		Target: demoBucket, Path: "vault/", Schedule: "30 4 * * *", Retention: "newest 30", LastSuccess: demoLastRun(now, 4, 31),
	}
	pocket := BackupJob{
		Controller: "longhorn", ControllerNamespace: "longhorn-system", Kind: "volume", Namespace: "pocket-id", Name: "pocket-id-data",
		Target: demoBucket, Path: "longhorn/", Schedule: "0 5 * * *", Retention: "7 backups", Via: "nightly-backups", LastSuccess: demoLastRun(now, 5, 1),
	}
	for _, p := range s.Pods {
		if p.Namespace == "vault" && p.App == "vault" {
			vault.Pods = append(vault.Pods, p.Name)
		}
		if p.Namespace == "pocket-id" && !p.PerNode {
			pocket.Pods = append(pocket.Pods, p.Name)
		}
	}
	b.Jobs = []BackupJob{pocket, vault}
	return b
}

// demoProviders: what the demo's controllers talk to outside the cluster.
func demoProviders(s *Snapshot) []Provider {
	pods := func(ns, app string) []string {
		var out []string
		for _, p := range s.Pods {
			if p.Namespace == ns && p.App == app {
				out = append(out, p.Name)
			}
		}
		return out
	}
	cm := pods("cert-manager", "cert-manager")
	return []Provider{
		{ID: "cloudflare", Name: "Cloudflare", Links: []ProviderLink{
			{Namespace: "cert-manager", Controller: "cert-manager", Pods: cm, Service: "DNS", What: "DNS-01 challenges (letsencrypt-dns01)", Ready: true},
			{Namespace: "external-dns", Controller: "external-dns", Pods: pods("external-dns", "external-dns"), Service: "DNS", What: "DNS records for " + demoDomain, Ready: true},
		}},
		{ID: "letsencrypt", Name: "Let's Encrypt", Links: []ProviderLink{
			{Namespace: "cert-manager", Controller: "cert-manager", Pods: cm, Service: "ACME", What: "certificates (letsencrypt-dns01); certificates (letsencrypt-prod)", Ready: true},
		}},
	}
}

// demoDatastore: k3s on a Patroni cluster of three hosts (k3s-patroni), one
// replica a little behind.
func demoDatastore() *Datastore {
	lag := func(n int64) *int64 { return &n }
	return &Datastore{Name: "k3s-datastore", Members: []DatastoreMember{
		{Name: "db-a", Address: "192.0.2.31", Role: "leader", State: "running", Timeline: 4},
		{Name: "db-b", Address: "192.0.2.32", Role: "sync_standby", State: "streaming", Timeline: 4, Lag: lag(0)},
		{Name: "db-c", Address: "192.0.2.33", Role: "replica", State: "streaming", Timeline: 4, Lag: lag(16384)},
	}}
}
