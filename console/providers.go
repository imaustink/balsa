package main

import (
	"context"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Provider is a service outside the cluster that controllers in it talk to:
// a cloud (AWS, Cloudflare, ...), a certificate authority, a secret store.
// Backup buckets are drawn on their own (Backups).
type Provider struct {
	ID    string         `json:"id"` // aws, letsencrypt, cloudflare, ...
	Name  string         `json:"name"`
	Links []ProviderLink `json:"links"`
}

// ProviderLink is one controller's use of a provider.
type ProviderLink struct {
	// The controller: its namespace, a name for it, its pods.
	Namespace  string   `json:"namespace"`
	Controller string   `json:"controller"`
	Pods       []string `json:"pods,omitempty"`
	// Which of the provider's services (Route 53, ACME, S3, ...), and what
	// for.
	Service string `json:"service"`
	What    string `json:"what,omitempty"`
	Ready   bool   `json:"ready"`
	Error   string `json:"error,omitempty"`
}

// The annotations a pod carries to say what it talks to, for controllers the
// console can't recognize.
const (
	annProvider        = "balsa.imaustink.github.io/provider"         // the provider's name: "Cloudflare"
	annProviderService = "balsa.imaustink.github.io/provider-service" // "Tunnel"
	annProviderWhat    = "balsa.imaustink.github.io/provider-what"    // "the public hostnames"
)

var (
	gvrIssuer        = schema.GroupVersionResource{Group: "cert-manager.io", Version: "v1", Resource: "issuers"}
	gvrClusterIssuer = schema.GroupVersionResource{Group: "cert-manager.io", Version: "v1", Resource: "clusterissuers"}
	gvrSecretStore   = schema.GroupVersionResource{Group: "external-secrets.io", Version: "v1", Resource: "secretstores"}
	gvrClusterStore  = schema.GroupVersionResource{Group: "external-secrets.io", Version: "v1", Resource: "clustersecretstores"}
	gvrXPProvider    = schema.GroupVersionResource{Group: "pkg.crossplane.io", Version: "v1", Resource: "providers"}
)

// vendors: an id, its name.
var vendors = map[string]string{
	"aws": "AWS", "cloudflare": "Cloudflare", "gcp": "Google Cloud", "azure": "Azure",
	"digitalocean": "DigitalOcean", "letsencrypt": "Let's Encrypt", "zerossl": "ZeroSSL",
	"buypass": "Buypass", "google-trust": "Google Trust Services", "1password": "1Password",
	"bitwarden": "Bitwarden", "doppler": "Doppler", "infisical": "Infisical", "akeyless": "Akeyless",
	"hashicorp": "HashiCorp Vault", "github": "GitHub", "hetzner": "Hetzner", "linode": "Linode",
	"ovh": "OVHcloud", "scaleway": "Scaleway", "vultr": "Vultr", "porkbun": "Porkbun", "namecheap": "Namecheap",
}

// dnsVendors: a DNS provider's name, as external-dns and cert-manager's
// DNS-01 solvers call it, to its vendor and service.
var dnsVendors = map[string][2]string{
	"aws": {"aws", "Route 53"}, "route53": {"aws", "Route 53"},
	"cloudflare": {"cloudflare", "DNS"},
	"google":     {"gcp", "Cloud DNS"}, "clouddns": {"gcp", "Cloud DNS"},
	"azure": {"azure", "DNS"}, "azuredns": {"azure", "DNS"}, "azure-private-dns": {"azure", "Private DNS"},
	"digitalocean": {"digitalocean", "DNS"}, "hetzner": {"hetzner", "DNS"}, "linode": {"linode", "DNS"},
	"ovh": {"ovh", "DNS"}, "scaleway": {"scaleway", "DNS"}, "vultr": {"vultr", "DNS"},
}

func vendorName(id string) string {
	if n, ok := vendors[id]; ok {
		return n
	}
	return id
}

type providerSet struct {
	mu  sync.Mutex
	by  map[string]*Provider
	ids []string
}

// add merges a link into its provider; a second link from the same
// controller to the same service adds to its What.
func (s *providerSet) add(id, name string, l ProviderLink) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.by[id]
	if p == nil {
		p = &Provider{ID: id, Name: name}
		s.by[id] = p
	}
	for i := range p.Links {
		c := &p.Links[i]
		if c.Namespace == l.Namespace && c.Controller == l.Controller && c.Service == l.Service {
			if l.What != "" && !strings.Contains(c.What, l.What) {
				c.What = strings.TrimPrefix(c.What+"; "+l.What, "; ")
			}
			c.Ready = c.Ready && l.Ready
			if c.Error == "" {
				c.Error = l.Error
			}
			return
		}
	}
	p.Links = append(p.Links, l)
}

func (s *providerSet) list() []Provider {
	out := make([]Provider, 0, len(s.by))
	for _, p := range s.by {
		sort.Slice(p.Links, func(i, j int) bool {
			a, b := p.Links[i], p.Links[j]
			return a.Service+a.Namespace+a.Controller < b.Service+b.Namespace+b.Controller
		})
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// controller is a set of pods that run one controller.
type controller struct {
	ns, name string
	pods     []*corev1.Pod
}

func (c *controller) names() []string {
	out := make([]string, 0, len(c.pods))
	for _, p := range c.pods {
		out = append(out, p.Name)
	}
	sort.Strings(out)
	return out
}

// ready: every pod is running and ready.
func (c *controller) ready() (bool, string) {
	if len(c.pods) == 0 {
		return false, "no pods"
	}
	for _, p := range c.pods {
		ok := false
		for _, cond := range p.Status.Conditions {
			if cond.Type == corev1.PodReady && cond.Status == corev1.ConditionTrue {
				ok = true
			}
		}
		if !ok {
			return false, fmt.Sprintf("pod %s isn't ready", p.Name)
		}
	}
	return true, ""
}

// controllerName: what its pods are called, without the ReplicaSet's and the
// pod's suffixes.
func controllerName(p *corev1.Pod) string {
	for _, k := range []string{"app.kubernetes.io/instance", "app.kubernetes.io/name", "app"} {
		if v := p.Labels[k]; v != "" {
			return v
		}
	}
	n := p.Name
	if h := p.Labels["pod-template-hash"]; h != "" {
		n, _, _ = strings.Cut(n, "-"+h)
		return n
	}
	if i := strings.LastIndex(n, "-"); i > 0 {
		return n[:i]
	}
	return n
}

// group puts running pods that match into controllers, by namespace and name.
func group(pods []corev1.Pod, match func(*corev1.Pod) bool) []*controller {
	by := map[string]*controller{}
	var keys []string
	for i := range pods {
		p := &pods[i]
		if p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed || p.DeletionTimestamp != nil || !match(p) {
			continue
		}
		k := p.Namespace + "/" + controllerName(p)
		c := by[k]
		if c == nil {
			c = &controller{ns: p.Namespace, name: controllerName(p)}
			by[k] = c
			keys = append(keys, k)
		}
		c.pods = append(c.pods, p)
	}
	sort.Strings(keys)
	out := make([]*controller, 0, len(keys))
	for _, k := range keys {
		out = append(out, by[k])
	}
	return out
}

func containerArgs(p *corev1.Pod) [][]string {
	var out [][]string
	for _, c := range p.Spec.Containers {
		out = append(out, append(append([]string{}, c.Command...), c.Args...))
	}
	return out
}

// argFlag reads --name=value or --name value from args, every time it's given.
func argFlag(args []string, name string) []string {
	var out []string
	for i, a := range args {
		if v, ok := strings.CutPrefix(a, "--"+name+"="); ok {
			out = append(out, v)
		} else if a == "--"+name && i+1 < len(args) {
			out = append(out, args[i+1])
		}
	}
	return out
}

func image(p *corev1.Pod) []string {
	var out []string
	for _, c := range p.Spec.Containers {
		out = append(out, c.Image)
	}
	return out
}

var ackImage = regexp.MustCompile(`aws-controllers-k8s/([a-z0-9]+)-controller:`)

// ackServices: an ACK controller's service, as AWS names it.
var ackServices = map[string]string{
	"s3": "S3", "iam": "IAM", "route53": "Route 53", "ec2": "EC2", "rds": "RDS", "ecr": "ECR", "eks": "EKS",
	"lambda": "Lambda", "sqs": "SQS", "sns": "SNS", "dynamodb": "DynamoDB", "kms": "KMS", "acm": "ACM",
	"secretsmanager": "Secrets Manager", "cloudfront": "CloudFront", "elasticache": "ElastiCache",
	"route53resolver": "Route 53 Resolver", "cloudwatch": "CloudWatch", "cloudwatchlogs": "CloudWatch Logs",
	"opensearchservice": "OpenSearch", "apigatewayv2": "API Gateway", "elbv2": "ELB", "sfn": "Step Functions",
}

// providers finds what the cluster's controllers talk to outside it.
func (k *Kube) providers(ctx context.Context, pods []corev1.Pod) ([]Provider, error) {
	s := &providerSet{by: map[string]*Provider{}}

	// Pods: external-dns, ACK controllers, anything annotated.
	for _, c := range group(pods, func(p *corev1.Pod) bool {
		for _, img := range image(p) {
			if strings.Contains(img, "external-dns") || ackImage.MatchString(img) {
				return true
			}
		}
		return p.Annotations[annProvider] != ""
	}) {
		ready, why := c.ready()
		link := func(service, what string) ProviderLink {
			return ProviderLink{Namespace: c.ns, Controller: c.name, Pods: c.names(), Service: service, What: what, Ready: ready, Error: why}
		}
		p := c.pods[0]
		if name := p.Annotations[annProvider]; name != "" {
			s.add(slug(name), name, link(firstNonEmpty(p.Annotations[annProviderService], name), p.Annotations[annProviderWhat]))
			continue
		}
		for _, img := range image(p) {
			if m := ackImage.FindStringSubmatch(img); m != nil {
				svc := firstNonEmpty(ackServices[m[1]], strings.ToUpper(m[1]))
				s.add("aws", "AWS", link(svc, "AWS Controllers for Kubernetes"))
			}
		}
		for _, args := range containerArgs(p) {
			for _, prov := range argFlag(args, "provider") {
				what := "DNS records"
				if d := argFlag(args, "domain-filter"); len(d) > 0 {
					what += " for " + strings.Join(d, ", ")
				}
				if v, ok := dnsVendors[prov]; ok {
					s.add(v[0], vendorName(v[0]), link(v[1], what))
				} else if prov != "inmemory" && prov != "rfc2136" && prov != "pihole" && prov != "webhook" {
					s.add(slug(prov), prov, link("DNS", what))
				}
			}
		}
	}

	var (
		wg   sync.WaitGroup
		emu  sync.Mutex
		errs []string
	)
	run := func(name string, f func() error) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := f(); err != nil && !absent(err) {
				emu.Lock()
				errs = append(errs, name+": "+err.Error())
				emu.Unlock()
			}
		}()
	}
	run("cert-manager", func() error { return k.acmeProviders(ctx, pods, s) })
	run("external-secrets", func() error { return k.storeProviders(ctx, pods, s) })
	run("crossplane", func() error { return k.crossplaneProviders(ctx, pods, s) })
	wg.Wait()
	sort.Strings(errs)
	var err error
	if len(errs) > 0 {
		err = fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return s.list(), err
}

func (k *Kube) listAll(ctx context.Context, gvrs ...schema.GroupVersionResource) ([]unstructured.Unstructured, error) {
	var out []unstructured.Unstructured
	for _, g := range gvrs {
		l, err := k.dyn.Resource(g).Namespace("").List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		out = append(out, l.Items...)
	}
	return out, nil
}

// acmeCAs: an ACME directory's host to its CA, and the service.
func acmeCA(server string) (id, service string) {
	u, err := url.Parse(server)
	host := server
	if err == nil && u.Host != "" {
		host = u.Host
	}
	switch {
	case strings.Contains(host, "acme-staging") && strings.Contains(host, "letsencrypt"):
		return "letsencrypt", "ACME (staging)"
	case strings.Contains(host, "letsencrypt"):
		return "letsencrypt", "ACME"
	case strings.Contains(host, "zerossl"):
		return "zerossl", "ACME"
	case strings.Contains(host, "buypass"):
		return "buypass", "ACME"
	case strings.Contains(host, "pki.goog"):
		return "google-trust", "ACME"
	}
	return host, "ACME"
}

// acmeProviders: cert-manager's ACME issuers (the CA it asks for
// certificates) and their DNS-01 solvers (the DNS it writes challenges to).
func (k *Kube) acmeProviders(ctx context.Context, pods []corev1.Pod, s *providerSet) error {
	issuers, err := k.listAll(ctx, gvrClusterIssuer, gvrIssuer)
	if err != nil {
		return err
	}
	ctrls := group(pods, func(p *corev1.Pod) bool {
		return p.Labels["app.kubernetes.io/name"] == "cert-manager" && p.Labels["app.kubernetes.io/component"] == "controller"
	})
	c := &controller{name: "cert-manager"}
	if len(ctrls) > 0 {
		c = ctrls[0]
	}
	for _, i := range issuers {
		o := i.Object
		server := str(o, "spec", "acme", "server")
		if server == "" {
			continue
		}
		ready, why := ready(o), ""
		if !ready {
			why = firstNonEmpty(condition(o, "Ready"), "issuer "+i.GetName()+" isn't ready")
		}
		if ok, msg := c.ready(); !ok && ready {
			ready, why = false, msg
		}
		link := func(service, what string) ProviderLink {
			return ProviderLink{Namespace: c.ns, Controller: c.name, Pods: c.names(), Service: service, What: what, Ready: ready, Error: why}
		}
		id, svc := acmeCA(server)
		s.add(id, vendorName(id), link(svc, "certificates ("+i.GetName()+")"))
		solvers, _, _ := unstructured.NestedSlice(o, "spec", "acme", "solvers")
		for _, sv := range solvers {
			m, _ := sv.(map[string]any)
			dns, _ := m["dns01"].(map[string]any)
			for kind := range dns {
				if v, ok := dnsVendors[kind]; ok {
					s.add(v[0], vendorName(v[0]), link(v[1], "DNS-01 challenges ("+i.GetName()+")"))
				}
			}
		}
	}
	return nil
}

// storeVendors: an External Secrets provider's key to its vendor and
// service.
var storeVendors = map[string][2]string{
	"gcpsm": {"gcp", "Secret Manager"}, "azurekv": {"azure", "Key Vault"},
	"onepassword": {"1password", "Connect"}, "onepasswordSDK": {"1password", "Service accounts"},
	"bitwardensecretsmanager": {"bitwarden", "Secrets Manager"}, "doppler": {"doppler", "Secrets"},
	"infisical": {"infisical", "Secrets"}, "akeyless": {"akeyless", "Secrets"}, "github": {"github", "Actions secrets"},
}

// inCluster: a URL to a Service in the cluster (not outside it).
func inCluster(server string) bool {
	u, err := url.Parse(server)
	if err != nil || u.Hostname() == "" {
		return true
	}
	h := u.Hostname()
	return strings.HasSuffix(h, ".svc") || strings.Contains(h, ".svc.") || !strings.Contains(h, ".")
}

// storeProviders: External Secrets stores whose secrets live outside the
// cluster.
func (k *Kube) storeProviders(ctx context.Context, pods []corev1.Pod, s *providerSet) error {
	stores, err := k.listAll(ctx, gvrClusterStore, gvrSecretStore)
	if err != nil {
		return err
	}
	ctrls := group(pods, func(p *corev1.Pod) bool {
		return p.Labels["app.kubernetes.io/name"] == "external-secrets"
	})
	c := &controller{name: "external-secrets"}
	if len(ctrls) > 0 {
		c = ctrls[0]
	}
	for _, st := range stores {
		o := st.Object
		prov, _, _ := unstructured.NestedMap(o, "spec", "provider")
		ready, why := ready(o), ""
		if !ready {
			why = firstNonEmpty(condition(o, "Ready"), "store "+st.GetName()+" isn't ready")
		}
		what := "secrets (" + st.GetName() + ")"
		link := func(service string) ProviderLink {
			return ProviderLink{Namespace: c.ns, Controller: c.name, Pods: c.names(), Service: service, What: what, Ready: ready, Error: why}
		}
		for key, v := range prov {
			cfg, _ := v.(map[string]any)
			switch key {
			case "aws":
				svc := "Secrets Manager"
				if cfg["service"] == "ParameterStore" {
					svc = "Parameter Store"
				}
				s.add("aws", "AWS", link(svc))
			case "vault":
				if server, _ := cfg["server"].(string); !inCluster(server) {
					s.add("hashicorp", vendorName("hashicorp"), link(strings.TrimPrefix(strings.TrimPrefix(server, "https://"), "http://")))
				}
			default:
				if sv, ok := storeVendors[key]; ok {
					s.add(sv[0], vendorName(sv[0]), link(sv[1]))
				}
			}
		}
	}
	return nil
}

var xpPackage = regexp.MustCompile(`provider-(?:upjet-)?([a-z0-9]+)(?:-([a-z0-9-]+))?:`)

// crossplaneProviders: Crossplane's provider packages for clouds.
func (k *Kube) crossplaneProviders(ctx context.Context, pods []corev1.Pod, s *providerSet) error {
	provs, err := k.listAll(ctx, gvrXPProvider)
	if err != nil {
		return err
	}
	for _, pr := range provs {
		pkg := str(pr.Object, "spec", "package")
		m := xpPackage.FindStringSubmatch(pkg + ":")
		if m == nil {
			continue
		}
		vendor := map[string]string{"aws": "aws", "gcp": "gcp", "azure": "azure", "cloudflare": "cloudflare", "digitalocean": "digitalocean", "github": "github", "hetzner": "hetzner"}[m[1]]
		if vendor == "" {
			continue // provider-kubernetes, provider-helm, ...: in the cluster
		}
		service := "all services"
		if m[2] != "" {
			service = firstNonEmpty(ackServices[m[2]], strings.ToUpper(m[2]))
		}
		c := &controller{name: pr.GetName()}
		if ctrls := group(pods, func(p *corev1.Pod) bool { return p.Labels["pkg.crossplane.io/provider"] == pr.GetName() }); len(ctrls) > 0 {
			c = ctrls[0]
			c.name = pr.GetName() // not its revision's
		}
		healthy := true
		why := ""
		if msg, bad := conditionFalse(pr.Object, "Healthy"); bad {
			healthy, why = false, firstNonEmpty(msg, "unhealthy")
		}
		s.add(vendor, vendorName(vendor), ProviderLink{Namespace: c.ns, Controller: c.name, Pods: c.names(), Service: service, What: "Crossplane", Ready: healthy, Error: why})
	}
	return nil
}
