package main

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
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
		{owned("Node", true), true}, // a static pod's mirror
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
