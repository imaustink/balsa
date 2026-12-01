package main

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

var backupKinds = map[schema.GroupVersionResource]string{
	gvrLHTarget: "BackupTargetList", gvrLHRecurring: "RecurringJobList", gvrLHVolume: "VolumeList", gvrLHBackup: "BackupList",
	gvrPGCluster: "ClusterList", gvrPGScheduled: "ScheduledBackupList", gvrPGBackup: "BackupList", gvrObjectStore: "ObjectStoreList",
}

func backupCluster(t *testing.T, dynObjs []runtime.Object, typed ...runtime.Object) *Kube {
	t.Helper()
	return &Kube{
		cs:        fake.NewSimpleClientset(typed...),
		dyn:       dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), backupKinds, dynObjs...),
		backupCfg: BackupConfig{Endpoint: "https://acct.r2.cloudflarestorage.com", Bucket: "homelab-backups"},
	}
}

func TestBackupsAll(t *testing.T) {
	ts := func(s string) string { return s }
	lh := "longhorn.io/v1beta2"
	failedBackup := obj(lh, "Backup", "longhorn-system", "backup-old", map[string]any{
		"labels": map[string]any{"backup-volume": "pvc-data"},
		"status": map[string]any{"state": "Error", "error": "proxy refused"},
	})
	failedBackup.SetCreationTimestamp(metav1.NewTime(time.Date(2026, 11, 29, 5, 0, 0, 0, time.UTC)))
	newFail := obj(lh, "Backup", "longhorn-system", "backup-new", map[string]any{
		"labels": map[string]any{"backup-volume": "pvc-other"},
		"status": map[string]any{"state": "Error"},
	})
	newFail.SetCreationTimestamp(metav1.NewTime(time.Date(2026, 11, 30, 5, 0, 0, 0, time.UTC)))
	dyn := []runtime.Object{
		obj(lh, "BackupTarget", "longhorn-system", "default", map[string]any{
			"spec":   map[string]any{"backupTargetURL": "s3://homelab-backups@auto/longhorn/"},
			"status": map[string]any{"available": true},
		}),
		obj(lh, "RecurringJob", "longhorn-system", "nightly-backups", map[string]any{
			"spec": map[string]any{"task": "backup", "cron": "0 5 * * *", "retain": int64(7), "groups": []any{"backup"}},
		}),
		obj(lh, "RecurringJob", "longhorn-system", "trim", map[string]any{"spec": map[string]any{"task": "filesystem-trim", "groups": []any{"default"}}}),
		obj(lh, "Volume", "longhorn-system", "pvc-data", map[string]any{
			"labels": map[string]any{"recurring-job-group.longhorn.io/backup": "enabled", "recurring-job.longhorn.io/source": "enabled"},
			"status": map[string]any{
				"lastBackupAt":     ts("2026-11-30T05:01:00Z"),
				"kubernetesStatus": map[string]any{"namespace": "reader", "pvcName": "reader-data", "workloadsStatus": []any{map[string]any{"podName": "reader-abc"}}},
			},
		}),
		obj(lh, "Volume", "longhorn-system", "pvc-other", map[string]any{
			"labels": map[string]any{"recurring-job.longhorn.io/nightly-backups": "enabled"},
			"status": map[string]any{"lastBackupAt": ts("2026-11-29T05:01:00Z"), "kubernetesStatus": map[string]any{"namespace": "wiki", "pvcName": "wiki-files"}},
		}),
		obj(lh, "Volume", "longhorn-system", "pvc-none", map[string]any{"status": map[string]any{"kubernetesStatus": map[string]any{"namespace": "x", "pvcName": "x"}}}),
		failedBackup, newFail,

		obj("postgresql.cnpg.io/v1", "Cluster", "reader", "reader-postgres", map[string]any{
			"spec":   map[string]any{"plugins": []any{map[string]any{"name": "barman-cloud.cloudnative-pg.io", "isWALArchiver": true, "parameters": map[string]any{"barmanObjectName": "reader-backups"}}}},
			"status": map[string]any{"conditions": []any{map[string]any{"type": "ContinuousArchiving", "status": "False", "message": "403 Forbidden"}}},
		}),
		obj("postgresql.cnpg.io/v1", "Cluster", "old", "old-pg", map[string]any{
			"spec": map[string]any{"backup": map[string]any{"retentionPolicy": "7d", "barmanObjectStore": map[string]any{"destinationPath": "s3://elsewhere/pg", "endpointURL": "https://s3.us-east-1.amazonaws.com"}}},
		}),
		obj("postgresql.cnpg.io/v1", "Cluster", "nobackup", "plain", map[string]any{"spec": map[string]any{}}),
		obj("barmancloud.cnpg.io/v1", "ObjectStore", "reader", "reader-backups", map[string]any{
			"spec": map[string]any{"retentionPolicy": "30d", "configuration": map[string]any{"destinationPath": "s3://homelab-backups/cnpg/reader", "endpointURL": "https://acct.r2.cloudflarestorage.com"}},
		}),
		obj("postgresql.cnpg.io/v1", "ScheduledBackup", "reader", "reader-postgres", map[string]any{
			"spec": map[string]any{"schedule": "0 30 2 * * *", "cluster": map[string]any{"name": "reader-postgres"}},
		}),
		obj("postgresql.cnpg.io/v1", "ScheduledBackup", "old", "old-pg", map[string]any{
			"spec": map[string]any{"schedule": "0 0 1 * * *", "suspend": true, "cluster": map[string]any{"name": "old-pg"}},
		}),
		obj("postgresql.cnpg.io/v1", "Backup", "reader", "b1", map[string]any{
			"spec": map[string]any{"cluster": map[string]any{"name": "reader-postgres"}}, "status": map[string]any{"phase": "completed", "stoppedAt": "2026-11-30T02:31:00Z"},
		}),
		obj("postgresql.cnpg.io/v1", "Backup", "reader", "b0", map[string]any{
			"spec": map[string]any{"cluster": map[string]any{"name": "reader-postgres"}}, "status": map[string]any{"phase": "failed", "stoppedAt": "2026-11-29T02:31:00Z", "error": "old"},
		}),
		obj("postgresql.cnpg.io/v1", "Backup", "old", "o1", map[string]any{
			"spec": map[string]any{"cluster": map[string]any{"name": "old-pg"}}, "status": map[string]any{"phase": "failed", "error": "no credentials"},
		}),
	}
	ok := metav1.NewTime(time.Date(2026, 11, 30, 4, 31, 0, 0, time.UTC))
	cj := &batchv1.CronJob{
		ObjectMeta: metav1.ObjectMeta{Namespace: "vault", Name: "vault-snapshot", Annotations: map[string]string{
			annBackup: "vault/", annBackupRetention: "newest 30", annBackupSource: "app.kubernetes.io/name=vault",
		}},
		Spec:   batchv1.CronJobSpec{Schedule: "30 4 * * *"},
		Status: batchv1.CronJobStatus{LastSuccessfulTime: &ok},
	}
	yes := true
	other := &batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Namespace: "x", Name: "cleanup"}, Spec: batchv1.CronJobSpec{Schedule: "@daily"}}
	elsewhere := &batchv1.CronJob{
		ObjectMeta: metav1.ObjectMeta{Namespace: "media", Name: "dump", Annotations: map[string]string{annBackup: "s3://media-bucket/dumps"}},
		Spec:       batchv1.CronJobSpec{Schedule: "@weekly", Suspend: &yes},
	}
	failedRun := &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{Namespace: "media", Name: "dump-1", OwnerReferences: []metav1.OwnerReference{{Kind: "CronJob", Name: "dump"}}},
		Status: batchv1.JobStatus{Conditions: []batchv1.JobCondition{{
			Type: batchv1.JobFailed, Status: corev1.ConditionTrue, Message: "BackoffLimitExceeded",
			LastTransitionTime: metav1.NewTime(time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)),
		}}},
	}
	oldRun := &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{Namespace: "vault", Name: "vault-snapshot-0", OwnerReferences: []metav1.OwnerReference{{Kind: "CronJob", Name: "vault-snapshot"}}},
		Status: batchv1.JobStatus{Conditions: []batchv1.JobCondition{{
			Type: batchv1.JobFailed, Status: corev1.ConditionTrue, Reason: "DeadlineExceeded",
			LastTransitionTime: metav1.NewTime(time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)),
		}}},
	}
	k := backupCluster(t, dyn, cj, other, elsewhere, failedRun, oldRun)
	pods := []corev1.Pod{
		{ObjectMeta: metav1.ObjectMeta{Namespace: "cnpg-system", Name: "cnpg-op", Labels: map[string]string{"app.kubernetes.io/name": "cloudnative-pg"}}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "reader", Name: "reader-postgres-1", Labels: map[string]string{"cnpg.io/cluster": "reader-postgres"}}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "reader", Name: "reader-postgres-1-initdb", Labels: map[string]string{"cnpg.io/cluster": "reader-postgres", "cnpg.io/jobRole": "initdb"}}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "vault", Name: "vault-0", Labels: map[string]string{"app.kubernetes.io/name": "vault"}}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "vault", Name: "vault-configurer", Labels: map[string]string{"app.kubernetes.io/name": "vault-configurer"}}},
	}
	b, err := k.backups(context.Background(), pods)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, tg := range b.Targets {
		ids = append(ids, tg.ID+"="+tg.Provider)
	}
	if got := strings.Join(ids, " "); got != "homelab-backups=Cloudflare R2 media-bucket=S3 s3.us-east-1.amazonaws.com/elsewhere=AWS S3" {
		t.Errorf("targets: %s", got)
	}
	by := map[string]BackupJob{}
	for _, j := range b.Jobs {
		by[j.Namespace+"/"+j.Name] = j
	}
	if len(b.Jobs) != 6 {
		t.Fatalf("jobs: %+v", b.Jobs)
	}
	v := by["reader/reader-data"]
	if v.Controller != "longhorn" || v.ControllerNamespace != "longhorn-system" || v.Kind != "volume" || v.Target != "homelab-backups" ||
		v.Path != "longhorn/" || v.Schedule != "0 5 * * *" || v.Retention != "7 backups" || v.Via != "nightly-backups" ||
		len(v.Pods) != 1 || v.Pods[0] != "reader-abc" || v.LastSuccess == nil || v.Error != "" {
		t.Errorf("volume: %+v", v)
	}
	if w := by["wiki/wiki-files"]; w.Error != "backup failed" || w.LastFailure == nil {
		t.Errorf("failed volume: %+v", w)
	}
	db := by["reader/reader-postgres"]
	if db.Controller != "cloudnative-pg" || db.ControllerNamespace != "cnpg-system" || db.Path != "cnpg/reader" || db.Retention != "30d" ||
		!db.Continuous || db.Schedule != "0 30 2 * * *" || db.LastSuccess == nil || db.LastFailure != nil ||
		db.Error != "WAL archiving: 403 Forbidden" || len(db.Pods) != 1 {
		t.Errorf("database: %+v", db)
	}
	old := by["old/old-pg"]
	if old.Target != "s3.us-east-1.amazonaws.com/elsewhere" || old.Schedule != "0 0 1 * * * (suspended)" || old.Error != "no credentials" || old.LastFailure == nil {
		t.Errorf("old database: %+v", old)
	}
	vs := by["vault/vault-snapshot"]
	if vs.Controller != "cronjob" || vs.Kind != "snapshot" || vs.Path != "vault/" || vs.Retention != "newest 30" || vs.Target != "homelab-backups" ||
		vs.Error != "" || len(vs.Pods) != 1 || vs.Pods[0] != "vault-0" {
		t.Errorf("vault: %+v", vs)
	}
	d := by["media/dump"]
	if d.Target != "media-bucket" || d.Path != "dumps" || d.Schedule != "@weekly (suspended)" || d.Error != "BackoffLimitExceeded" {
		t.Errorf("dump: %+v", d)
	}
}

func TestBackupsNoneInstalled(t *testing.T) {
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), backupKinds)
	dyn.PrependReactor("list", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewNotFound(a.GetResource().GroupResource(), "")
	})
	k := &Kube{cs: fake.NewSimpleClientset(), dyn: dyn}
	// Not installed isn't worth a warning, and there's nothing to draw.
	if b, err := k.backups(context.Background(), nil); b != nil || err != nil {
		t.Errorf("want nil, got %+v (%v)", b, err)
	}
	// One that fails some other way is.
	dyn.PrependReactor("list", "clusters", func(a k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("boom")
	})
	if _, err := k.backups(context.Background(), nil); err == nil || err.Error() != "cloudnative-pg: boom" {
		t.Errorf("err: %v", err)
	}
}

func TestBackupTargetUnavailable(t *testing.T) {
	lh := "longhorn.io/v1beta2"
	k := backupCluster(t, []runtime.Object{
		obj(lh, "BackupTarget", "longhorn-system", "default", map[string]any{
			"spec":   map[string]any{"backupTargetURL": "s3://homelab-backups@auto/longhorn/"},
			"status": map[string]any{"available": false, "conditions": []any{map[string]any{"type": "Unavailable", "status": "True", "message": "bad credentials"}}},
		}),
		obj(lh, "RecurringJob", "longhorn-system", "everything", map[string]any{"spec": map[string]any{"task": "backup", "cron": "@daily", "groups": []any{"default"}}}),
		obj(lh, "Volume", "longhorn-system", "pvc-a", map[string]any{"status": map[string]any{"kubernetesStatus": map[string]any{"namespace": "a", "pvcName": "a-data"}}}),
	})
	b, err := k.backups(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Targets) != 1 || b.Targets[0].Error != "Longhorn: bad credentials" {
		t.Errorf("targets: %+v", b.Targets)
	}
	if len(b.Jobs) != 1 || b.Jobs[0].Error != "backup target: bad credentials" || b.Jobs[0].Retention != "" {
		t.Errorf("jobs: %+v", b.Jobs)
	}
}

func TestProviderName(t *testing.T) {
	for in, want := range map[string]string{
		"":                                       "S3",
		"https://x.r2.cloudflarestorage.com":     "Cloudflare R2",
		"https://s3.eu-west-1.amazonaws.com":     "AWS S3",
		"https://s3.us-west-004.backblazeb2.com": "Backblaze B2",
		"http://minio.minio.svc:9000":            "MinIO",
		"https://s3.example.net":                 "s3.example.net",
		"nas.lan:9000":                           "nas.lan:9000",
	} {
		if got := providerName(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func TestEndpointHost(t *testing.T) {
	for in, want := range map[string]string{"https://X.r2.cloudflarestorage.com/": "x.r2.cloudflarestorage.com", "http://minio:9000": "minio:9000", "": ""} {
		if got := endpointHost(in); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
	r := &backupReader{cfg: BackupConfig{Endpoint: "https://acct.r2.cloudflarestorage.com", Bucket: "b"}, targets: map[string]*BackupTarget{}}
	if a, b := r.target("b", "https://ACCT.r2.cloudflarestorage.com/"), r.target("b", ""); a != "b" || b != "b" || len(r.targets) != 1 {
		t.Errorf("one bucket, two spellings: %q %q %d", a, b, len(r.targets))
	}
}

func TestS3Bucket(t *testing.T) {
	for in, want := range map[string][2]string{
		"s3://b@us-east-1/longhorn/": {"b", "longhorn/"},
		"s3://b/cnpg/x":              {"b", "cnpg/x"},
		"s3://b":                     {"b", ""},
		"nfs://x/y":                  {"", ""},
	} {
		if b, p := s3Bucket(in); b != want[0] || p != want[1] {
			t.Errorf("%q: %q %q", in, b, p)
		}
	}
}

func TestInRecurringJob(t *testing.T) {
	if !inRecurringJob(nil, "j", []string{"default"}) {
		t.Error("an unlabelled volume is in default")
	}
	if inRecurringJob(map[string]string{"recurring-job-group.longhorn.io/backup": "enabled"}, "j", []string{"default"}) {
		t.Error("a labelled volume leaves default")
	}
	if !inRecurringJob(map[string]string{"recurring-job.longhorn.io/source": "enabled"}, "j", []string{"default"}) {
		t.Error("source alone isn't a job label")
	}
	if inRecurringJob(map[string]string{"recurring-job-group.longhorn.io/backup": "disabled"}, "j", []string{"backup"}) {
		t.Error("disabled isn't in")
	}
}
