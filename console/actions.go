package main

import (
	"context"
	"encoding/json"

	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// The console changes the cluster through git, except for what git can't
// say: one-off acts on a node. Those are off unless BALSA_ACTIONS names
// them, and only people who may stage changes can use them. Each leaves an
// Event on the node saying who did it.

// Actor does what the console may do to the cluster directly.
type Actor interface {
	NodeAction(ctx context.Context, req NodeAction) (string, error)
	DeviceAction(ctx context.Context, req DeviceAction) (string, error)
}

// NodeAction: one act on one node.
type NodeAction struct {
	Node   string `json:"-"`
	Action string `json:"-"`
	// upgrade: the system-upgrade-controller Plan to run on the node again.
	Plan string `json:"plan,omitempty"`
	User string `json:"-"`
}

var nodeActions = map[string]string{
	"cordon":   "cordoned",
	"uncordon": "uncordoned",
	"drain":    "drained",
	"reboot":   "rebooted",
	"shutdown": "shut down",
	"upgrade":  "upgraded",
	// Power from outside the node (power.go): its PoE port, an outlet, or
	// Wake-on-LAN. BALSA_ACTIONS "power".
	"power-on":    "powered on",
	"power-cycle": "power cycled",
}

// actionGroup: the BALSA_ACTIONS name that turns a node action on.
func actionGroup(action string) string {
	if strings.HasPrefix(action, "power-") {
		return "power"
	}
	return "nodes"
}

func (s *server) actionsFor(id identity) []string {
	if len(s.actions) == 0 || s.act == nil || !s.auth.canWrite(id) {
		return nil
	}
	return s.actions
}

// handleNodeAction: POST /api/nodes/{node}/{action}.
func (s *server) handleNodeAction(w http.ResponseWriter, r *http.Request) {
	id := who(r)
	req := NodeAction{Node: r.PathValue("node"), Action: r.PathValue("action"), User: firstNonEmpty(id.Name, "someone")}
	if _, ok := nodeActions[req.Action]; !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such action: " + req.Action})
		return
	}
	if g := actionGroup(req.Action); !contains(s.actionsFor(id), g) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": g + " actions are off (BALSA_ACTIONS), or you can't use them"})
		return
	}
	if r.ContentLength != 0 {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad request: " + err.Error()})
			return
		}
	}
	if !dnsLabel.MatchString(req.Node) && !nodeName(req.Node) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad node name"})
		return
	}
	msg, err := s.act.NodeAction(r.Context(), req)
	s.actionResult(w, err, msg, "node action", "node", req.Node, "action", req.Action, "user", req.User)
}

// nodeName: a DNS subdomain (node names may have dots).
func nodeName(s string) bool {
	if s == "" || len(s) > 253 {
		return false
	}
	for _, p := range strings.Split(s, ".") {
		if !dnsLabel.MatchString(p) {
			return false
		}
	}
	return true
}

type actionError struct {
	code int
	msg  string
}

func (e *actionError) Error() string { return e.msg }

func badAction(format string, a ...any) error {
	return &actionError{http.StatusUnprocessableEntity, fmt.Sprintf(format, a...)}
}

// ---- the real cluster ----

// hostJob: how a reboot or shutdown runs on a node: a privileged pod in the
// host's PID namespace that asks systemd, through nsenter, to stop the
// machine cleanly.
type hostJob struct {
	Namespace string // BALSA_HOST_NAMESPACE, default kube-system
	Image     string // BALSA_HOST_IMAGE, default ubuntu:24.04 (has nsenter)
}

func (k *Kube) NodeAction(ctx context.Context, req NodeAction) (string, error) {
	node, err := k.cs.CoreV1().Nodes().Get(ctx, req.Node, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return "", &actionError{http.StatusNotFound, "no node " + req.Node}
	}
	if err != nil {
		return "", err
	}
	var msg string
	switch req.Action {
	case "cordon", "uncordon":
		if err := k.setUnschedulable(ctx, req.Node, req.Action == "cordon"); err != nil {
			return "", err
		}
		msg = fmt.Sprintf("%s %s", req.Node, nodeActions[req.Action])
	case "drain":
		msg, err = k.drain(ctx, req.Node)
	case "reboot", "shutdown":
		msg, err = k.hostStop(ctx, node, req.Action)
	case "upgrade":
		msg, err = k.rerun(ctx, node, req.Plan)
	case "power-on", "power-cycle":
		msg, err = k.powerAction(ctx, node, req.Action)
	}
	if err != nil {
		return "", err
	}
	k.record(ctx, node, req, msg)
	return msg, nil
}

func (k *Kube) setUnschedulable(ctx context.Context, name string, v bool) error {
	patch := fmt.Sprintf(`{"spec":{"unschedulable":%t}}`, v)
	_, err := k.cs.CoreV1().Nodes().Patch(ctx, name, types.MergePatchType, []byte(patch), metav1.PatchOptions{FieldManager: "balsa-console"})
	return err
}

// drain cordons the node and asks to evict every pod on it but per-node
// ones (DaemonSets, static pods) and finished ones. Evictions respect
// PodDisruptionBudgets: a pod one would break is left, and said so; drain
// again later to retry it. It doesn't wait for the pods to go.
func (k *Kube) drain(ctx context.Context, name string) (string, error) {
	if err := k.setUnschedulable(ctx, name, true); err != nil {
		return "", err
	}
	pods, err := k.cs.CoreV1().Pods("").List(ctx, metav1.ListOptions{FieldSelector: "spec.nodeName=" + name})
	if err != nil {
		return "", err
	}
	var evicted int
	var blocked []string
	for _, p := range drainable(pods.Items) {
		ev := &policyv1.Eviction{ObjectMeta: metav1.ObjectMeta{Name: p.Name, Namespace: p.Namespace}}
		err := k.cs.PolicyV1().Evictions(p.Namespace).Evict(ctx, ev)
		switch {
		case err == nil, apierrors.IsNotFound(err):
			evicted++
		case apierrors.IsTooManyRequests(err):
			blocked = append(blocked, p.Namespace+"/"+p.Name)
		default:
			blocked = append(blocked, fmt.Sprintf("%s/%s (%v)", p.Namespace, p.Name, err))
		}
	}
	msg := fmt.Sprintf("%s cordoned; evicting %d pod%s", name, evicted, plural(evicted))
	if len(blocked) > 0 {
		sort.Strings(blocked)
		msg += fmt.Sprintf("; %d held by a disruption budget, drain again to retry: %s", len(blocked), strings.Join(blocked, ", "))
	}
	return msg, nil
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

// drainable: the pods a drain moves.
func drainable(pods []corev1.Pod) []corev1.Pod {
	var out []corev1.Pod
	for _, p := range pods {
		if p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed || p.DeletionTimestamp != nil {
			continue
		}
		if _, mirror := p.Annotations[corev1.MirrorPodAnnotationKey]; mirror {
			continue
		}
		ds := false
		for _, o := range p.OwnerReferences {
			ds = ds || o.Kind == "DaemonSet"
		}
		if !ds {
			out = append(out, p)
		}
	}
	return out
}

// hostStop reboots or powers off the node: a Job pinned to it, which
// never retries (a pod lost to the reboot fails the Job instead of
// rebooting the node again when it's back).
func (k *Kube) hostStop(ctx context.Context, node *corev1.Node, action string) (string, error) {
	verb := map[string]string{"reboot": "reboot", "shutdown": "poweroff"}[action]
	job := hostStopJob(k.host, node.Name, verb, time.Now())
	if _, err := k.cs.BatchV1().Jobs(job.Namespace).Create(ctx, job, metav1.CreateOptions{FieldManager: "balsa-console"}); err != nil {
		return "", err
	}
	if action == "shutdown" {
		return node.Name + " is shutting down; it stays off until it's powered on again", nil
	}
	return node.Name + " is rebooting", nil
}

func hostStopJob(h hostJob, node, verb string, now time.Time) *batchv1.Job {
	t := true
	zero := int32(0)
	ttl := int32(600)
	deadline := int64(300)
	name := fmt.Sprintf("balsa-%s-%s-%d", verb, node, now.Unix())
	if len(name) > 63 {
		name = fmt.Sprintf("balsa-%s-%d", verb, now.Unix())
	}
	return &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{
			Name: name, Namespace: h.Namespace,
			Labels: map[string]string{"app.kubernetes.io/managed-by": "balsa-console", "balsa.dev/node-action": verb},
		},
		Spec: batchv1.JobSpec{
			BackoffLimit: &zero, TTLSecondsAfterFinished: &ttl, ActiveDeadlineSeconds: &deadline,
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app.kubernetes.io/managed-by": "balsa-console", "balsa.dev/node-action": verb}},
				Spec: corev1.PodSpec{
					NodeName:      node,
					RestartPolicy: corev1.RestartPolicyNever,
					HostPID:       true,
					// Whatever the node's taints: it's this node or nothing.
					Tolerations:                   []corev1.Toleration{{Operator: corev1.TolerationOpExists}},
					PriorityClassName:             "system-node-critical",
					TerminationGracePeriodSeconds: new(int64),
					Containers: []corev1.Container{{
						Name:  verb,
						Image: h.Image,
						// A moment for the API to see the pod start, then
						// systemd stops the machine as it would for a person
						// at its console.
						Command:         []string{"nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "--", "sh", "-c", "sleep 2; systemctl " + verb},
						SecurityContext: &corev1.SecurityContext{Privileged: &t},
						Resources: corev1.ResourceRequirements{Requests: corev1.ResourceList{
							corev1.ResourceCPU: resource.MustParse("10m"), corev1.ResourceMemory: resource.MustParse("16Mi"),
						}},
					}},
				},
			},
		},
	}
}

// rerun runs a system-upgrade-controller Plan on the node again: without
// the Plan's label, the node is due, and the controller runs it in its
// turn (one node at a time, if that's the Plan's concurrency).
func (k *Kube) rerun(ctx context.Context, node *corev1.Node, plan string) (string, error) {
	if plan == "" {
		plan = rollablePlan
	}
	if !dnsLabel.MatchString(plan) {
		return "", badAction("bad plan name")
	}
	plans, err := k.upgrades(ctx)
	if err != nil {
		return "", err
	}
	snap := make([]Node, 1)
	snap[0].Name = node.Name
	applyUpgrades(plans, []corev1.Node{*node}, snap)
	var on *NodeUpgrade
	for i, u := range snap[0].Upgrades {
		if u.Plan == plan {
			on = &snap[0].Upgrades[i]
		}
	}
	switch {
	case on == nil:
		return "", badAction("plan %s doesn't run on %s", plan, node.Name)
	case on.State == "applying":
		return "", badAction("%s is already running on %s", plan, node.Name)
	}
	if _, ok := node.Labels[planLabel+plan]; ok {
		patch := fmt.Sprintf(`{"metadata":{"labels":{%q:null}}}`, planLabel+plan)
		if _, err := k.cs.CoreV1().Nodes().Patch(ctx, node.Name, types.MergePatchType, []byte(patch), metav1.PatchOptions{FieldManager: "balsa-console"}); err != nil {
			return "", err
		}
	}
	return fmt.Sprintf("%s queued on %s", plan, node.Name), nil
}

// record leaves an Event on the node: who did what. Best effort.
func (k *Kube) record(ctx context.Context, node *corev1.Node, req NodeAction, msg string) {
	now := metav1.NewTime(time.Now())
	ev := &corev1.Event{
		// Named the way Kubernetes names events: <object>.<hex time>.
		ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("%s.%x", node.Name, now.UnixNano()), Namespace: metav1.NamespaceDefault},
		InvolvedObject: corev1.ObjectReference{
			Kind: "Node", Name: node.Name, UID: node.UID, APIVersion: "v1",
		},
		Reason:         "Console" + strings.ToUpper(req.Action[:1]) + req.Action[1:],
		Message:        fmt.Sprintf("%s (by %s, from balsa console)", msg, req.User),
		Type:           corev1.EventTypeNormal,
		Source:         corev1.EventSource{Component: "balsa-console"},
		FirstTimestamp: now, LastTimestamp: now, Count: 1,
	}
	if _, err := k.cs.CoreV1().Events(ev.Namespace).Create(ctx, ev, metav1.CreateOptions{}); err != nil {
		slog.Warn("node action event", "err", err)
	}
}
