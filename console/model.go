package main

import "time"

// Snapshot is everything the console shows about the running cluster. The
// frontend polls it; it's rebuilt in the background every few seconds.
type Snapshot struct {
	Time      time.Time `json:"time"`
	Cluster   Cluster   `json:"cluster"`
	Nodes     []Node    `json:"nodes"`
	Apps      []App     `json:"apps"`
	Pods      []Pod     `json:"pods"`
	Services  []Service `json:"services"`
	Ingresses []Ingress `json:"ingresses"`
	Volumes   []Volume  `json:"volumes"`
	Pools     []Pool    `json:"pools"`
	Events    []Event   `json:"events"`
	// Parts of the snapshot that couldn't be read (no metrics-server, no
	// Argo CD, ...), by name. The rest is still good.
	Warnings []string `json:"warnings,omitempty"`
}

type Cluster struct {
	Domain   string   `json:"domain"`
	Version  string   `json:"version"`
	Demo     bool     `json:"demo"`
	Repo     Repo     `json:"repo"`
	ArgoCD   string   `json:"argocdURL,omitempty"`
	LANCIDRs []string `json:"lanCIDRs,omitempty"`
	// Who's signed in (from oauth2-proxy's headers), for the PR body.
	User string `json:"user,omitempty"`
}

type Repo struct {
	URL      string `json:"url"`
	Branch   string `json:"branch"`
	AppsPath string `json:"appsPath"`
	// Writable: a token is configured, so the console can stage PRs.
	Writable bool `json:"writable"`
}

type Resource struct {
	Capacity int64 `json:"capacity"` // millicores, or bytes
	Used     int64 `json:"used"`     // -1: unknown (no metrics)
}

type Node struct {
	Name          string    `json:"name"`
	Roles         []string  `json:"roles"`
	Ready         bool      `json:"ready"`
	Unschedulable bool      `json:"unschedulable"`
	Arch          string    `json:"arch"`
	OS            string    `json:"os"`
	Kernel        string    `json:"kernel"`
	Kubelet       string    `json:"kubelet"`
	IP            string    `json:"ip"`
	CPU           Resource  `json:"cpu"`
	Memory        Resource  `json:"memory"`
	PodCapacity   int64     `json:"podCapacity"`
	Created       time.Time `json:"created"`
}

// App is an Argo CD Application.
type App struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"` // platform, tenant, root, other
	Component string `json:"component,omitempty"`
	Tenant    string `json:"tenant,omitempty"`
	Namespace string `json:"namespace"`
	Sync      string `json:"sync"`
	Health    string `json:"health"`
	Message   string `json:"message,omitempty"`
	Revision  string `json:"revision,omitempty"`
	Operation string `json:"operation,omitempty"` // Running, Succeeded, Failed, Error
	Resources int    `json:"resources"`
}

type Pod struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	App       string `json:"app"`
	Node      string `json:"node"`
	// running, starting, pending, crash, error, completed, terminating
	Status   string    `json:"status"`
	Reason   string    `json:"reason,omitempty"`
	Ready    string    `json:"ready"` // "1/1"
	Restarts int32     `json:"restarts"`
	Image    string    `json:"image"`
	CPU      int64     `json:"cpu"`    // millicores, -1 unknown
	Memory   int64     `json:"memory"` // bytes, -1 unknown
	Created  time.Time `json:"created"`
	// One per node (a DaemonSet's, or a static pod): what a drain leaves.
	PerNode bool `json:"perNode,omitempty"`
}

type Port struct {
	Name     string `json:"name,omitempty"`
	Port     int32  `json:"port"`
	Target   string `json:"target,omitempty"`
	Protocol string `json:"protocol"`
	NodePort int32  `json:"nodePort,omitempty"`
}

type Service struct {
	Namespace string   `json:"namespace"`
	Name      string   `json:"name"`
	Type      string   `json:"type"`
	ClusterIP string   `json:"clusterIP,omitempty"`
	Addresses []string `json:"addresses,omitempty"` // LoadBalancer ingress IPs
	Requested string   `json:"requested,omitempty"` // metallb.io/loadBalancerIPs
	Pool      string   `json:"pool,omitempty"`
	Ports     []Port   `json:"ports"`
}

type Ingress struct {
	Namespace string   `json:"namespace"`
	Name      string   `json:"name"`
	Hosts     []string `json:"hosts"`
	TLS       bool     `json:"tls"`
	LAN       bool     `json:"lan"`
	SSO       bool     `json:"sso"`
	Backends  []string `json:"backends"`
}

type Volume struct {
	Namespace    string `json:"namespace"`
	Name         string `json:"name"`
	Size         string `json:"size"`
	StorageClass string `json:"storageClass,omitempty"`
	Phase        string `json:"phase"`
}

type Pool struct {
	Name       string   `json:"name"`
	Addresses  []string `json:"addresses"`
	AutoAssign bool     `json:"autoAssign"`
}

type Event struct {
	Time      time.Time `json:"time"`
	Type      string    `json:"type"` // Normal, Warning
	Namespace string    `json:"namespace"`
	Object    string    `json:"object"` // Kind/name
	Reason    string    `json:"reason"`
	Message   string    `json:"message"`
	Count     int32     `json:"count"`
}

// --- the config repo ---

// AppFile is one tenant app file in the config repo.
type AppFile struct {
	Name    string `json:"name"` // file name without .yaml
	Path    string `json:"path"`
	SHA     string `json:"sha"`
	Content string `json:"content"`
}

// Proposal is an open pull request the console staged.
type Proposal struct {
	Number  int          `json:"number"`
	Title   string       `json:"title"`
	URL     string       `json:"url"`
	Branch  string       `json:"branch"`
	Author  string       `json:"author,omitempty"`
	Created time.Time    `json:"created"`
	Changes []FileChange `json:"changes"`
	Checks  string       `json:"checks,omitempty"` // pending, success, failure
}

type FileChange struct {
	Path    string `json:"path"`
	Delete  bool   `json:"delete,omitempty"`
	Content string `json:"content,omitempty"`
}

type RepoState struct {
	Apps      []AppFile  `json:"apps"`
	Proposals []Proposal `json:"proposals"`
	Error     string     `json:"error,omitempty"`
}

type ProposeRequest struct {
	Title   string       `json:"title"`
	Body    string       `json:"body"`
	Changes []FileChange `json:"changes"`
}

type ProposeResult struct {
	Number int    `json:"number"`
	URL    string `json:"url"`
	Branch string `json:"branch"`
}
