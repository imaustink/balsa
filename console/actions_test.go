package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func testNode(name string, lbls map[string]string) *corev1.Node {
	return &corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: name, Labels: lbls, UID: types.UID("uid-" + name)}}
}

func testPlan(name, image, hash string, selector map[string]any, applying ...string) *unstructured.Unstructured {
	status := map[string]any{"latestHash": hash, "latestVersion": "noble"}
	if len(applying) > 0 {
		a := []any{}
		for _, n := range applying {
			a = append(a, n)
		}
		status["applying"] = a
	}
	return obj("upgrade.cattle.io/v1", "Plan", "system-upgrade", name, map[string]any{
		"spec":   map[string]any{"nodeSelector": selector, "upgrade": map[string]any{"image": image}, "version": "noble", "cordon": true},
		"status": status,
	})
}

func TestApplyUpgrades(t *testing.T) {
	arm := map[string]any{"matchExpressions": []any{map[string]any{"key": "kubernetes.io/arch", "operator": "In", "values": []any{"arm64"}}}}
	plans := []unstructured.Unstructured{
		*testPlan("nodes-os", "ubuntu", "h2", arm, "b"),
		*testPlan("server-plan", "rancher/k3s-upgrade", "k1", map[string]any{"matchLabels": map[string]any{"cp": "true"}}),
	}
	nodes := []corev1.Node{
		*testNode("a", map[string]string{"kubernetes.io/arch": "arm64", "cp": "true", planLabel + "nodes-os": "h2", planLabel + "server-plan": "k1"}),
		*testNode("b", map[string]string{"kubernetes.io/arch": "arm64", planLabel + "nodes-os": "h1"}),
		*testNode("c", map[string]string{"kubernetes.io/arch": "arm64", planLabel + "nodes-os": "h1"}),
		*testNode("d", map[string]string{"kubernetes.io/arch": "amd64"}),
	}
	out := []Node{{Name: "a"}, {Name: "b"}, {Name: "c"}, {Name: "d"}}
	u := applyUpgrades(plans, nodes, out)
	if u == nil || len(u.Plans) != 2 {
		t.Fatalf("plans: %+v", u)
	}
	os := u.Plans[0]
	if os.Name != "nodes-os" || os.Kind != "os" || !os.Rollable || os.Current != 1 || len(os.Nodes) != 3 || strings.Join(os.Applying, ",") != "b" || !os.Cordon {
		t.Fatalf("nodes-os: %+v", os)
	}
	if k := u.Plans[1]; k.Kind != "k3s" || k.Rollable || k.Current != 1 || len(k.Nodes) != 1 {
		t.Fatalf("server-plan: %+v", k)
	}
	states := func(n Node) string {
		var s []string
		for _, x := range n.Upgrades {
			s = append(s, x.Plan+"="+x.State)
		}
		return strings.Join(s, " ")
	}
	for i, want := range []string{"nodes-os=current server-plan=current", "nodes-os=applying", "nodes-os=pending", ""} {
		if got := states(out[i]); got != want {
			t.Errorf("%s: %q, want %q", out[i].Name, got, want)
		}
	}
	if applyUpgrades(nil, nodes, out) != nil {
		t.Error("no plans: nil")
	}
}

func TestParseKured(t *testing.T) {
	got, err := parseKured(strings.NewReader(`# HELP kured_reboot_required OS requires reboot due to software updates.
# TYPE kured_reboot_required gauge
kured_reboot_required{node="node-a"} 1
kured_reboot_required{node="node-b",x="y"} 0
go_goroutines 12
`))
	if err != nil || len(got) != 2 || !got["node-a"] || got["node-b"] {
		t.Fatalf("%v %v", got, err)
	}
}

func TestKuredURLs(t *testing.T) {
	pods := []corev1.Pod{
		{ObjectMeta: metav1.ObjectMeta{Name: "k1", Labels: map[string]string{"app.kubernetes.io/name": "kured"}},
			Spec:   corev1.PodSpec{Containers: []corev1.Container{{Ports: []corev1.ContainerPort{{Name: "metrics", ContainerPort: 9000}}}}},
			Status: corev1.PodStatus{Phase: corev1.PodRunning, PodIP: "198.51.100.5"}},
		{ObjectMeta: metav1.ObjectMeta{Name: "k2", Labels: map[string]string{"app.kubernetes.io/name": "kured"}},
			Status: corev1.PodStatus{Phase: corev1.PodPending}},
	}
	if got := kuredURLs(pods); len(got) != 1 || got[0] != "http://198.51.100.5:9000/metrics" {
		t.Fatalf("%v", got)
	}
	t.Setenv("BALSA_KURED_METRICS", "http://a/metrics, http://b/metrics")
	if got := kuredURLs(nil); len(got) != 2 || got[1] != "http://b/metrics" {
		t.Fatalf("%v", got)
	}
}

func TestRebootMeter(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Write([]byte(`kured_reboot_required{node="n1"} 1` + "\n"))
	}))
	defer srv.Close()
	t.Setenv("BALSA_KURED_METRICS", srv.URL)
	var m rebootMeter
	for range 3 {
		got, err := m.read(context.Background(), nil)
		if err != nil || !got["n1"] {
			t.Fatalf("%v %v", got, err)
		}
	}
	if calls != 1 {
		t.Errorf("read %d times in a minute, want once", calls)
	}
	t.Setenv("BALSA_KURED_METRICS", "")
	var none rebootMeter
	if got, err := none.read(context.Background(), nil); got != nil || err != nil {
		t.Errorf("without kured: %v %v", got, err)
	}
}

func actionKube(t *testing.T, objs []runtime.Object, plans ...runtime.Object) (*Kube, *fake.Clientset) {
	t.Helper()
	cs := fake.NewSimpleClientset(objs...)
	return &Kube{cs: cs, dyn: fakeDynamic(plans...), host: hostJob{Namespace: "kube-system", Image: "ubuntu:24.04"}}, cs
}

func TestNodeActions(t *testing.T) {
	ctx := context.Background()
	ds := []metav1.OwnerReference{{Kind: "DaemonSet", Name: "agent"}}
	running := corev1.PodStatus{Phase: corev1.PodRunning}
	objs := []runtime.Object{
		testNode("n1", map[string]string{"kubernetes.io/arch": "arm64", planLabel + "nodes-os": "h1"}),
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "a"}, Spec: corev1.PodSpec{NodeName: "n1"}, Status: running},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "db", Namespace: "a"}, Spec: corev1.PodSpec{NodeName: "n1"}, Status: running},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "agent-x", Namespace: "kube-system", OwnerReferences: ds}, Spec: corev1.PodSpec{NodeName: "n1"}, Status: running},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "done", Namespace: "a"}, Spec: corev1.PodSpec{NodeName: "n1"}, Status: corev1.PodStatus{Phase: corev1.PodSucceeded}},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "elsewhere", Namespace: "a"}, Spec: corev1.PodSpec{NodeName: "n2"}, Status: running},
	}
	arm := map[string]any{"matchLabels": map[string]any{"kubernetes.io/arch": "arm64"}}
	k, cs := actionKube(t, objs, testPlan("nodes-os", "ubuntu", "h2", arm))
	// The fake doesn't filter by field selector: pick n1's pods ourselves,
	// and a disruption budget holds db.
	cs.PrependReactor("list", "pods", func(a k8stesting.Action) (bool, runtime.Object, error) {
		var l corev1.PodList
		for _, o := range objs[1:] {
			if p := o.(*corev1.Pod); p.Spec.NodeName == "n1" {
				l.Items = append(l.Items, *p)
			}
		}
		return true, &l, nil
	})
	var evicted []string
	cs.PrependReactor("create", "pods/eviction", func(a k8stesting.Action) (bool, runtime.Object, error) {
		ev := a.(k8stesting.CreateAction).GetObject().(*policyv1.Eviction)
		if ev.Name == "db" {
			return true, nil, apierrors.NewTooManyRequests("budget", 10)
		}
		evicted = append(evicted, ev.Namespace+"/"+ev.Name)
		return true, nil, nil
	})
	act := func(action, plan string) string {
		t.Helper()
		msg, err := k.NodeAction(ctx, NodeAction{Node: "n1", Action: action, Plan: plan, User: "alice"})
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		return msg
	}
	node := func() *corev1.Node {
		n, _ := cs.CoreV1().Nodes().Get(ctx, "n1", metav1.GetOptions{})
		return n
	}

	act("cordon", "")
	if !node().Spec.Unschedulable {
		t.Fatal("cordon")
	}
	act("uncordon", "")
	if node().Spec.Unschedulable {
		t.Fatal("uncordon")
	}
	msg := act("drain", "")
	if !node().Spec.Unschedulable || strings.Join(evicted, ",") != "a/web" || !strings.Contains(msg, "evicting 1 pod;") || !strings.Contains(msg, "a/db") {
		t.Fatalf("drain: %q, evicted %v", msg, evicted)
	}

	act("reboot", "")
	jobs, _ := cs.BatchV1().Jobs("kube-system").List(ctx, metav1.ListOptions{})
	if len(jobs.Items) != 1 {
		t.Fatalf("reboot: %d jobs", len(jobs.Items))
	}
	j := jobs.Items[0]
	pod := j.Spec.Template.Spec
	if pod.NodeName != "n1" || !pod.HostPID || *j.Spec.BackoffLimit != 0 || pod.RestartPolicy != corev1.RestartPolicyNever ||
		!*pod.Containers[0].SecurityContext.Privileged || !strings.Contains(strings.Join(pod.Containers[0].Command, " "), "systemctl reboot") {
		t.Fatalf("reboot job: %+v", j)
	}

	if msg := act("upgrade", ""); !strings.Contains(msg, "nodes-os queued on n1") {
		t.Fatalf("upgrade: %q", msg)
	}
	if _, ok := node().Labels[planLabel+"nodes-os"]; ok {
		t.Fatal("upgrade: the plan's label is still there")
	}
	if _, err := k.NodeAction(ctx, NodeAction{Node: "n1", Action: "upgrade", Plan: "server-plan"}); err == nil || !strings.Contains(err.Error(), "doesn't run on n1") {
		t.Fatalf("a plan that doesn't select the node: %v", err)
	}
	if _, err := k.NodeAction(ctx, NodeAction{Node: "ghost", Action: "cordon"}); err == nil {
		t.Fatal("no such node")
	}

	events, _ := cs.CoreV1().Events("default").List(ctx, metav1.ListOptions{})
	reasons := []string{}
	for _, e := range events.Items {
		reasons = append(reasons, e.Reason)
		if !strings.Contains(e.Message, "by alice") || e.InvolvedObject.Name != "n1" {
			t.Errorf("event: %+v", e)
		}
	}
	if strings.Join(reasons, ",") != "ConsoleCordon,ConsoleUncordon,ConsoleDrain,ConsoleReboot,ConsoleUpgrade" {
		t.Errorf("events: %v", reasons)
	}
}

func TestRerunWhileApplying(t *testing.T) {
	arm := map[string]any{"matchLabels": map[string]any{"kubernetes.io/arch": "arm64"}}
	k, _ := actionKube(t, []runtime.Object{testNode("n1", map[string]string{"kubernetes.io/arch": "arm64"})}, testPlan("nodes-os", "ubuntu", "h2", arm, "n1"))
	if _, err := k.NodeAction(context.Background(), NodeAction{Node: "n1", Action: "upgrade"}); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("%v", err)
	}
}

func TestHostStopJobName(t *testing.T) {
	at := time.Unix(1700000000, 0)
	if j := hostStopJob(hostJob{Namespace: "ns", Image: "img"}, "n1", "poweroff", at); j.Name != "balsa-poweroff-n1-1700000000" || j.Namespace != "ns" {
		t.Fatalf("%s/%s", j.Namespace, j.Name)
	}
	long := strings.Repeat("x", 60)
	if j := hostStopJob(hostJob{}, long, "reboot", at); len(j.Name) > 63 {
		t.Fatalf("too long: %s", j.Name)
	}
}

// The API: off unless BALSA_ACTIONS names them, only for people who may
// stage changes, and the actions reach the cluster.
func TestNodeActionAPI(t *testing.T) {
	s, _ := demoServer(t)
	s.act = s.src.(*Demo)
	h := s.routes(nil)
	if w := do(h, "POST", "/api/nodes/pi-01/cordon", ""); w.Code != http.StatusForbidden {
		t.Fatalf("off: %d %s", w.Code, w.Body)
	}
	s.actions = []string{"nodes"}
	if w := do(h, "POST", "/api/nodes/pi-01/explode", ""); w.Code != http.StatusNotFound {
		t.Fatalf("unknown action: %d", w.Code)
	}
	if w := do(h, "POST", "/api/nodes/pi-01/cordon", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "pi-01 cordoned") {
		t.Fatalf("cordon: %d %s", w.Code, w.Body)
	}
	if w := do(h, "POST", "/api/nodes/nuc-01/upgrade", `{"plan":"nodes-os"}`); w.Code != 200 {
		t.Fatalf("upgrade: %d %s", w.Code, w.Body)
	}
	if w := do(h, "POST", "/api/nodes/pi-01/upgrade", `{"plan":"nope"}`); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("a plan it doesn't have: %d %s", w.Code, w.Body)
	}
	if w := do(h, "POST", "/api/nodes/pi-01/cordon", "", "X-Balsa-Console", ""); w.Code != http.StatusForbidden {
		t.Fatalf("no header: %d", w.Code)
	}
	snap, _ := s.src.Snapshot(context.Background())
	for _, n := range snap.Nodes {
		if n.Name == "pi-01" && !n.Unschedulable {
			t.Error("pi-01 isn't cordoned in the snapshot")
		}
	}
	// Not a writer: no actions, in the snapshot or the API.
	s.auth = &auth{mode: "proxy", writers: []string{"console-writers"}}
	h = s.routes(nil)
	w := do(h, "GET", "/api/snapshot", "", "X-Auth-Request-User", "bob")
	if strings.Contains(w.Body.String(), `"actions"`) {
		t.Errorf("bob's snapshot offers actions")
	}
	if w := do(h, "POST", "/api/nodes/pi-01/uncordon", "", "X-Auth-Request-User", "bob"); w.Code != http.StatusForbidden {
		t.Errorf("bob: %d", w.Code)
	}
	w = do(h, "GET", "/api/snapshot", "", "X-Auth-Request-User", "carol", "X-Auth-Request-Groups", "console-writers")
	if !strings.Contains(w.Body.String(), `"actions":["nodes"]`) {
		t.Errorf("carol's snapshot: no actions")
	}
}

// The pretend cluster: a reboot takes the node away and clears its need
// for one; a rolled-out OS upgrade goes one node at a time.
func TestNodeSim(t *testing.T) {
	d := newDemo()
	ctx := context.Background()
	t0 := time.Now()
	snap, _ := d.Snapshot(ctx)
	node := func(s *Snapshot, name string) Node {
		for _, n := range s.Nodes {
			if n.Name == name {
				return n
			}
		}
		t.Fatalf("no %s", name)
		return Node{}
	}
	if n := node(snap, "pi-02"); n.RebootRequired == nil || !*n.RebootRequired {
		t.Fatal("pi-02 should need a reboot")
	}
	if _, err := d.sim.act(NodeAction{Node: "pi-02", Action: "reboot", User: "a"}, snap, t0); err != nil {
		t.Fatal(err)
	}
	s := clone(snap)
	d.sim.apply(s, t0.Add(time.Second))
	if node(s, "pi-02").Ready {
		t.Error("rebooting: should be down")
	}
	s = clone(snap)
	d.sim.apply(s, t0.Add(time.Minute))
	if n := node(s, "pi-02"); !n.Ready || *n.RebootRequired {
		t.Errorf("rebooted: %+v", n)
	}
	if s.Events[0].Reason != "ConsoleReboot" {
		t.Errorf("events: %+v", s.Events[0])
	}

	d.sim.rollOut(rollablePlan, t0)
	var os UpgradePlan
	for _, p := range snap.Upgrades.Plans {
		if p.Name == rollablePlan {
			os = p
		}
	}
	at := func(dt time.Duration) []string {
		s := clone(snap)
		d.sim.apply(s, t0.Add(dt))
		var st []string
		for _, name := range os.Nodes {
			for _, u := range node(s, name).Upgrades {
				if u.Plan == rollablePlan {
					st = append(st, u.State[:1])
				}
			}
		}
		return st
	}
	if got := strings.Join(at(time.Second), ""); got != "a"+strings.Repeat("p", len(os.Nodes)-1) {
		t.Errorf("rolling, start: %s", got)
	}
	if got := strings.Join(at(d.sim.upgrade+time.Second), ""); got != "ca"+strings.Repeat("p", len(os.Nodes)-2) {
		t.Errorf("rolling, second node: %s", got)
	}
	if got := strings.Join(at(time.Hour), ""); got != strings.Repeat("c", len(os.Nodes)) {
		t.Errorf("rolled: %s", got)
	}
}

func clone(s *Snapshot) *Snapshot {
	c := *s
	c.Nodes = append([]Node{}, s.Nodes...)
	for i := range c.Nodes {
		c.Nodes[i].Upgrades = append([]NodeUpgrade{}, s.Nodes[i].Upgrades...)
		if r := s.Nodes[i].RebootRequired; r != nil {
			v := *r
			c.Nodes[i].RebootRequired = &v
		}
	}
	u := *s.Upgrades
	u.Plans = append([]UpgradePlan{}, s.Upgrades.Plans...)
	c.Upgrades = &u
	c.Events = append([]Event{}, s.Events...)
	return &c
}

func TestCheckUpgrades(t *testing.T) {
	r := Rules{AppsPath: "apps", UpgradesFile: "balsa/k3s-config/values.yaml"}
	ok := ProposeRequest{Title: "roll", Changes: []FileChange{{Path: r.UpgradesFile, Content: "nodesOs:\n  run: \"2\"\n"}}}
	if err := validateChanges(&ok, r); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []FileChange{
		{Path: r.UpgradesFile, Delete: true},
		{Path: r.UpgradesFile, Content: "nodesOs: 3\n"},
		{Path: r.UpgradesFile, Content: "nodesOs:\n  run: 3\n"},
		{Path: r.UpgradesFile, Content: "[: nope"},
		{Path: "balsa/k3s-config/other.yaml", Content: "nodesOs:\n  run: \"2\"\n"},
	} {
		req := ProposeRequest{Title: "x", Changes: []FileChange{bad}}
		if err := validateChanges(&req, r); err == nil {
			t.Errorf("%+v: allowed", bad)
		}
	}
}
