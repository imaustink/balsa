package main

import (
	"context"
	"errors"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

var providerKinds = map[schema.GroupVersionResource]string{
	gvrIssuer: "IssuerList", gvrClusterIssuer: "ClusterIssuerList",
	gvrSecretStore: "SecretStoreList", gvrClusterStore: "ClusterSecretStoreList", gvrXPProvider: "ProviderList",
}

// cpod is a controller's running pod.
func cpod(ns, name string, labels map[string]string, img string, args ...string) corev1.Pod {
	return corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name, Labels: labels},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "c", Image: img, Args: args}}},
		Status:     corev1.PodStatus{Phase: corev1.PodRunning, Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}},
	}
}

func providerCluster(objs ...runtime.Object) *Kube {
	return &Kube{cs: fake.NewSimpleClientset(), dyn: dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), providerKinds, objs...)}
}

func links(ps []Provider) string {
	var out []string
	for _, p := range ps {
		for _, l := range p.Links {
			s := p.Name + " " + l.Service + " <- " + l.Namespace + "/" + l.Controller + " (" + l.What + ")"
			if !l.Ready {
				s += " NOT READY: " + l.Error
			}
			out = append(out, s)
		}
	}
	return strings.Join(out, "\n")
}

func TestProviders(t *testing.T) {
	notReady := cpod("ack-system", "ack-iam-controller-x-1", map[string]string{"app.kubernetes.io/instance": "ack-iam-controller"}, "public.ecr.aws/aws-controllers-k8s/iam-controller:1.12.0")
	notReady.Status.Conditions = nil
	annotated := cpod("tunnel", "cloudflared-6d9f-abcde", map[string]string{"pod-template-hash": "6d9f"}, "cloudflare/cloudflared:2025.1.0")
	annotated.Annotations = map[string]string{annProvider: "Cloudflare", annProviderService: "Tunnel", annProviderWhat: "the public hostnames"}
	done := cpod("x", "old-external-dns", nil, "registry.k8s.io/external-dns/external-dns:v0.24.0", "--provider=aws")
	done.Status.Phase = corev1.PodSucceeded
	pods := []corev1.Pod{
		cpod("external-dns", "external-dns-1", map[string]string{"app.kubernetes.io/instance": "external-dns"}, "registry.k8s.io/external-dns/external-dns:v0.24.0",
			"--source=crd", "--domain-filter=example.com", "--provider=aws"),
		cpod("dns2", "edns-cf", map[string]string{"app": "edns-cf"}, "registry.k8s.io/external-dns/external-dns:v0.24.0", "--provider", "cloudflare"),
		cpod("dns3", "edns-local", map[string]string{"app": "edns-local"}, "registry.k8s.io/external-dns/external-dns:v0.24.0", "--provider=rfc2136"),
		cpod("dns4", "edns-odd", map[string]string{"app": "edns-odd"}, "registry.k8s.io/external-dns/external-dns:v0.24.0", "--provider=gandi"),
		cpod("ack-system", "ack-s3-controller-x-1", map[string]string{"app.kubernetes.io/instance": "ack-s3-controller"}, "public.ecr.aws/aws-controllers-k8s/s3-controller:1.16.0"),
		notReady, annotated, done,
		cpod("cert-manager", "cert-manager-1", map[string]string{"app.kubernetes.io/name": "cert-manager", "app.kubernetes.io/component": "controller", "app.kubernetes.io/instance": "cert-manager"}, "quay.io/jetstack/cert-manager-controller:v1.21.3"),
		cpod("cert-manager", "cert-manager-webhook-1", map[string]string{"app.kubernetes.io/name": "webhook", "app.kubernetes.io/component": "webhook"}, "quay.io/jetstack/cert-manager-webhook:v1.21.3"),
		cpod("external-secrets", "external-secrets-1", map[string]string{"app.kubernetes.io/name": "external-secrets", "app.kubernetes.io/instance": "external-secrets"}, "ghcr.io/external-secrets/external-secrets:v2.15.0"),
		cpod("crossplane-system", "provider-aws-s3-abc-1", map[string]string{"pkg.crossplane.io/provider": "provider-aws-s3", "pkg.crossplane.io/revision": "provider-aws-s3-abc"}, "xpkg.upbound.io/upbound/provider-aws-s3:v1"),
		cpod("web", "plain-1", map[string]string{"app": "plain"}, "nginx:1.29"),
	}
	acme := func(name, server string, ready bool, solvers ...map[string]any) runtime.Object {
		st := map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": map[bool]string{true: "True", false: "False"}[ready], "message": "account not registered"}}}
		ss := []any{}
		for _, s := range solvers {
			ss = append(ss, s)
		}
		return obj("cert-manager.io/v1", "ClusterIssuer", "", name, map[string]any{"spec": map[string]any{"acme": map[string]any{"server": server, "solvers": ss}}, "status": st})
	}
	store := func(kind, ns, name string, provider map[string]any) runtime.Object {
		return obj("external-secrets.io/v1", kind, ns, name, map[string]any{"spec": map[string]any{"provider": provider}, "status": readyStatus})
	}
	k := providerCluster(
		acme("letsencrypt-dns01", "https://acme-v02.api.letsencrypt.org/directory", true, map[string]any{"dns01": map[string]any{"route53": map[string]any{"region": "us-west-2"}}}),
		acme("letsencrypt-prod", "https://acme-v02.api.letsencrypt.org/directory", true, map[string]any{"http01": map[string]any{"ingress": map[string]any{}}}),
		acme("staging", "https://acme-staging-v02.api.letsencrypt.org/directory", false, map[string]any{"dns01": map[string]any{"cloudflare": map[string]any{}}}),
		obj("cert-manager.io/v1", "ClusterIssuer", "", "selfsigned", map[string]any{"spec": map[string]any{"selfSigned": map[string]any{}}}),
		obj("cert-manager.io/v1", "Issuer", "web", "zero", map[string]any{"spec": map[string]any{"acme": map[string]any{"server": "https://acme.zerossl.com/v2/DV90"}}, "status": readyStatus}),
		store("ClusterSecretStore", "", "vault", map[string]any{"vault": map[string]any{"server": "https://vault.vault.svc:8200"}}),
		store("ClusterSecretStore", "", "hcp", map[string]any{"vault": map[string]any{"server": "https://vault.example.net"}}),
		store("ClusterSecretStore", "", "aws-sm", map[string]any{"aws": map[string]any{"service": "SecretsManager"}}),
		store("SecretStore", "web", "aws-ps", map[string]any{"aws": map[string]any{"service": "ParameterStore"}}),
		store("ClusterSecretStore", "", "op", map[string]any{"onepassword": map[string]any{}}),
		store("ClusterSecretStore", "", "k8s", map[string]any{"kubernetes": map[string]any{}}),
		obj("pkg.crossplane.io/v1", "Provider", "", "provider-aws-s3", map[string]any{"spec": map[string]any{"package": "xpkg.upbound.io/upbound/provider-aws-s3:v1"},
			"status": map[string]any{"conditions": []any{map[string]any{"type": "Healthy", "status": "False", "message": "crash"}}}}),
		obj("pkg.crossplane.io/v1", "Provider", "", "provider-kubernetes", map[string]any{"spec": map[string]any{"package": "xpkg.upbound.io/crossplane-contrib/provider-kubernetes:v0.15.0"}}),
		obj("pkg.crossplane.io/v1", "Provider", "", "provider-gcp", map[string]any{"spec": map[string]any{"package": "xpkg.upbound.io/upbound/provider-gcp:v1"}}),
	)
	ps, err := k.providers(context.Background(), pods)
	if err != nil {
		t.Fatal(err)
	}
	want := `1Password Connect <- external-secrets/external-secrets (secrets (op))
AWS IAM <- ack-system/ack-iam-controller (AWS Controllers for Kubernetes) NOT READY: pod ack-iam-controller-x-1 isn't ready
AWS Parameter Store <- external-secrets/external-secrets (secrets (aws-ps))
AWS Route 53 <- cert-manager/cert-manager (DNS-01 challenges (letsencrypt-dns01))
AWS Route 53 <- external-dns/external-dns (DNS records for example.com)
AWS S3 <- ack-system/ack-s3-controller (AWS Controllers for Kubernetes)
AWS S3 <- crossplane-system/provider-aws-s3 (Crossplane) NOT READY: crash
AWS Secrets Manager <- external-secrets/external-secrets (secrets (aws-sm))
Cloudflare DNS <- cert-manager/cert-manager (DNS-01 challenges (staging)) NOT READY: account not registered
Cloudflare DNS <- dns2/edns-cf (DNS records)
Cloudflare Tunnel <- tunnel/cloudflared (the public hostnames)
Google Cloud all services <- /provider-gcp (Crossplane)
HashiCorp Vault vault.example.net <- external-secrets/external-secrets (secrets (hcp))
Let's Encrypt ACME (staging) <- cert-manager/cert-manager (certificates (staging)) NOT READY: account not registered
Let's Encrypt ACME <- cert-manager/cert-manager (certificates (letsencrypt-dns01); certificates (letsencrypt-prod))
ZeroSSL ACME <- cert-manager/cert-manager (certificates (zero))
gandi DNS <- dns4/edns-odd (DNS records)`
	if got := links(ps); got != want {
		t.Errorf("got:\n%s\n\nwant:\n%s", got, want)
	}
	for _, p := range ps {
		if p.ID == "aws" {
			for _, l := range p.Links {
				if l.Controller == "external-dns" && (len(l.Pods) != 1 || l.Pods[0] != "external-dns-1") {
					t.Errorf("pods: %v", l.Pods)
				}
			}
		}
	}
}

func TestProvidersAbsentAndFailing(t *testing.T) {
	k := providerCluster()
	dyn := k.dyn.(*dynamicfake.FakeDynamicClient)
	dyn.PrependReactor("list", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewNotFound(a.GetResource().GroupResource(), "")
	})
	if ps, err := k.providers(context.Background(), nil); err != nil || len(ps) != 0 {
		t.Errorf("none installed: %v %v", ps, err)
	}
	dyn.PrependReactor("list", "clusterissuers", func(a k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("forbidden")
	})
	if _, err := k.providers(context.Background(), nil); err == nil || err.Error() != "cert-manager: forbidden" {
		t.Errorf("err: %v", err)
	}
}

func TestControllerNamesAndFlags(t *testing.T) {
	p := func(name string, labels map[string]string) *corev1.Pod {
		return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, Labels: labels}}
	}
	for _, c := range []struct {
		pod  *corev1.Pod
		want string
	}{
		{p("x-1", map[string]string{"app.kubernetes.io/instance": "inst", "app": "a"}), "inst"},
		{p("x-1", map[string]string{"app": "a"}), "a"},
		{p("web-6d9f-abcde", map[string]string{"pod-template-hash": "6d9f"}), "web"},
		{p("vault-0", nil), "vault"},
		{p("solo", nil), "solo"},
	} {
		if got := controllerName(c.pod); got != c.want {
			t.Errorf("%s: %s", c.pod.Name, got)
		}
	}
	if got := argFlag([]string{"--a=1", "--a", "2", "--b=3", "--a"}, "a"); strings.Join(got, ",") != "1,2" {
		t.Errorf("argFlag: %v", got)
	}
	for in, want := range map[string]bool{"https://vault.vault.svc:8200": true, "http://vault:8200": true, "https://vault.vault.svc.cluster.local": true, "https://vault.example.net": false, "": true} {
		if inCluster(in) != want {
			t.Errorf("inCluster(%q)", in)
		}
	}
	if id, svc := acmeCA("https://acme.example.org/dir"); id != "acme.example.org" || svc != "ACME" {
		t.Errorf("acmeCA: %s %s", id, svc)
	}
	if id, _ := acmeCA("https://dv.acme-v02.api.pki.goog/directory"); id != "google-trust" {
		t.Errorf("google: %s", id)
	}
	if id, _ := acmeCA("https://api.buypass.com/acme/directory"); id != "buypass" {
		t.Errorf("buypass: %s", id)
	}
}
