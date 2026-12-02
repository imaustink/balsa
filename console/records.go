package main

import (
	"context"
	"sort"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// The public DNS records the cluster keeps (external-dns's DNSEndpoints):
// what each name points to, so the grid can show a CNAME to an A record
// to the router or the ingress. Records an Ingress or Service annotation
// makes, or ones outside git, aren't objects and aren't shown.

var gvrDNSEndpoint = schema.GroupVersionResource{Group: "externaldns.k8s.io", Version: "v1alpha1", Resource: "dnsendpoints"}

// DNSRecord is one record of a DNSEndpoint.
type DNSRecord struct {
	Name    string   `json:"name"`
	Type    string   `json:"type"` // A, AAAA, CNAME, TXT, ...
	Targets []string `json:"targets"`
	TTL     int64    `json:"ttl,omitempty"`
	// The DNSEndpoint it's in (namespace/name), and whether external-dns
	// has seen its latest version.
	Endpoint string `json:"endpoint"`
	Synced   bool   `json:"synced"`
}

func (k *Kube) records(ctx context.Context) ([]DNSRecord, error) {
	l, err := k.dyn.Resource(gvrDNSEndpoint).Namespace("").List(ctx, metav1.ListOptions{})
	if apierrors.IsNotFound(err) {
		return nil, nil // no external-dns CRD: no records, and nothing wrong
	}
	if err != nil {
		return nil, err
	}
	return toRecords(l.Items), nil
}

func toRecords(items []unstructured.Unstructured) []DNSRecord {
	var out []DNSRecord
	for _, u := range items {
		gen := u.GetGeneration()
		seen, _, _ := unstructured.NestedInt64(u.Object, "status", "observedGeneration")
		for _, e := range nestedList(u.Object, "spec", "endpoints") {
			r := DNSRecord{
				Name: strings.TrimSuffix(s(e, "dnsName"), "."), Type: strings.ToUpper(s(e, "recordType")),
				TTL: i64(e, "recordTTL"), Endpoint: u.GetNamespace() + "/" + u.GetName(), Synced: gen == 0 || seen >= gen,
			}
			if ts, ok := e["targets"].([]any); ok {
				for _, t := range ts {
					if str, ok := t.(string); ok {
						r.Targets = append(r.Targets, strings.TrimSuffix(str, "."))
					}
				}
			}
			if r.Name != "" {
				out = append(out, r)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].Type < out[j].Type
	})
	return out
}
