package main

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestPerNode(t *testing.T) {
	owned := func(kind string, controller bool) *corev1.Pod {
		c := controller
		return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "p", OwnerReferences: []metav1.OwnerReference{{Kind: kind, Name: "x", Controller: &c}}}}
	}
	for _, c := range []struct {
		pod  *corev1.Pod
		want bool
	}{
		{owned("DaemonSet", true), true},
		{owned("Node", true), true},            // a static pod's mirror
		{owned("InstanceManager", true), true}, // Longhorn's, one per node
		{owned("ReplicaSet", true), false},
		{owned("DaemonSet", false), false},
		{&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "bare"}}, false},
	} {
		if got := toPod(c.pod, nil).PerNode; got != c.want {
			kind := "none"
			if len(c.pod.OwnerReferences) > 0 {
				kind = c.pod.OwnerReferences[0].Kind
			}
			t.Errorf("owner %s: perNode %v, want %v", kind, got, c.want)
		}
	}
}

func TestContainers(t *testing.T) {
	always := corev1.ContainerRestartPolicyAlways
	p := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Namespace: "web", Name: "site-1"},
		Spec: corev1.PodSpec{
			InitContainers: []corev1.Container{
				{Name: "migrate"}, // runs once: not shown
				{Name: "proxy", RestartPolicy: &always},
			},
			Containers: []corev1.Container{{
				Name: "site", Image: "site:1",
				Resources: corev1.ResourceRequirements{
					Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("100m"), corev1.ResourceMemory: resource.MustParse("64Mi")},
					Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("128Mi")},
				},
			}},
		},
		Status: corev1.PodStatus{
			ContainerStatuses:     []corev1.ContainerStatus{{Name: "site", Ready: true, RestartCount: 2, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}},
			InitContainerStatuses: []corev1.ContainerStatus{{Name: "proxy", State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}}}},
		},
	}
	use := map[string]map[string][2]int64{"web/site-1": {"site": {40, 50 << 20}, "proxy": {2, 10 << 20}}}
	got := toPod(p, use)
	if got.CPU != 42 || got.Memory != 60<<20 || len(got.Containers) != 2 {
		t.Fatalf("pod: %+v", got)
	}
	px, site := got.Containers[0], got.Containers[1]
	if !px.Sidecar || px.State != "waiting" || px.Reason != "CrashLoopBackOff" || px.Memory != 10<<20 {
		t.Errorf("sidecar: %+v", px)
	}
	if site.Sidecar || !site.Ready || site.State != "running" || site.Restarts != 2 ||
		site.CPURequest != 100 || site.CPULimit != 0 || site.MemoryRequest != 64<<20 || site.MemoryLimit != 128<<20 {
		t.Errorf("site: %+v", site)
	}
}

func TestServicePods(t *testing.T) {
	pod := func(name string, l map[string]string, phase corev1.PodPhase) corev1.Pod {
		return corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "web", Name: name, Labels: l}, Status: corev1.PodStatus{Phase: phase}}
	}
	pods := []corev1.Pod{
		pod("a", map[string]string{"app": "site"}, corev1.PodRunning),
		pod("b", map[string]string{"app": "other"}, corev1.PodRunning),
		pod("c", map[string]string{"app": "site"}, corev1.PodSucceeded),
	}
	s := toService(&corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "web", Name: "site"}, Spec: corev1.ServiceSpec{Selector: map[string]string{"app": "site"}}}, pods)
	if len(s.Pods) != 1 || s.Pods[0] != "a" {
		t.Errorf("pods: %v", s.Pods)
	}
}

func TestParseGVR(t *testing.T) {
	for in, want := range map[string]string{
		"":                              "<nil>",
		"example.com/v1alpha1/forwards": "example.com/v1alpha1, Resource=forwards",
		"v1/configmaps":                 "/v1, Resource=configmaps",
	} {
		g, err := parseGVR(in)
		got := "<nil>"
		if g != nil {
			got = g.String()
		}
		if err != nil || got != want {
			t.Errorf("%q: %s %v, want %s", in, got, err, want)
		}
	}
	if _, err := parseGVR("forwards"); err == nil {
		t.Error("a bare resource should be an error")
	}
}

func TestPodVolumes(t *testing.T) {
	p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "db-0", Namespace: "a"}, Spec: corev1.PodSpec{Volumes: []corev1.Volume{
		{Name: "data", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "data-db-0"}}},
		{Name: "config", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{}}},
		{Name: "scratch", VolumeSource: corev1.VolumeSource{Ephemeral: &corev1.EphemeralVolumeSource{}}},
	}}}
	got := toPod(p, nil).Volumes
	if len(got) != 2 || got[0] != "data-db-0" || got[1] != "db-0-scratch" {
		t.Errorf("volumes = %v", got)
	}
}
