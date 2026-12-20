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
	// The router in front of the cluster, when an operator keeps its port
	// forwards in the cluster (BALSA_ROUTER_FORWARDS). Nil: unknown.
	Router *Router `json:"router,omitempty"`
	// Requests per second through the ingress controller (Traefik's
	// metrics), between the last two reads. Nil: unknown.
	Traffic *Traffic `json:"traffic,omitempty"`
	// What's backed up, by whom, and to where. Nil: no backup system found.
	Backups *Backups `json:"backups,omitempty"`
	// Services outside the cluster its controllers talk to (clouds, CAs,
	// secret stores), with the controllers that do.
	Providers []Provider `json:"providers,omitempty"`
	// OS and k3s upgrades (system-upgrade-controller). Nil: none.
	Upgrades *Upgrades `json:"upgrades,omitempty"`
	// Each site (Ingress host), as the console last fetched it. Nil: the
	// checks are off.
	Sites []SiteCheck `json:"sites,omitempty"`
	// Public DNS records the cluster keeps (external-dns's DNSEndpoints).
	// Nil: none, or no external-dns.
	Records []DNSRecord `json:"records,omitempty"`
	// The LAN's switches, access points and gateway, and the internet
	// link, when an operator keeps them in the cluster. Nil: unknown.
	Network *LAN `json:"network,omitempty"`
	// The database k3s keeps its state in (kine), when it's a Patroni
	// cluster the console can see (BALSA_DATASTORE). Nil: unknown.
	Datastore *Datastore `json:"datastore,omitempty"`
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
	// Who's signed in, for the PR body, and where to sign out (oidc only).
	User    string `json:"user,omitempty"`
	SignOut string `json:"signOut,omitempty"`
	// What this person may do to the cluster directly (BALSA_ACTIONS, and
	// only those who may stage changes): "nodes" (cordon, drain, reboot,
	// re-run an upgrade), "power" (power a node on or cycle it from
	// outside), "network" (restart and upgrade network devices, cycle a PoE
	// port). Empty: nothing; every change is a pull request.
	Actions []string `json:"actions,omitempty"`
}

type Repo struct {
	URL      string `json:"url"`
	Branch   string `json:"branch"`
	AppsPath string `json:"appsPath"`
	// Writable: a token is configured, so the console can stage PRs.
	Writable bool `json:"writable"`
	// Why not, for this person, when it isn't.
	ReadOnly string `json:"readOnly,omitempty"`
	// Where the console writes router port forwards, one file each, when
	// the router's forwards are kept in the cluster
	// (BALSA_ROUTER_FORWARDS_PATH). Empty: it doesn't. The firewall
	// policies it writes go there too.
	ForwardsPath string `json:"forwardsPath,omitempty"`
	// Blocky's values file in the repo, which the console edits for DNS
	// (BALSA_DNS_FILE). Empty: it doesn't.
	DNSFile string `json:"dnsFile,omitempty"`
	// k3s-config's values file, whose nodesOs.run the console bumps to roll
	// an OS upgrade across the nodes (BALSA_UPGRADES_FILE). Empty: it doesn't.
	UpgradesFile string `json:"upgradesFile,omitempty"`
	// A folder of the network's device objects (BALSA_NETWORK_DEVICES_PATH),
	// where the console stages firmware updates: spec.firmware on Device
	// documents, nothing else. Empty: it doesn't.
	DevicesPath string `json:"devicesPath,omitempty"`
}

type Resource struct {
	Capacity int64 `json:"capacity"` // millicores, or bytes
	Used     int64 `json:"used"`     // -1: unknown (no metrics)
}

type Taint struct {
	Key    string `json:"key"`
	Value  string `json:"value,omitempty"`
	Effect string `json:"effect"`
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
	// Its taints. The UI leaves a node that keeps ordinary pods off (a
	// bastion, a Mac) out of the cluster's CPU and memory totals.
	Taints []Taint `json:"taints,omitempty"`
	// The system-upgrade-controller Plans that run on this node (OS and
	// k3s upgrades), and whether this node has had each one's latest run.
	Upgrades []NodeUpgrade `json:"upgrades,omitempty"`
	// The tunnel it reaches the cluster through, when it's away (vpn.go).
	VPN *NodeVPN `json:"vpn,omitempty"`
	// Its hardware addresses on a network now, from its annotations (lan.go).
	MACs []string `json:"macs,omitempty"`
	// Where the router sees it, when it does (lan.go): a node in through a
	// tunnel that's seen here is at home.
	LAN *NodeLAN `json:"lan,omitempty"`
	// Whether the node waits for a reboot after an update (kured's
	// kured_reboot_required). Nil: unknown (no kured).
	RebootRequired *bool `json:"rebootRequired,omitempty"`
	// How the console can power it from outside (its PoE port, an outlet,
	// Wake-on-LAN). Nil: it can't.
	Power *NodePower `json:"power,omitempty"`
}

// NodeLAN is where the router sees a node: the access point or switch port
// it's on, and its address there.
type NodeLAN struct {
	IP     string `json:"ip,omitempty"`
	MAC    string `json:"mac"`
	Device string `json:"device"` // the access point's or switch's name
	Wired  bool   `json:"wired"`
	// On a switch: its port.
	Port     int    `json:"port,omitempty"`
	PortName string `json:"portName,omitempty"`
	// On an access point: the Wi-Fi network.
	ESSID string `json:"essid,omitempty"`
}

// NodeUpgrade is one Plan on one node.
type NodeUpgrade struct {
	Plan    string `json:"plan"`
	Kind    string `json:"kind"` // os, k3s
	Version string `json:"version,omitempty"`
	// current: the node has had the Plan's latest run; applying: it runs
	// now; pending: it's waiting its turn.
	State string `json:"state"`
}

// Upgrades are the cluster's system-upgrade-controller Plans.
type Upgrades struct {
	Plans []UpgradePlan `json:"plans"`
}

type UpgradePlan struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Kind      string `json:"kind"` // os, k3s
	Version   string `json:"version,omitempty"`
	// The nodes it selects, those it runs on now, and how many have had its
	// latest run.
	Nodes    []string `json:"nodes"`
	Applying []string `json:"applying,omitempty"`
	Current  int      `json:"current"`
	// Whether a node is cordoned (or drained) while the Plan runs on it.
	Cordon bool `json:"cordon,omitempty"`
	Drain  bool `json:"drain,omitempty"`
	// The OS Plan balsa renders from k3s-config's nodesOs: a new
	// nodesOs.run rolls it across the nodes again.
	Rollable bool `json:"rollable,omitempty"`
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
	// One per node (a DaemonSet's, a static pod, Longhorn's instance
	// manager): what a drain leaves.
	PerNode    bool        `json:"perNode,omitempty"`
	Containers []Container `json:"containers"`
	// The PersistentVolumeClaims it mounts, by name (in its namespace).
	Volumes []string `json:"volumes,omitempty"`
}

// Container is one of a pod's containers: its app containers, and init
// containers that keep running alongside them (sidecars).
type Container struct {
	Name     string `json:"name"`
	Image    string `json:"image"`
	Sidecar  bool   `json:"sidecar,omitempty"`
	Ready    bool   `json:"ready"`
	Restarts int32  `json:"restarts"`
	State    string `json:"state"` // running, waiting, terminated
	Reason   string `json:"reason,omitempty"`
	CPU      int64  `json:"cpu"`    // millicores used, -1 unknown
	Memory   int64  `json:"memory"` // bytes used, -1 unknown
	// Requests and limits; 0: not set.
	CPURequest    int64 `json:"cpuRequest,omitempty"`
	CPULimit      int64 `json:"cpuLimit,omitempty"`
	MemoryRequest int64 `json:"memoryRequest,omitempty"`
	MemoryLimit   int64 `json:"memoryLimit,omitempty"`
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
	// The pods its selector picks (names, in its namespace).
	Pods []string `json:"pods,omitempty"`
}

type Ingress struct {
	Namespace string   `json:"namespace"`
	Name      string   `json:"name"`
	Hosts     []string `json:"hosts"`
	TLS       bool     `json:"tls"`
	LAN       bool     `json:"lan"`
	SSO       bool     `json:"sso"`
	Backends  []string `json:"backends"`
	// Its balsa.dev/check and balsa.dev/check-path annotations (sites.go).
	check, checkPath string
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

// Router is the router in front of the cluster.
type Router struct {
	Name     string    `json:"name"`
	Address  string    `json:"address,omitempty"`
	Version  string    `json:"version,omitempty"`
	Ready    bool      `json:"ready"`
	Forwards []Forward `json:"forwards"`
	// What a new forward looks like: the settings the existing ones share
	// (the controller they belong to, the WAN interface, ...).
	Template *ForwardTemplate `json:"template,omitempty"`
	// The router's zone-based firewall, when its zones and policies are
	// kept in the cluster (BALSA_ROUTER_POLICIES). Nil: unknown.
	Firewall *Firewall `json:"firewall,omitempty"`
}

// Firewall is the router's zone-based firewall: networks grouped into
// zones, and policies that allow or block traffic from one zone to another.
type Firewall struct {
	Zones    []Zone    `json:"zones"`
	Policies []Policy  `json:"policies"`
	Networks []Network `json:"networks"`
	// What a new policy looks like: the settings the existing ones share
	// (the controller they belong to, mode, ...), as for forwards.
	Template *ForwardTemplate `json:"template,omitempty"`
}

// Zone is a custom firewall zone. The router's built-in zones (Internal,
// External, Gateway, ...) aren't objects: the frontend knows their names.
type Zone struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Networks []string `json:"networks"`
	Ready    bool     `json:"ready"`
	Message  string   `json:"message,omitempty"`
}

// Network is one of the router's networks (a LAN or a VLAN).
type Network struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Subnet  string `json:"subnet,omitempty"` // the gateway's address and prefix: 192.0.2.1/24
	VLAN    int64  `json:"vlan,omitempty"`
	Purpose string `json:"purpose,omitempty"`
}

// Policy is a firewall policy: allow, block or reject traffic from one zone
// (optionally some of its addresses) to another (addresses, ports).
type Policy struct {
	ID          string   `json:"id"` // the object's name
	Namespace   string   `json:"namespace,omitempty"`
	Name        string   `json:"name"`
	Enabled     bool     `json:"enabled"`
	Action      string   `json:"action"`   // ALLOW, BLOCK, REJECT
	Protocol    string   `json:"protocol"` // all, tcp, udp, tcp_udp, icmp, icmpv6
	IPVersion   string   `json:"ipVersion,omitempty"`
	Source      Endpoint `json:"source"`
	Destination Endpoint `json:"destination"`
	Logging     bool     `json:"logging,omitempty"`
	// Observe: the operator only reports on it; Manage: it's applied.
	Mode    string `json:"mode,omitempty"`
	Ready   bool   `json:"ready"`
	Message string `json:"message,omitempty"`
}

// Endpoint is a policy's source or destination.
type Endpoint struct {
	Zone        string   `json:"zone"`
	IPs         []string `json:"ips,omitempty"`
	Port        string   `json:"port,omitempty"`
	InvertIPs   bool     `json:"invertIPs,omitempty"`
	InvertPorts bool     `json:"invertPorts,omitempty"`
}

type ForwardTemplate struct {
	APIVersion string         `json:"apiVersion"`
	Kind       string         `json:"kind"`
	Namespace  string         `json:"namespace,omitempty"`
	Spec       map[string]any `json:"spec"`
}

// Forward is a port forward from the internet to the LAN.
type Forward struct {
	ID          string `json:"id"` // the object's name
	Namespace   string `json:"namespace,omitempty"`
	Name        string `json:"name"`
	Protocol    string `json:"protocol"` // tcp, udp, tcp_udp
	WANPort     string `json:"wanPort"`
	ForwardIP   string `json:"forwardIP"`
	ForwardPort string `json:"forwardPort,omitempty"` // empty: the WAN port
	Enabled     bool   `json:"enabled"`
	Ready       bool   `json:"ready"`
	Message     string `json:"message,omitempty"`
}

type Traffic struct {
	RPS      float64 `json:"rps"` // everything through the entrypoints
	Services []Flow  `json:"services"`
}

type Flow struct {
	Namespace string  `json:"namespace"`
	Service   string  `json:"service"`
	RPS       float64 `json:"rps"`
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
	// The port forward files the console wrote (in Repo.ForwardsPath).
	Forwards []AppFile `json:"forwards"`
	// The firewall policy files the console wrote (there too).
	Policies []AppFile `json:"policies"`
	// Blocky's values file (Repo.DNSFile). Nil: DNS isn't set up; no SHA:
	// the file doesn't exist yet.
	DNS *AppFile `json:"dns,omitempty"`
	// k3s-config's values file (Repo.UpgradesFile), the same way.
	Upgrades *AppFile `json:"upgrades,omitempty"`
	// The YAML files in Repo.DevicesPath (device objects, any number per
	// file). Nil: not set up.
	Devices []AppFile `json:"devices,omitempty"`
	Error   string    `json:"error,omitempty"`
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

// NodeVPN is the tunnel a node comes in through (vpn.go).
type NodeVPN struct {
	Kind     string   `json:"kind"`               // wireguard, or what the node's annotation says
	Name     string   `json:"name,omitempty"`     // the tunnel's: wg show <name>
	Address  string   `json:"address,omitempty"`  // this end's address, with its prefix
	Endpoint string   `json:"endpoint,omitempty"` // the server it dials, host:port
	Networks []string `json:"networks,omitempty"` // what goes through it
	Phase    string   `json:"phase,omitempty"`    // skiff's: Applied, Pending, Failed...
	Message  string   `json:"message,omitempty"`
	From     string   `json:"from"` // where the console learned of it
}
