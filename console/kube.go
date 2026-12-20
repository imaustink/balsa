package main

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

var (
	gvrApplication = schema.GroupVersionResource{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"}
	gvrPool        = schema.GroupVersionResource{Group: "metallb.io", Version: "v1beta1", Resource: "ipaddresspools"}
)

// Kube reads the cluster. It only ever lists and gets: the console changes
// nothing in the cluster directly, everything goes through git.
type Kube struct {
	cs kubernetes.Interface
	// raw GETs an API path (metrics-server's lists, which have no typed
	// client here).
	raw     func(ctx context.Context, path string) ([]byte, error)
	dyn     dynamic.Interface
	argoNS  string
	version string
	traffic trafficMeter
	reboots rebootMeter
	// Where reboots and shutdowns run (node actions).
	host hostJob
	// Where the router's port forwards are kept, if they are: a resource
	// (group/version/resource) of an operator that manages the router.
	forwards, controller *schema.GroupVersionResource
	// The router's firewall, the same way: policies, zones and networks.
	policies, zones, networks *schema.GroupVersionResource
	// The cluster's backup bucket (backups.s3).
	backupCfg BackupConfig
	// The LAN's devices (BALSA_NETWORK_DEVICES), how nodes are powered
	// (BALSA_POWER), and this console's image, for the Wake-on-LAN Job
	// (BALSA_SELF_IMAGE; empty: no Wake-on-LAN).
	devices   *schema.GroupVersionResource
	power     *PowerConfig
	selfImage string
	// Fetches each site now and then. Nil: off.
	sites *siteChecker
	// Where the datastore's hosts are listed (BALSA_DATASTORE). Nil: not
	// shown.
	datastoreSrc *datastoreSource
}

// parseGVR reads "group/version/resource" ("v1/resource" for the core group).
func parseGVR(s string) (*schema.GroupVersionResource, error) {
	if s == "" {
		return nil, nil
	}
	parts := strings.Split(s, "/")
	switch len(parts) {
	case 2:
		return &schema.GroupVersionResource{Version: parts[0], Resource: parts[1]}, nil
	case 3:
		return &schema.GroupVersionResource{Group: parts[0], Version: parts[1], Resource: parts[2]}, nil
	}
	return nil, fmt.Errorf("%q: want group/version/resource", s)
}

func newKube(kubeconfig, argoNS string) (*Kube, error) {
	cfg, err := rest.InClusterConfig()
	if err != nil {
		rules := clientcmd.NewDefaultClientConfigLoadingRules()
		if kubeconfig != "" {
			rules.ExplicitPath = kubeconfig
		}
		cfg, err = clientcmd.NewNonInteractiveDeferredLoadingClientConfig(rules, &clientcmd.ConfigOverrides{}).ClientConfig()
		if err != nil {
			return nil, fmt.Errorf("no in-cluster config and no kubeconfig: %w", err)
		}
	}
	cfg.UserAgent = "balsa-console"
	cfg.QPS, cfg.Burst = 20, 40
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	k := &Kube{cs: cs, dyn: dyn, argoNS: argoNS, power: &PowerConfig{}, raw: func(ctx context.Context, path string) ([]byte, error) {
		return cs.RESTClient().Get().AbsPath(path).DoRaw(ctx)
	}}
	if v, err := cs.Discovery().ServerVersion(); err == nil {
		k.version = v.GitVersion
	}
	return k, nil
}

// Snapshot lists everything at once. Optional parts (metrics, Argo CD,
// MetalLB, events) that fail become warnings instead of errors.
func (k *Kube) Snapshot(ctx context.Context) (*Snapshot, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		warnings []string
		fatal    error

		nodes   *corev1.NodeList
		pods    *corev1.PodList
		svcs    *corev1.ServiceList
		pvcs    *corev1.PersistentVolumeClaimList
		events  *corev1.EventList
		ings    []Ingress
		apps    []App
		pools   []Pool
		router  *Router
		network *LAN
		records []DNSRecord
		plans   []unstructured.Unstructured
		store   *Datastore
		tunnels []unstructured.Unstructured
		nodeUse map[string][2]int64
		podUse  map[string]map[string][2]int64
	)
	run := func(name string, required bool, f func() error) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := f(); err != nil {
				mu.Lock()
				defer mu.Unlock()
				if required && fatal == nil {
					fatal = fmt.Errorf("%s: %w", name, err)
				} else if !required {
					warnings = append(warnings, fmt.Sprintf("%s: %v", name, err))
				}
			}
		}()
	}
	all := metav1.ListOptions{}
	run("nodes", true, func() (err error) { nodes, err = k.cs.CoreV1().Nodes().List(ctx, all); return })
	run("pods", true, func() (err error) { pods, err = k.cs.CoreV1().Pods("").List(ctx, all); return })
	run("services", true, func() (err error) { svcs, err = k.cs.CoreV1().Services("").List(ctx, all); return })
	run("volumes", false, func() (err error) { pvcs, err = k.cs.CoreV1().PersistentVolumeClaims("").List(ctx, all); return })
	run("events", false, func() (err error) {
		events, err = k.cs.CoreV1().Events("").List(ctx, metav1.ListOptions{Limit: 500})
		return
	})
	run("ingresses", false, func() (err error) { ings, err = k.ingresses(ctx); return })
	run("argocd", false, func() (err error) { apps, err = k.applications(ctx); return })
	run("metallb", false, func() (err error) { pools, err = k.pools(ctx); return })
	run("metrics", false, func() (err error) { nodeUse, podUse, err = k.metrics(ctx); return })
	run("router", false, func() (err error) { router, err = k.router(ctx); return })
	run("records", false, func() (err error) { records, err = k.records(ctx); return })
	run("network", false, func() (err error) { network, err = k.network(ctx); return })
	run("upgrades", false, func() (err error) { plans, err = k.upgrades(ctx); return })
	run("datastore", false, func() (err error) { store, err = k.datastore(ctx); return })
	run("vpn", false, func() (err error) { tunnels, err = k.tunnels(ctx); return })
	wg.Wait()
	if fatal != nil {
		return nil, fatal
	}

	s := &Snapshot{
		Time:      time.Now().UTC(),
		Cluster:   Cluster{Version: k.version},
		Apps:      apps,
		Ingresses: ings,
		Pools:     pools,
		Router:    router,
		Network:   network,
		Records:   records,
		Datastore: store,
		Warnings:  warnings,
	}
	for _, n := range nodes.Items {
		s.Nodes = append(s.Nodes, toNode(&n, nodeUse))
	}
	s.Upgrades = applyUpgrades(plans, nodes.Items, s.Nodes)
	applyVPN(tunnels, nodes.Items, s.Nodes)
	applyMACs(nodes.Items, s.Nodes)
	applyPower(s, k.power, k.selfImage != "")
	applyLAN(s)
	if k.sites != nil {
		k.sites.want(siteTargets(ings))
		s.Sites = k.sites.read()
	}
	if need, err := k.reboots.read(ctx, pods.Items); err != nil {
		s.Warnings = append(s.Warnings, "reboots: "+err.Error())
	} else if need != nil {
		for i := range s.Nodes {
			if v, ok := need[s.Nodes[i].Name]; ok {
				s.Nodes[i].RebootRequired = &v
			}
		}
	}
	for _, p := range pods.Items {
		s.Pods = append(s.Pods, toPod(&p, podUse))
	}
	for _, sv := range svcs.Items {
		s.Services = append(s.Services, toService(&sv, pods.Items))
	}
	if t, err := k.traffic.read(ctx, pods.Items, s.Services); err != nil {
		s.Warnings = append(s.Warnings, "traffic: "+err.Error())
	} else {
		s.Traffic = t
	}
	if pvcs != nil {
		for _, c := range pvcs.Items {
			v := Volume{Namespace: c.Namespace, Name: c.Name, Phase: string(c.Status.Phase)}
			if q, ok := c.Status.Capacity[corev1.ResourceStorage]; ok {
				v.Size = q.String()
			} else if q, ok := c.Spec.Resources.Requests[corev1.ResourceStorage]; ok {
				v.Size = q.String()
			}
			if c.Spec.StorageClassName != nil {
				v.StorageClass = *c.Spec.StorageClassName
			}
			s.Volumes = append(s.Volumes, v)
		}
	}
	if events != nil {
		s.Events = toEvents(events.Items, 40)
	}
	// After the rest: it matches what's backed up to the pods.
	b, err := k.backups(ctx, pods.Items)
	if err != nil {
		s.Warnings = append(s.Warnings, "backups: "+err.Error())
	}
	s.Backups = b
	prov, err := k.providers(ctx, pods.Items)
	if err != nil {
		s.Warnings = append(s.Warnings, "providers: "+err.Error())
	}
	s.Providers = prov
	sort.Slice(s.Nodes, func(i, j int) bool { return s.Nodes[i].Name < s.Nodes[j].Name })
	sort.Slice(s.Apps, func(i, j int) bool { return s.Apps[i].Name < s.Apps[j].Name })
	return s, nil
}

func toNode(n *corev1.Node, use map[string][2]int64) Node {
	out := Node{
		Name:          n.Name,
		Unschedulable: n.Spec.Unschedulable,
		Arch:          n.Status.NodeInfo.Architecture,
		OS:            n.Status.NodeInfo.OSImage,
		Kernel:        n.Status.NodeInfo.KernelVersion,
		Kubelet:       n.Status.NodeInfo.KubeletVersion,
		Created:       n.CreationTimestamp.Time,
		CPU:           Resource{Capacity: n.Status.Allocatable.Cpu().MilliValue(), Used: -1},
		Memory:        Resource{Capacity: n.Status.Allocatable.Memory().Value(), Used: -1},
		PodCapacity:   n.Status.Allocatable.Pods().Value(),
	}
	for l := range n.Labels {
		if r, ok := strings.CutPrefix(l, "node-role.kubernetes.io/"); ok && r != "" {
			out.Roles = append(out.Roles, r)
		}
	}
	sort.Strings(out.Roles)
	for _, t := range n.Spec.Taints {
		out.Taints = append(out.Taints, Taint{Key: t.Key, Value: t.Value, Effect: string(t.Effect)})
	}
	for _, c := range n.Status.Conditions {
		if c.Type == corev1.NodeReady {
			out.Ready = c.Status == corev1.ConditionTrue
		}
	}
	for _, a := range n.Status.Addresses {
		if a.Type == corev1.NodeInternalIP && out.IP == "" {
			out.IP = a.Address
		}
	}
	if u, ok := use[n.Name]; ok {
		out.CPU.Used, out.Memory.Used = u[0], u[1]
	}
	return out
}

func podApp(p *corev1.Pod) string {
	for _, l := range []string{"app.kubernetes.io/instance", "app.kubernetes.io/name", "app", "k8s-app"} {
		if v := p.Labels[l]; v != "" {
			return v
		}
	}
	if len(p.OwnerReferences) > 0 {
		o := p.OwnerReferences[0]
		if o.Kind == "ReplicaSet" {
			if i := strings.LastIndex(o.Name, "-"); i > 0 {
				return o.Name[:i]
			}
		}
		return o.Name
	}
	return p.Name
}

func toPod(p *corev1.Pod, use map[string]map[string][2]int64) Pod {
	out := Pod{
		Namespace: p.Namespace,
		Name:      p.Name,
		App:       podApp(p),
		Node:      p.Spec.NodeName,
		Created:   p.CreationTimestamp.Time,
		CPU:       -1,
		Memory:    -1,
	}
	if len(p.Spec.Containers) > 0 {
		out.Image = p.Spec.Containers[0].Image
	}
	for _, o := range p.OwnerReferences {
		// A DaemonSet's pod, a static pod's mirror (owned by its Node), or
		// Longhorn's instance manager (one per node, placed by Longhorn).
		if o.Controller != nil && *o.Controller && (o.Kind == "DaemonSet" || o.Kind == "Node" || o.Kind == "InstanceManager") {
			out.PerNode = true
		}
	}
	out.Containers = containers(p, use[p.Namespace+"/"+p.Name])
	for _, v := range p.Spec.Volumes {
		switch {
		case v.PersistentVolumeClaim != nil:
			out.Volumes = append(out.Volumes, v.PersistentVolumeClaim.ClaimName)
		case v.Ephemeral != nil: // a generic ephemeral volume: a claim named for the pod
			out.Volumes = append(out.Volumes, p.Name+"-"+v.Name)
		}
	}
	ready, total := 0, len(p.Spec.Containers)
	var waiting string
	for _, c := range p.Status.ContainerStatuses {
		if c.Ready {
			ready++
		}
		out.Restarts += c.RestartCount
		if c.State.Waiting != nil && c.State.Waiting.Reason != "" && c.State.Waiting.Reason != "ContainerCreating" {
			waiting = c.State.Waiting.Reason
		}
		if c.State.Terminated != nil && c.State.Terminated.Reason == "Error" && waiting == "" {
			waiting = "Error"
		}
	}
	out.Ready = fmt.Sprintf("%d/%d", ready, total)
	switch {
	case p.DeletionTimestamp != nil:
		out.Status = "terminating"
	case p.Status.Phase == corev1.PodSucceeded:
		out.Status = "completed"
	case p.Status.Phase == corev1.PodFailed:
		out.Status, out.Reason = "error", p.Status.Reason
	case waiting == "CrashLoopBackOff" || waiting == "Error":
		out.Status, out.Reason = "crash", waiting
	case strings.Contains(waiting, "Image") || waiting == "CreateContainerConfigError":
		out.Status, out.Reason = "error", waiting
	case p.Status.Phase == corev1.PodPending:
		out.Status = "pending"
		for _, c := range p.Status.Conditions {
			if c.Type == corev1.PodScheduled && c.Status == corev1.ConditionFalse {
				out.Reason = c.Reason
			}
		}
	case ready < total:
		out.Status = "starting"
	default:
		out.Status = "running"
	}
	if u, ok := use[p.Namespace+"/"+p.Name]; ok {
		out.CPU, out.Memory = 0, 0
		for _, c := range u {
			out.CPU += c[0]
			out.Memory += c[1]
		}
	}
	return out
}

// containers lists a pod's app containers and its sidecars (init
// containers with restartPolicy Always), with their usage, requests and
// limits.
func containers(p *corev1.Pod, use map[string][2]int64) []Container {
	status := map[string]corev1.ContainerStatus{}
	for _, c := range append(append([]corev1.ContainerStatus{}, p.Status.InitContainerStatuses...), p.Status.ContainerStatuses...) {
		status[c.Name] = c
	}
	var out []Container
	add := func(c corev1.Container, sidecar bool) {
		ct := Container{
			Name: c.Name, Image: c.Image, Sidecar: sidecar, CPU: -1, Memory: -1, State: "waiting",
			CPURequest:    c.Resources.Requests.Cpu().MilliValue(),
			CPULimit:      c.Resources.Limits.Cpu().MilliValue(),
			MemoryRequest: c.Resources.Requests.Memory().Value(),
			MemoryLimit:   c.Resources.Limits.Memory().Value(),
		}
		if st, ok := status[c.Name]; ok {
			ct.Ready, ct.Restarts = st.Ready, st.RestartCount
			switch {
			case st.State.Running != nil:
				ct.State = "running"
			case st.State.Terminated != nil:
				ct.State, ct.Reason = "terminated", st.State.Terminated.Reason
			case st.State.Waiting != nil:
				ct.Reason = st.State.Waiting.Reason
			}
		}
		if u, ok := use[c.Name]; ok {
			ct.CPU, ct.Memory = u[0], u[1]
		}
		out = append(out, ct)
	}
	for _, c := range p.Spec.InitContainers {
		if c.RestartPolicy != nil && *c.RestartPolicy == corev1.ContainerRestartPolicyAlways {
			add(c, true)
		}
	}
	for _, c := range p.Spec.Containers {
		add(c, false)
	}
	return out
}

func toService(s *corev1.Service, pods []corev1.Pod) Service {
	out := Service{
		Namespace: s.Namespace,
		Name:      s.Name,
		Type:      string(s.Spec.Type),
		ClusterIP: s.Spec.ClusterIP,
		Requested: firstNonEmpty(s.Annotations["metallb.io/loadBalancerIPs"], s.Annotations["metallb.universe.tf/loadBalancerIPs"], s.Spec.LoadBalancerIP),
		Pool:      firstNonEmpty(s.Annotations["metallb.io/address-pool"], s.Annotations["metallb.universe.tf/address-pool"]),
	}
	for _, i := range s.Status.LoadBalancer.Ingress {
		if i.IP != "" {
			out.Addresses = append(out.Addresses, i.IP)
		} else if i.Hostname != "" {
			out.Addresses = append(out.Addresses, i.Hostname)
		}
	}
	if len(s.Spec.Selector) > 0 {
		sel := labels.SelectorFromSet(s.Spec.Selector)
		for _, p := range pods {
			if p.Namespace == s.Namespace && p.Status.Phase != corev1.PodSucceeded && sel.Matches(labels.Set(p.Labels)) {
				out.Pods = append(out.Pods, p.Name)
			}
		}
	}
	for _, p := range s.Spec.Ports {
		out.Ports = append(out.Ports, Port{
			Name: p.Name, Port: p.Port, Target: p.TargetPort.String(),
			Protocol: string(p.Protocol), NodePort: p.NodePort,
		})
	}
	return out
}

func toEvents(items []corev1.Event, max int) []Event {
	var out []Event
	for _, e := range items {
		t := e.LastTimestamp.Time
		if t.IsZero() {
			t = e.EventTime.Time
		}
		if t.IsZero() {
			t = e.CreationTimestamp.Time
		}
		out = append(out, Event{
			Time: t, Type: e.Type, Namespace: e.Namespace,
			Object: e.InvolvedObject.Kind + "/" + e.InvolvedObject.Name,
			Reason: e.Reason, Message: e.Message, Count: e.Count,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Time.After(out[j].Time) })
	if len(out) > max {
		out = out[:max]
	}
	return out
}

func (k *Kube) ingresses(ctx context.Context) ([]Ingress, error) {
	list, err := k.cs.NetworkingV1().Ingresses("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	var out []Ingress
	for _, i := range list.Items {
		mw := i.Annotations["traefik.ingress.kubernetes.io/router.middlewares"]
		in := Ingress{
			Namespace: i.Namespace, Name: i.Name, TLS: len(i.Spec.TLS) > 0,
			LAN: strings.Contains(mw, "lan-only"), SSO: strings.Contains(mw, "forward-auth"),
			check: i.Annotations[annCheck], checkPath: i.Annotations[annCheckPath],
		}
		seen := map[string]bool{}
		for _, r := range i.Spec.Rules {
			if r.Host != "" {
				in.Hosts = append(in.Hosts, r.Host)
			}
			if r.HTTP == nil {
				continue
			}
			for _, p := range r.HTTP.Paths {
				if p.Backend.Service != nil && !seen[p.Backend.Service.Name] {
					seen[p.Backend.Service.Name] = true
					in.Backends = append(in.Backends, p.Backend.Service.Name)
				}
			}
		}
		out = append(out, in)
	}
	return out, nil
}

func (k *Kube) applications(ctx context.Context) ([]App, error) {
	list, err := k.dyn.Resource(gvrApplication).Namespace(k.argoNS).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	var out []App
	for _, u := range list.Items {
		o := u.Object
		a := App{
			Name:      u.GetName(),
			Namespace: str(o, "spec", "destination", "namespace"),
			Sync:      firstNonEmpty(str(o, "status", "sync", "status"), "Unknown"),
			Health:    firstNonEmpty(str(o, "status", "health", "status"), "Unknown"),
			Message:   firstNonEmpty(str(o, "status", "health", "message"), str(o, "status", "operationState", "message")),
			Revision:  str(o, "status", "sync", "revision"),
			Operation: str(o, "status", "operationState", "phase"),
			Component: u.GetLabels()["balsa/component"],
			Tenant:    u.GetLabels()["balsa/tenant"],
		}
		if a.Revision == "" {
			if revs, ok, _ := unstructured.NestedStringSlice(o, "status", "sync", "revisions"); ok && len(revs) > 0 {
				a.Revision = revs[0]
			}
		}
		if res, ok, _ := unstructured.NestedSlice(o, "status", "resources"); ok {
			a.Resources = len(res)
		}
		switch {
		case a.Tenant != "":
			a.Kind = "tenant"
		case a.Component != "":
			a.Kind = "platform"
		case a.Name == "balsa":
			a.Kind = "root"
		default:
			a.Kind = "other"
		}
		out = append(out, a)
	}
	return out, nil
}

func (k *Kube) pools(ctx context.Context) ([]Pool, error) {
	list, err := k.dyn.Resource(gvrPool).Namespace("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	var out []Pool
	for _, u := range list.Items {
		addrs, _, _ := unstructured.NestedStringSlice(u.Object, "spec", "addresses")
		auto, found, _ := unstructured.NestedBool(u.Object, "spec", "autoAssign")
		out = append(out, Pool{Name: u.GetName(), Addresses: addrs, AutoAssign: auto || !found})
	}
	return out, nil
}

// metrics reads metrics-server (bundled with k3s) through the raw API, to
// avoid a dependency for two small lists.
func (k *Kube) metrics(ctx context.Context) (nodes map[string][2]int64, pods map[string]map[string][2]int64, err error) {
	type usage struct {
		CPU    string `json:"cpu"`
		Memory string `json:"memory"`
	}
	var nl struct {
		Items []struct {
			Metadata metav1.ObjectMeta `json:"metadata"`
			Usage    usage             `json:"usage"`
		} `json:"items"`
	}
	var pl struct {
		Items []struct {
			Metadata   metav1.ObjectMeta `json:"metadata"`
			Containers []struct {
				Name  string `json:"name"`
				Usage usage  `json:"usage"`
			} `json:"containers"`
		} `json:"items"`
	}
	raw, err := k.raw(ctx, "/apis/metrics.k8s.io/v1beta1/nodes")
	if err != nil {
		return nil, nil, err
	}
	if err := json.Unmarshal(raw, &nl); err != nil {
		return nil, nil, err
	}
	raw, err = k.raw(ctx, "/apis/metrics.k8s.io/v1beta1/pods")
	if err != nil {
		return nil, nil, err
	}
	if err := json.Unmarshal(raw, &pl); err != nil {
		return nil, nil, err
	}
	q := func(s string, milli bool) int64 {
		v, err := resource.ParseQuantity(s)
		if err != nil {
			return 0
		}
		if milli {
			return v.MilliValue()
		}
		return v.Value()
	}
	nodes, pods = map[string][2]int64{}, map[string]map[string][2]int64{}
	for _, n := range nl.Items {
		nodes[n.Metadata.Name] = [2]int64{q(n.Usage.CPU, true), q(n.Usage.Memory, false)}
	}
	for _, p := range pl.Items {
		cs := map[string][2]int64{}
		for _, ct := range p.Containers {
			cs[ct.Name] = [2]int64{q(ct.Usage.CPU, true), q(ct.Usage.Memory, false)}
		}
		pods[p.Metadata.Namespace+"/"+p.Metadata.Name] = cs
	}
	return nodes, pods, nil
}

// router reads the router's port forwards, when an operator keeps them in
// the cluster (BALSA_ROUTER_FORWARDS), and the router they're applied to
// (BALSA_ROUTER). Each forward has spec.name, protocol, wanPort, forwardIP,
// forwardPort and enabled, and a Ready condition; the router has spec.url
// and status.version.
func (k *Kube) router(ctx context.Context) (*Router, error) {
	if k.forwards == nil && k.policies == nil {
		return nil, nil
	}
	list := &unstructured.UnstructuredList{}
	if k.forwards != nil {
		l, err := k.dyn.Resource(*k.forwards).Namespace("").List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		list = l
	}
	r := &Router{Name: "router", Forwards: []Forward{}}
	if k.policies != nil {
		fw, err := k.firewall(ctx)
		if err != nil {
			return nil, fmt.Errorf("firewall: %w", err)
		}
		r.Firewall = fw
	}
	if k.controller == nil {
		// nothing more to know
	} else if cl, err := k.dyn.Resource(*k.controller).Namespace("").List(ctx, metav1.ListOptions{}); err == nil && len(cl.Items) > 0 {
		c := cl.Items[0].Object
		r.Name = cl.Items[0].GetName()
		r.Address = str(c, "spec", "url")
		r.Version = str(c, "status", "version")
		r.Ready = ready(c)
	}
	sort.Slice(list.Items, func(i, j int) bool { return list.Items[i].GetName() < list.Items[j].GetName() })
	for _, u := range list.Items {
		o := u.Object
		if r.Template == nil {
			r.Template = forwardTemplate(&u)
		}
		f := Forward{
			ID:          u.GetName(),
			Namespace:   u.GetNamespace(),
			Name:        firstNonEmpty(str(o, "spec", "name"), u.GetName()),
			Protocol:    firstNonEmpty(str(o, "spec", "protocol"), "tcp_udp"),
			WANPort:     fmt.Sprint(firstNonNil(o, "spec", "wanPort")),
			ForwardIP:   str(o, "spec", "forwardIP"),
			ForwardPort: fmt.Sprint(firstNonNil(o, "spec", "forwardPort")),
			Ready:       ready(o),
		}
		if f.ForwardPort == "" || f.ForwardPort == f.WANPort {
			f.ForwardPort = ""
		}
		enabled, found, _ := unstructured.NestedBool(o, "spec", "enabled")
		f.Enabled = enabled || !found
		if !f.Ready {
			f.Message = condition(o, "Ready")
		}
		r.Forwards = append(r.Forwards, f)
	}
	port := func(f Forward) int { n, _ := strconv.Atoi(strings.SplitN(f.WANPort, "-", 2)[0]); return n }
	sort.Slice(r.Forwards, func(i, j int) bool { return port(r.Forwards[i]) < port(r.Forwards[j]) })
	return r, nil
}

// perForward are the spec fields that belong to one forward. The rest (which
// router, which WAN interface, how it's managed) a new forward copies from
// an existing one. `fields`, `secretFields`: raw settings of one object.
var perForward = []string{"name", "protocol", "wanPort", "forwardIP", "forwardPort", "enabled", "log", "fields", "secretFields"}

func forwardTemplate(u *unstructured.Unstructured) *ForwardTemplate { return template(u, perForward) }

// firstNonNil is a field that may be a string or a number, or "".
func firstNonNil(o map[string]any, path ...string) any {
	v, ok, _ := unstructured.NestedFieldNoCopy(o, path...)
	if !ok || v == nil {
		return ""
	}
	if f, ok := v.(float64); ok {
		return int64(f)
	}
	return v
}

func ready(o map[string]any) bool {
	conds, _, _ := unstructured.NestedSlice(o, "status", "conditions")
	for _, c := range conds {
		if m, ok := c.(map[string]any); ok && m["type"] == "Ready" {
			return m["status"] == "True"
		}
	}
	return false
}

func condition(o map[string]any, t string) string {
	conds, _, _ := unstructured.NestedSlice(o, "status", "conditions")
	for _, c := range conds {
		if m, ok := c.(map[string]any); ok && m["type"] == t {
			msg, _ := m["message"].(string)
			return msg
		}
	}
	return ""
}

func str(o map[string]any, path ...string) string {
	s, _, _ := unstructured.NestedString(o, path...)
	return s
}

func firstNonEmpty(s ...string) string {
	for _, v := range s {
		if v != "" {
			return v
		}
	}
	return ""
}
