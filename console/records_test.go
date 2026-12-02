package main

import (
	"context"
	"fmt"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime"
	k8stesting "k8s.io/client-go/testing"
)

func TestRecords(t *testing.T) {
	ep := obj("externaldns.k8s.io/v1alpha1", "DNSEndpoint", "external-dns", "public", map[string]any{
		"spec": map[string]any{"endpoints": []any{
			map[string]any{"dnsName": "www.example.com.", "recordType": "cname", "recordTTL": int64(300), "targets": []any{"lab.example.com."}},
			map[string]any{"dnsName": "lab.example.com", "recordType": "A", "targets": []any{"198.51.100.1"}},
			map[string]any{"recordType": "A"},
		}},
		"status": map[string]any{"observedGeneration": int64(1)},
	})
	ep.SetGeneration(2)
	k := &Kube{dyn: fakeDynamic(ep)}
	r, err := k.records(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(r); got != "[{lab.example.com A [198.51.100.1] 0 external-dns/public false} {www.example.com CNAME [lab.example.com] 300 external-dns/public false}]" {
		t.Errorf("records: %s", got)
	}
	// No external-dns: nothing, and no warning.
	dyn := fakeDynamic()
	dyn.PrependReactor("list", "dnsendpoints", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewNotFound(gvrDNSEndpoint.GroupResource(), "")
	})
	if r, err := (&Kube{dyn: dyn}).records(context.Background()); r != nil || err != nil {
		t.Errorf("no CRD: %v %v", r, err)
	}
	// The demo keeps some.
	s, _ := newDemo().Snapshot(context.Background())
	if len(s.Records) < 5 || s.Records[0].Name == "" {
		t.Errorf("demo records: %+v", s.Records)
	}
}
