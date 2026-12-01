package main

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Backups are what the cluster copies out to object storage, and who does
// the copying: Longhorn (volumes), CloudNativePG (databases), and CronJobs
// that say they're backups (Vault's snapshots).
type Backups struct {
	// Where backups go: buckets at a provider.
	Targets []BackupTarget `json:"targets"`
	Jobs    []BackupJob    `json:"jobs"`
}

// BackupTarget is a bucket at an object storage provider.
type BackupTarget struct {
	ID       string `json:"id"` // the bucket, or endpoint/bucket for a second provider's
	Provider string `json:"provider"`
	Endpoint string `json:"endpoint,omitempty"`
	Bucket   string `json:"bucket"`
	// A controller says it can't reach it.
	Error string `json:"error,omitempty"`
}

// BackupJob is one thing backed up on a schedule.
type BackupJob struct {
	// Who copies it out: longhorn, cloudnative-pg, cronjob.
	Controller string `json:"controller"`
	// Where the controller runs (for a CronJob, its own namespace).
	ControllerNamespace string `json:"controllerNamespace"`
	Kind                string `json:"kind"` // volume, database, snapshot
	Namespace           string `json:"namespace"`
	Name                string `json:"name"` // the claim, the Postgres cluster, the CronJob
	// The pods whose data it is (names, in Namespace). Empty: the
	// namespace's.
	Pods      []string `json:"pods,omitempty"`
	Target    string   `json:"target,omitempty"` // a BackupTarget's ID
	Path      string   `json:"path,omitempty"`   // where in the bucket
	Schedule  string   `json:"schedule,omitempty"`
	Retention string   `json:"retention,omitempty"`
	// What schedules it, when that isn't the object itself (a Longhorn
	// recurring job).
	Via string `json:"via,omitempty"`
	// WAL archived as it's written, between the scheduled base backups.
	Continuous  bool       `json:"continuous,omitempty"`
	LastSuccess *time.Time `json:"lastSuccess,omitempty"`
	LastFailure *time.Time `json:"lastFailure,omitempty"`
	Error       string     `json:"error,omitempty"`
}

var (
	gvrLHTarget    = schema.GroupVersionResource{Group: "longhorn.io", Version: "v1beta2", Resource: "backuptargets"}
	gvrLHRecurring = schema.GroupVersionResource{Group: "longhorn.io", Version: "v1beta2", Resource: "recurringjobs"}
	gvrLHVolume    = schema.GroupVersionResource{Group: "longhorn.io", Version: "v1beta2", Resource: "volumes"}
	gvrLHBackup    = schema.GroupVersionResource{Group: "longhorn.io", Version: "v1beta2", Resource: "backups"}
	gvrPGCluster   = schema.GroupVersionResource{Group: "postgresql.cnpg.io", Version: "v1", Resource: "clusters"}
	gvrPGScheduled = schema.GroupVersionResource{Group: "postgresql.cnpg.io", Version: "v1", Resource: "scheduledbackups"}
	gvrPGBackup    = schema.GroupVersionResource{Group: "postgresql.cnpg.io", Version: "v1", Resource: "backups"}
	gvrObjectStore = schema.GroupVersionResource{Group: "barmancloud.cnpg.io", Version: "v1", Resource: "objectstores"}
)

// The annotations a CronJob carries to say it's a backup: where it goes in
// the cluster's bucket, and how many it keeps.
const (
	annBackup          = "balsa.imaustink.github.io/backup"
	annBackupRetention = "balsa.imaustink.github.io/backup-retention"
	annBackupSource    = "balsa.imaustink.github.io/backup-source" // a label selector for the pods it backs up
)

// BackupConfig is the cluster's backup bucket (backups.s3), from the
// console's environment.
type BackupConfig struct{ Endpoint, Bucket string }

// providerName names an S3 endpoint's provider.
func providerName(endpoint string) string {
	if endpoint == "" {
		return "S3"
	}
	host := endpoint
	if u, err := url.Parse(endpoint); err == nil && u.Host != "" {
		host = u.Host
	}
	host = strings.ToLower(host)
	for _, p := range []struct{ suffix, name string }{
		{"r2.cloudflarestorage.com", "Cloudflare R2"},
		{"amazonaws.com", "AWS S3"},
		{"backblazeb2.com", "Backblaze B2"},
		{"wasabisys.com", "Wasabi"},
		{"digitaloceanspaces.com", "DigitalOcean Spaces"},
		{"storage.googleapis.com", "Google Cloud Storage"},
		{"linodeobjects.com", "Linode Object Storage"},
		{"idrivee2", "IDrive e2"},
		{"minio", "MinIO"},
	} {
		if strings.Contains(host, p.suffix) {
			return p.name
		}
	}
	return host
}

// endpointHost: an endpoint without its scheme, case or trailing slash, so
// two spellings of one are the same.
func endpointHost(e string) string {
	e = strings.ToLower(strings.TrimSpace(e))
	e = strings.TrimPrefix(strings.TrimPrefix(e, "https://"), "http://")
	return strings.TrimRight(e, "/")
}

// s3Bucket splits s3://bucket/path (or Longhorn's s3://bucket@region/path)
// into the bucket and the path.
func s3Bucket(u string) (bucket, path string) {
	rest, ok := strings.CutPrefix(u, "s3://")
	if !ok {
		return "", ""
	}
	bucket, path, _ = strings.Cut(rest, "/")
	bucket, _, _ = strings.Cut(bucket, "@")
	return bucket, path
}

type backupReader struct {
	k    *Kube
	cfg  BackupConfig
	pods []corev1.Pod

	mu      sync.Mutex
	targets map[string]*BackupTarget
	jobs    []BackupJob
	found   bool // some backup system is installed
}

// target is the bucket's target, made on first use. An endpoint other than
// the cluster's gives a target of its own.
func (r *backupReader) target(bucket, endpoint string) string {
	if bucket == "" {
		return ""
	}
	if endpoint == "" && bucket == r.cfg.Bucket {
		endpoint = r.cfg.Endpoint
	}
	id := bucket
	if host := endpointHost(endpoint); host != "" && host != endpointHost(r.cfg.Endpoint) {
		id = host + "/" + bucket
	}
	if _, ok := r.targets[id]; !ok {
		r.targets[id] = &BackupTarget{ID: id, Provider: providerName(endpoint), Endpoint: endpoint, Bucket: bucket}
	}
	return id
}

// backups reads every backup system it can find. One that isn't installed
// (its resources don't exist) is skipped; nil: none is.
func (k *Kube) backups(ctx context.Context, pods []corev1.Pod) (*Backups, error) {
	r := &backupReader{k: k, cfg: k.backupCfg, pods: pods, targets: map[string]*BackupTarget{}}
	r.mu.Lock()
	if r.cfg.Bucket != "" {
		r.target(r.cfg.Bucket, r.cfg.Endpoint)
	}
	r.mu.Unlock()
	var (
		wg   sync.WaitGroup
		errs []string
		emu  sync.Mutex
	)
	for name, f := range map[string]func(context.Context) error{"longhorn": r.longhorn, "cloudnative-pg": r.cnpg, "cronjobs": r.cronjobs} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := f(ctx); err != nil && !absent(err) {
				emu.Lock()
				errs = append(errs, name+": "+err.Error())
				emu.Unlock()
			}
		}()
	}
	wg.Wait()
	sort.Strings(errs)
	var err error
	if len(errs) > 0 {
		err = fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	if !r.found {
		return nil, err
	}
	out := &Backups{Targets: []BackupTarget{}, Jobs: r.jobs}
	for _, t := range r.targets {
		out.Targets = append(out.Targets, *t)
	}
	sort.Slice(out.Targets, func(i, j int) bool { return out.Targets[i].ID < out.Targets[j].ID })
	sort.Slice(out.Jobs, func(i, j int) bool {
		a, b := out.Jobs[i], out.Jobs[j]
		return a.Namespace+"/"+a.Kind+"/"+a.Name < b.Namespace+"/"+b.Kind+"/"+b.Name
	})
	if out.Jobs == nil {
		out.Jobs = []BackupJob{}
	}
	return out, err
}

// absent: the resource isn't served (its operator isn't installed).
func absent(err error) bool {
	return apierrors.IsNotFound(err) || strings.Contains(err.Error(), "the server could not find the requested resource")
}

func (r *backupReader) list(ctx context.Context, gvr schema.GroupVersionResource) ([]unstructured.Unstructured, error) {
	l, err := r.k.dyn.Resource(gvr).Namespace("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	return l.Items, nil
}

func timeAt(o map[string]any, path ...string) *time.Time {
	s := str(o, path...)
	if s == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil || t.IsZero() {
		return nil
	}
	t = t.UTC()
	return &t
}

func later(a, b *time.Time) *time.Time {
	if a == nil || (b != nil && b.After(*a)) {
		return b
	}
	return a
}

// longhorn: each backup recurring job, and the volumes in its groups.
func (r *backupReader) longhorn(ctx context.Context) error {
	jobs, err := r.list(ctx, gvrLHRecurring)
	if err != nil {
		return err
	}
	r.mu.Lock()
	r.found = true
	r.mu.Unlock()
	targets, err := r.list(ctx, gvrLHTarget)
	if err != nil {
		return err
	}
	vols, err := r.list(ctx, gvrLHVolume)
	if err != nil {
		return err
	}
	backups, err := r.list(ctx, gvrLHBackup)
	if err != nil && !absent(err) {
		return err
	}
	// The default target (every volume backs up to it, unless it names
	// another).
	type lhTarget struct{ id, path, ns, err string }
	tgts := map[string]lhTarget{}
	r.mu.Lock()
	for _, t := range targets {
		o := t.Object
		b, p := s3Bucket(str(o, "spec", "backupTargetURL"))
		lt := lhTarget{id: r.target(b, ""), path: p, ns: t.GetNamespace()}
		if avail, ok, _ := unstructured.NestedBool(o, "status", "available"); ok && !avail {
			lt.err = firstNonEmpty(condition(o, "Unavailable"), "unavailable")
			if tt := r.targets[lt.id]; tt != nil && tt.Error == "" {
				tt.Error = "Longhorn: " + lt.err
			}
		}
		tgts[t.GetName()] = lt
	}
	r.mu.Unlock()
	// The newest failed backup of each volume.
	failed := map[string]struct {
		at  *time.Time
		msg string
	}{}
	for _, b := range backups {
		o := b.Object
		if !strings.EqualFold(str(o, "status", "state"), "Error") {
			continue
		}
		v := firstNonEmpty(b.GetLabels()["backup-volume"], str(o, "status", "volumeName"))
		at := b.GetCreationTimestamp().Time.UTC()
		if cur, ok := failed[v]; !ok || cur.at.Before(at) {
			failed[v] = struct {
				at  *time.Time
				msg string
			}{&at, firstNonEmpty(str(o, "status", "error"), "backup failed")}
		}
	}
	for _, j := range jobs {
		o := j.Object
		if t := str(o, "spec", "task"); t != "backup" && t != "backup-force-create" {
			continue
		}
		groups, _, _ := unstructured.NestedStringSlice(o, "spec", "groups")
		retain, _, _ := unstructured.NestedInt64(o, "spec", "retain")
		for _, v := range vols {
			if !inRecurringJob(v.GetLabels(), j.GetName(), groups) {
				continue
			}
			vo := v.Object
			tname := firstNonEmpty(str(vo, "spec", "backupTargetName"), "default")
			t := tgts[tname]
			bj := BackupJob{
				Controller: "longhorn", ControllerNamespace: firstNonEmpty(t.ns, v.GetNamespace()), Kind: "volume",
				Namespace: str(vo, "status", "kubernetesStatus", "namespace"),
				Name:      firstNonEmpty(str(vo, "status", "kubernetesStatus", "pvcName"), v.GetName()),
				Target:    t.id, Path: t.path,
				Schedule: str(o, "spec", "cron"), Via: j.GetName(),
				LastSuccess: timeAt(vo, "status", "lastBackupAt"),
			}
			if bj.Namespace == "" {
				bj.Namespace = v.GetNamespace()
			}
			if retain > 0 {
				bj.Retention = fmt.Sprintf("%d backups", retain)
			}
			ws, _, _ := unstructured.NestedSlice(vo, "status", "kubernetesStatus", "workloadsStatus")
			for _, w := range ws {
				if m, ok := w.(map[string]any); ok {
					if p, _ := m["podName"].(string); p != "" {
						bj.Pods = append(bj.Pods, p)
					}
				}
			}
			if f, ok := failed[v.GetName()]; ok && (bj.LastSuccess == nil || f.at.After(*bj.LastSuccess)) {
				bj.LastFailure, bj.Error = f.at, f.msg
			}
			if t.err != "" && bj.Error == "" {
				bj.Error = "backup target: " + t.err
			}
			r.mu.Lock()
			r.jobs = append(r.jobs, bj)
			r.mu.Unlock()
		}
	}
	return nil
}

// inRecurringJob: a volume's labels put it in a job, by name or by one of
// its groups. A volume with no recurring-job labels is in group default.
func inRecurringJob(labels map[string]string, job string, groups []string) bool {
	labelled := false
	for k, v := range labels {
		if v != "enabled" {
			continue
		}
		if name, ok := strings.CutPrefix(k, "recurring-job.longhorn.io/"); ok {
			if name == "source" {
				continue
			}
			labelled = true
			if name == job {
				return true
			}
		}
		if g, ok := strings.CutPrefix(k, "recurring-job-group.longhorn.io/"); ok {
			labelled = true
			for _, want := range groups {
				if g == want {
					return true
				}
			}
		}
	}
	if !labelled {
		for _, g := range groups {
			if g == "default" {
				return true
			}
		}
	}
	return false
}

// cnpg: each Postgres cluster that archives to object storage, through the
// Barman Cloud plugin or CloudNativePG's own barmanObjectStore.
func (r *backupReader) cnpg(ctx context.Context) error {
	clusters, err := r.list(ctx, gvrPGCluster)
	if err != nil {
		return err
	}
	r.mu.Lock()
	r.found = true
	r.mu.Unlock()
	scheduled, err := r.list(ctx, gvrPGScheduled)
	if err != nil {
		return err
	}
	backups, err := r.list(ctx, gvrPGBackup)
	if err != nil {
		return err
	}
	stores, err := r.list(ctx, gvrObjectStore)
	if err != nil && !absent(err) {
		return err
	}
	storeBy := map[string]map[string]any{}
	for _, s := range stores {
		storeBy[s.GetNamespace()+"/"+s.GetName()] = s.Object
	}
	// The controller: where CloudNativePG's operator runs.
	opNS := ""
	for _, p := range r.pods {
		if p.Labels["app.kubernetes.io/name"] == "cloudnative-pg" {
			opNS = p.Namespace
			break
		}
	}
	for _, c := range clusters {
		o := c.Object
		ns, name := c.GetNamespace(), c.GetName()
		var dest, endpoint, retention string
		continuous := false
		plugins, _, _ := unstructured.NestedSlice(o, "spec", "plugins")
		for _, p := range plugins {
			m, _ := p.(map[string]any)
			if m == nil || m["name"] != "barman-cloud.cloudnative-pg.io" {
				continue
			}
			params, _ := m["parameters"].(map[string]any)
			obj, _ := params["barmanObjectName"].(string)
			st := storeBy[ns+"/"+obj]
			if st == nil {
				continue
			}
			dest = str(st, "spec", "configuration", "destinationPath")
			endpoint = str(st, "spec", "configuration", "endpointURL")
			retention = str(st, "spec", "retentionPolicy")
			continuous, _ = m["isWALArchiver"].(bool)
		}
		if dest == "" {
			if d := str(o, "spec", "backup", "barmanObjectStore", "destinationPath"); d != "" {
				dest, endpoint = d, str(o, "spec", "backup", "barmanObjectStore", "endpointURL")
				retention = str(o, "spec", "backup", "retentionPolicy")
				continuous = true
			}
		}
		if dest == "" {
			continue // not backed up
		}
		r.mu.Lock()
		b, path := s3Bucket(dest)
		job := BackupJob{
			Controller: "cloudnative-pg", ControllerNamespace: firstNonEmpty(opNS, ns), Kind: "database",
			Namespace: ns, Name: name, Target: r.target(b, endpoint), Path: path, Retention: retention, Continuous: continuous,
		}
		r.mu.Unlock()
		for _, p := range r.pods {
			if p.Namespace == ns && p.Labels["cnpg.io/cluster"] == name && p.Labels["cnpg.io/jobRole"] == "" {
				job.Pods = append(job.Pods, p.Name)
			}
		}
		for _, s := range scheduled {
			if s.GetNamespace() == ns && str(s.Object, "spec", "cluster", "name") == name {
				job.Schedule = str(s.Object, "spec", "schedule")
				if sus, _, _ := unstructured.NestedBool(s.Object, "spec", "suspend"); sus {
					job.Schedule += " (suspended)"
				}
			}
		}
		var lastErr string
		for _, bk := range backups {
			bo := bk.Object
			if bk.GetNamespace() != ns || str(bo, "spec", "cluster", "name") != name {
				continue
			}
			at := later(timeAt(bo, "status", "stoppedAt"), nil)
			if at == nil {
				t := bk.GetCreationTimestamp().Time.UTC()
				at = &t
			}
			switch str(bo, "status", "phase") {
			case "completed":
				job.LastSuccess = later(job.LastSuccess, at)
			case "failed":
				if job.LastFailure == nil || at.After(*job.LastFailure) {
					job.LastFailure, lastErr = at, firstNonEmpty(str(bo, "status", "error"), "backup failed")
				}
			}
		}
		if job.LastFailure != nil && (job.LastSuccess == nil || job.LastFailure.After(*job.LastSuccess)) {
			job.Error = lastErr
		} else {
			job.LastFailure = nil
		}
		if continuous {
			// WAL archiving that fails is a backup that's falling behind.
			if msg, failing := conditionFalse(o, "ContinuousArchiving"); failing && job.Error == "" {
				job.Error = "WAL archiving: " + firstNonEmpty(msg, "failing")
			}
		}
		r.mu.Lock()
		r.jobs = append(r.jobs, job)
		r.mu.Unlock()
	}
	return nil
}

// conditionFalse: a condition of that type is False, and its message.
func conditionFalse(o map[string]any, t string) (string, bool) {
	conds, _, _ := unstructured.NestedSlice(o, "status", "conditions")
	for _, c := range conds {
		if m, ok := c.(map[string]any); ok && m["type"] == t && m["status"] == "False" {
			msg, _ := m["message"].(string)
			return msg, true
		}
	}
	return "", false
}

// cronjobs: CronJobs annotated as backups (balsa.imaustink.github.io/backup:
// their path in the cluster's bucket), like Vault's snapshots.
func (r *backupReader) cronjobs(ctx context.Context) error {
	cjs, err := r.k.cs.BatchV1().CronJobs("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return err
	}
	var mine []batchv1.CronJob
	for _, c := range cjs.Items {
		if _, ok := c.Annotations[annBackup]; ok {
			mine = append(mine, c)
		}
	}
	if len(mine) == 0 {
		return nil
	}
	r.mu.Lock()
	r.found = true
	r.mu.Unlock()
	jobs, err := r.k.cs.BatchV1().Jobs("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return err
	}
	for _, c := range mine {
		path := c.Annotations[annBackup]
		bucket := r.cfg.Bucket
		if b, p := s3Bucket(path); b != "" {
			bucket, path = b, p
		}
		r.mu.Lock()
		job := BackupJob{
			Controller: "cronjob", ControllerNamespace: c.Namespace, Kind: "snapshot",
			Namespace: c.Namespace, Name: c.Name, Target: r.target(bucket, ""), Path: path,
			Schedule: c.Spec.Schedule, Retention: c.Annotations[annBackupRetention],
		}
		r.mu.Unlock()
		if c.Spec.Suspend != nil && *c.Spec.Suspend {
			job.Schedule += " (suspended)"
		}
		if t := c.Status.LastSuccessfulTime; t != nil {
			u := t.Time.UTC()
			job.LastSuccess = &u
		}
		if sel := c.Annotations[annBackupSource]; sel != "" {
			want := map[string]string{}
			for _, kv := range strings.Split(sel, ",") {
				k, v, _ := strings.Cut(strings.TrimSpace(kv), "=")
				want[k] = v
			}
			for _, p := range r.pods {
				if p.Namespace != c.Namespace {
					continue
				}
				ok := true
				for k, v := range want {
					if p.Labels[k] != v {
						ok = false
					}
				}
				if ok {
					job.Pods = append(job.Pods, p.Name)
				}
			}
		}
		// Its newest failed run, if newer than its last success.
		for _, j := range jobs.Items {
			if j.Namespace != c.Namespace || !ownedBy(j.OwnerReferences, "CronJob", c.Name) {
				continue
			}
			for _, cond := range j.Status.Conditions {
				if cond.Type != batchv1.JobFailed || cond.Status != corev1.ConditionTrue {
					continue
				}
				at := cond.LastTransitionTime.Time.UTC()
				if job.LastSuccess != nil && !at.After(*job.LastSuccess) {
					continue
				}
				if job.LastFailure == nil || at.After(*job.LastFailure) {
					job.LastFailure = &at
					job.Error = firstNonEmpty(cond.Message, cond.Reason, "job failed")
				}
			}
		}
		r.mu.Lock()
		r.jobs = append(r.jobs, job)
		r.mu.Unlock()
	}
	return nil
}

func ownedBy(refs []metav1.OwnerReference, kind, name string) bool {
	for _, o := range refs {
		if o.Kind == kind && o.Name == name {
			return true
		}
	}
	return false
}
