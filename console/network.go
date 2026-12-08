package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
)

// The LAN, when an operator keeps its devices in the cluster
// (BALSA_NETWORK_DEVICES; unifi-operator's Device, say): each switch, access
// point and gateway, its ports and the clients on them, from the device
// object's status.observed. The internet link comes from the router object
// (BALSA_ROUTER) status.site.
//
// Acts on a device (restart, firmware upgrade, cycling a PoE port) are
// requests: an annotation on the device object, which the operator carries
// out once per value and reports in status.actions.

// LAN is the LAN's devices and the internet link.
type LAN struct {
	Devices []NetDevice `json:"devices"`
	WAN     *WAN        `json:"wan,omitempty"`
	// Clients on the LAN, wired and wireless (the router's count).
	Wired    int `json:"wired"`
	Wireless int `json:"wireless"`
	// The ways into the site from away (the router's VPN servers, UniFi
	// Teleport), with who is connected through each now. Nil: not reported.
	RemoteAccess []RemoteServer `json:"remoteAccess,omitempty"`
}

// RemoteServer is one way into the site from away, from the router object's
// status.site.remoteAccess (unifi-operator 0.11.0 and later).
type RemoteServer struct {
	Type    string         `json:"type"` // wireguard, openvpn, l2tp, teleport, ...
	Name    string         `json:"name"`
	Subnet  string         `json:"subnet,omitempty"`
	Port    int64          `json:"port,omitempty"`
	Clients []RemoteClient `json:"clients"`
}

// RemoteClient is a client connected through a RemoteServer now.
type RemoteClient struct {
	Name    string `json:"name,omitempty"`
	IP      string `json:"ip,omitempty"`
	Uptime  int64  `json:"uptime,omitempty"` // seconds connected
	RxBytes int64  `json:"rxBytes,omitempty"`
	TxBytes int64  `json:"txBytes,omitempty"`
}

// WAN is the router's internet link.
type WAN struct {
	Up        bool   `json:"up"`
	IP        string `json:"ip,omitempty"`
	ISP       string `json:"isp,omitempty"`
	LatencyMs int64  `json:"latencyMs,omitempty"`
	// Bytes per second, now.
	DownloadBps  int64  `json:"downloadBps"`
	UploadBps    int64  `json:"uploadBps"`
	Uptime       int64  `json:"uptime,omitempty"` // seconds
	Availability string `json:"availability,omitempty"`
}

// NetDevice is one switch, access point or gateway.
type NetDevice struct {
	ID        string `json:"id"` // the object's name
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	MAC       string `json:"mac"`
	Model     string `json:"model,omitempty"`
	Type      string `json:"type,omitempty"` // uap, usw, ugw, udm, ...
	// Connected, Disconnected, Upgrading, Provisioning, Adopting, ...;
	// empty: never observed.
	State      string      `json:"state,omitempty"`
	Version    string      `json:"version,omitempty"`
	Upgradable bool        `json:"upgradable,omitempty"`
	UpgradeTo  string      `json:"upgradeTo,omitempty"`
	IP         string      `json:"ip,omitempty"`
	Uptime     int64       `json:"uptime,omitempty"`
	Ports      []NetPort   `json:"ports,omitempty"`
	Clients    []NetClient `json:"clients,omitempty"` // wireless, on an access point
	Actions    []NetAction `json:"requests,omitempty"`
	// The firmware the device object asks for (spec.firmware), and how the
	// operator says that goes (its Firmware condition). Nil: unmanaged.
	Firmware   *NetFirmware `json:"firmware,omitempty"`
	ObservedAt *time.Time   `json:"observedAt,omitempty"`
	Ready      bool         `json:"ready"`
	Message    string       `json:"message,omitempty"`
}

// NetFirmware is a device's spec.firmware and its Firmware condition.
type NetFirmware struct {
	Version string `json:"version"` // a version, or "latest"
	// The condition: True (up to date), False, or empty (not reported yet).
	Status  string `json:"status,omitempty"`
	Reason  string `json:"reason,omitempty"` // UpToDate, Upgrading, NotOffered, ...
	Message string `json:"message,omitempty"`
}

type NetPort struct {
	Idx     int         `json:"idx"`
	Name    string      `json:"name,omitempty"`
	Up      bool        `json:"up"`
	Speed   int64       `json:"speed,omitempty"` // Mbps
	PoE     *PoE        `json:"poe,omitempty"`   // nil: no PoE on this port
	Clients []NetClient `json:"clients,omitempty"`
}

type PoE struct {
	Mode   string `json:"mode,omitempty"` // auto, off, passthrough, ...
	PowerW string `json:"powerW,omitempty"`
}

type NetClient struct {
	MAC     string `json:"mac"`
	IP      string `json:"ip,omitempty"`
	Name    string `json:"name,omitempty"`
	ESSID   string `json:"essid,omitempty"`
	Signal  int64  `json:"signal,omitempty"`
	RxBytes int64  `json:"rxBytes,omitempty"`
	TxBytes int64  `json:"txBytes,omitempty"`
	// The cluster node at this address, if one is.
	Node string `json:"node,omitempty"`
}

// NetAction is the last request of one kind on a device, and how it went.
type NetAction struct {
	Name    string    `json:"name"` // restart, upgrade, power-cycle-port.<idx>
	Request string    `json:"request"`
	Result  string    `json:"result,omitempty"` // Succeeded, Failed; empty: not done yet
	Message string    `json:"message,omitempty"`
	Time    time.Time `json:"time,omitzero"`
}

// The annotations a device's operator acts on: the devices resource's
// API group (set from BALSA_NETWORK_DEVICES), then the action.
var annDevice = "unifi.imaustink.github.io/"

// ---- reading ----

func (k *Kube) network(ctx context.Context) (*LAN, error) {
	if k.devices == nil {
		return nil, nil
	}
	l, err := k.dyn.Resource(*k.devices).Namespace("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	n := &LAN{Devices: []NetDevice{}}
	for _, u := range l.Items {
		n.Devices = append(n.Devices, toNetDevice(&u))
	}
	sortDevices(n.Devices)
	if k.controller != nil {
		if cl, err := k.dyn.Resource(*k.controller).Namespace("").List(ctx, metav1.ListOptions{}); err == nil && len(cl.Items) > 0 {
			siteStatus(n, cl.Items[0].Object)
		}
	}
	return n, nil
}

func sortDevices(d []NetDevice) {
	rank := func(t string) int {
		switch {
		case strings.HasPrefix(t, "ug"), strings.HasPrefix(t, "ud"), strings.HasPrefix(t, "ux"):
			return 0
		case strings.HasPrefix(t, "us"):
			return 1
		case strings.HasPrefix(t, "ua"):
			return 2
		}
		return 3
	}
	sort.SliceStable(d, func(i, j int) bool {
		if rank(d[i].Type) != rank(d[j].Type) {
			return rank(d[i].Type) < rank(d[j].Type)
		}
		return d[i].Name < d[j].Name
	})
}

func siteStatus(n *LAN, o map[string]any) {
	site, ok, _ := unstructured.NestedMap(o, "status", "site")
	if !ok {
		return
	}
	if w, ok := site["wan"].(map[string]any); ok {
		up, _ := w["up"].(bool)
		n.WAN = &WAN{
			Up: up, IP: s(w, "ip"), ISP: s(w, "isp"), Availability: s(w, "availability"),
			LatencyMs: i64(w, "latencyMs"), DownloadBps: i64(w, "downloadBps"), UploadBps: i64(w, "uploadBps"), Uptime: i64(w, "uptime"),
		}
	}
	if c, ok := site["clients"].(map[string]any); ok {
		n.Wired, n.Wireless = int(i64(c, "wired")), int(i64(c, "wireless"))
	}
	if _, ok := site["remoteAccess"]; ok {
		n.RemoteAccess = []RemoteServer{}
		for _, r := range list(site, "remoteAccess") {
			srv := RemoteServer{Type: s(r, "type"), Name: s(r, "name"), Subnet: s(r, "subnet"), Port: i64(r, "port"), Clients: []RemoteClient{}}
			for _, c := range list(r, "clients") {
				srv.Clients = append(srv.Clients, RemoteClient{Name: s(c, "name"), IP: s(c, "ip"),
					Uptime: i64(c, "uptime"), RxBytes: i64(c, "rxBytes"), TxBytes: i64(c, "txBytes")})
			}
			n.RemoteAccess = append(n.RemoteAccess, srv)
		}
	}
}

func toNetDevice(u *unstructured.Unstructured) NetDevice {
	o := u.Object
	d := NetDevice{
		ID: u.GetName(), Namespace: u.GetNamespace(),
		Name:  firstNonEmpty(str(o, "spec", "name"), u.GetName()),
		MAC:   str(o, "spec", "mac"),
		Ready: ready(o),
	}
	if !d.Ready {
		d.Message = condition(o, "Ready")
	}
	if v, ok, _ := unstructured.NestedString(o, "spec", "firmware", "version"); ok && v != "" {
		d.Firmware = &NetFirmware{Version: v}
		for _, c := range nestedList(o, "status", "conditions") {
			if s(c, "type") == "Firmware" {
				d.Firmware.Status, d.Firmware.Reason, d.Firmware.Message = s(c, "status"), s(c, "reason"), s(c, "message")
			}
		}
	}
	obs, _, _ := unstructured.NestedMap(o, "status", "observed")
	if obs != nil {
		d.State, d.Model, d.Type = s(obs, "state"), firstNonEmpty(s(obs, "modelName"), s(obs, "model")), s(obs, "type")
		d.Version, d.UpgradeTo, d.IP = s(obs, "version"), s(obs, "upgradeTo"), s(obs, "ip")
		d.Upgradable, _ = obs["upgradable"].(bool)
		d.Uptime = i64(obs, "uptime")
		if t, err := time.Parse(time.RFC3339, s(obs, "observedAt")); err == nil {
			d.ObservedAt = &t
		}
		for _, p := range list(obs, "ports") {
			port := NetPort{Idx: int(i64(p, "idx")), Name: s(p, "name"), Speed: i64(p, "speed")}
			port.Up, _ = p["up"].(bool)
			if poe, ok := p["poe"].(map[string]any); ok {
				if capable, _ := poe["capable"].(bool); capable || poe["capable"] == nil {
					port.PoE = &PoE{Mode: s(poe, "mode"), PowerW: s(poe, "powerW")}
				}
			}
			for _, c := range list(p, "clients") {
				port.Clients = append(port.Clients, toNetClient(c))
			}
			d.Ports = append(d.Ports, port)
		}
		sort.Slice(d.Ports, func(i, j int) bool { return d.Ports[i].Idx < d.Ports[j].Idx })
		for _, c := range list(obs, "clients") {
			d.Clients = append(d.Clients, toNetClient(c))
		}
	}
	for _, a := range nestedList(o, "status", "actions") {
		na := NetAction{Name: s(a, "name"), Request: s(a, "request"), Result: s(a, "result"), Message: s(a, "message")}
		na.Time, _ = time.Parse(time.RFC3339, s(a, "time"))
		d.Actions = append(d.Actions, na)
	}
	// Requests the operator hasn't got to yet.
	for key, v := range u.GetAnnotations() {
		name, ok := strings.CutPrefix(key, annDevice)
		if !ok || !deviceAnnotation(name) {
			continue
		}
		done := false
		for _, a := range d.Actions {
			done = done || (a.Name == name && a.Request == v)
		}
		if !done {
			d.Actions = append(d.Actions, NetAction{Name: name, Request: v})
		}
	}
	sort.Slice(d.Actions, func(i, j int) bool { return d.Actions[i].Name < d.Actions[j].Name })
	return d
}

func deviceAnnotation(name string) bool {
	return name == "restart" || name == "upgrade" || strings.HasPrefix(name, "power-cycle-port.")
}

func toNetClient(c map[string]any) NetClient {
	return NetClient{
		MAC: s(c, "mac"), IP: s(c, "ip"), Name: s(c, "name"), ESSID: s(c, "essid"),
		Signal: i64(c, "signal"), RxBytes: i64(c, "rxBytes"), TxBytes: i64(c, "txBytes"),
	}
}

func s(m map[string]any, k string) string {
	switch v := m[k].(type) {
	case string:
		return v
	case nil:
		return ""
	default:
		return fmt.Sprint(v)
	}
}

func i64(m map[string]any, k string) int64 {
	switch v := m[k].(type) {
	case int64:
		return v
	case int:
		return int64(v)
	case float64:
		return int64(v)
	case json.Number:
		n, _ := v.Int64()
		return n
	}
	return 0
}

func list(m map[string]any, k string) []map[string]any {
	l, _ := m[k].([]any)
	var out []map[string]any
	for _, v := range l {
		if e, ok := v.(map[string]any); ok {
			out = append(out, e)
		}
	}
	return out
}

func nestedList(o map[string]any, path ...string) []map[string]any {
	l, _, _ := unstructured.NestedSlice(o, path...)
	return list(map[string]any{"l": l}, "l")
}

// ---- nodes on the network, and their power ----

// NodePower: how the console can power a node off and on, besides asking
// its OS (reboot, shut down).
type NodePower struct {
	// The switch port it's on, if the switch gives it PoE.
	PoE *NodePoE `json:"poe,omitempty"`
	// Its MAC address, for Wake-on-LAN.
	MAC string `json:"mac,omitempty"`
	// Where it's plugged in, when that's an outlet the console can switch
	// (BALSA_POWER's on/off/cycle URLs): which of those there are.
	Outlet []string `json:"outlet,omitempty"`
	// What the console can do: power-on, power-cycle. Empty: nothing.
	Can []string `json:"can,omitempty"`
	// How it would do each: outlet, wol, poe (power on); poe, outlet,
	// outlet-off-on (power cycle).
	OnBy    string `json:"onBy,omitempty"`
	CycleBy string `json:"cycleBy,omitempty"`
}

type NodePoE struct {
	Device    string `json:"device"` // namespace/name of the device object
	Name      string `json:"name"`   // the device's name
	Port      int    `json:"port"`
	PortName  string `json:"portName,omitempty"`
	PowerW    string `json:"powerW,omitempty"`
	Requested string `json:"requested,omitempty"` // a cycle the operator hasn't done yet
}

// PowerConfig is BALSA_POWER: per node, what powers it, when the network
// can't tell. Everything is optional; a node the network shows on a PoE
// port, or with a MAC address, needs nothing here.
//
//	{"nodes": {"pi-3": {"poe": {"device": "unifi/usw-lite-8", "port": 5}},
//	           "nuc-1": {"mac": "00:00:5e:00:53:ff",
//	                     "cycle": {"url": "http://plug-nuc-1.lan/rpc/Switch.Set?id=0&on=false&toggle_after=5", "method": "GET"}}},
//	 "wol": true}
//
// URLs may use ${VAR}: environment variables (a token from a Secret).
type PowerConfig struct {
	Nodes map[string]NodePowerConfig `json:"nodes,omitempty"`
	// Wake-on-LAN for nodes with a known MAC address (default true, when
	// there's an image to send it from: BALSA_SELF_IMAGE).
	WoL *bool `json:"wol,omitempty"`
}

type NodePowerConfig struct {
	PoE *struct {
		Device string `json:"device"` // namespace/name, or name
		Port   int    `json:"port"`
	} `json:"poe,omitempty"`
	MAC   string  `json:"mac,omitempty"`
	On    *Outlet `json:"on,omitempty"`
	Off   *Outlet `json:"off,omitempty"`
	Cycle *Outlet `json:"cycle,omitempty"`
	// None: don't offer power actions on this node at all.
	None bool `json:"none,omitempty"`
}

// Outlet is one request to a smart plug, PDU or BMC.
type Outlet struct {
	URL     string            `json:"url"`
	Method  string            `json:"method,omitempty"` // default POST
	Body    string            `json:"body,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
}

func parsePowerConfig(v string) (*PowerConfig, error) {
	c := &PowerConfig{}
	if v == "" {
		return c, nil
	}
	dec := json.NewDecoder(strings.NewReader(v))
	dec.DisallowUnknownFields()
	if err := dec.Decode(c); err != nil {
		return nil, err
	}
	for name, n := range c.Nodes {
		if n.MAC != "" {
			hw, err := net.ParseMAC(n.MAC)
			if err != nil {
				return nil, fmt.Errorf("nodes.%s.mac: %w", name, err)
			}
			n.MAC = hw.String()
			c.Nodes[name] = n
		}
		for what, o := range map[string]*Outlet{"on": n.On, "off": n.Off, "cycle": n.Cycle} {
			if o != nil && !strings.HasPrefix(o.URL, "http://") && !strings.HasPrefix(o.URL, "https://") {
				return nil, fmt.Errorf("nodes.%s.%s.url: want http(s)://", name, what)
			}
		}
	}
	return c, nil
}

func (c *PowerConfig) wol() bool { return c == nil || c.WoL == nil || *c.WoL }

// applyPower works out, for each node, what powers it: the network (the
// switch port its address is on, its MAC address) and BALSA_POWER, which
// wins.
func applyPower(s *Snapshot, cfg *PowerConfig, canWoL bool) {
	if cfg == nil {
		cfg = &PowerConfig{}
	}
	byIP := map[string]int{}
	for i, n := range s.Nodes {
		if n.IP != "" {
			byIP[n.IP] = i
		}
	}
	found := make([]NodePower, len(s.Nodes))
	if s.Network != nil {
		for di := range s.Network.Devices {
			d := &s.Network.Devices[di]
			for pi := range d.Ports {
				p := &d.Ports[pi]
				for ci := range p.Clients {
					c := &p.Clients[ci]
					i, ok := byIP[c.IP]
					if !ok {
						continue
					}
					c.Node = s.Nodes[i].Name
					found[i].MAC = c.MAC
					if p.PoE != nil && p.PoE.Mode != "off" && len(p.Clients) == 1 {
						found[i].PoE = &NodePoE{Device: d.Namespace + "/" + d.ID, Name: d.Name, Port: p.Idx, PortName: p.Name, PowerW: p.PoE.PowerW}
					}
				}
			}
			for ci := range d.Clients {
				if i, ok := byIP[d.Clients[ci].IP]; ok {
					d.Clients[ci].Node = s.Nodes[i].Name
					found[i].MAC = d.Clients[ci].MAC
				}
			}
		}
	}
	for i := range s.Nodes {
		p := found[i]
		if c, ok := cfg.Nodes[s.Nodes[i].Name]; ok {
			if c.None {
				continue
			}
			if c.MAC != "" {
				p.MAC = c.MAC
			}
			if c.PoE != nil {
				p.PoE = configuredPoE(s.Network, c.PoE.Device, c.PoE.Port)
			}
			for name, o := range map[string]*Outlet{"on": c.On, "off": c.Off, "cycle": c.Cycle} {
				if o != nil {
					p.Outlet = append(p.Outlet, name)
				}
			}
			sort.Strings(p.Outlet)
		}
		if p.PoE != nil && s.Network != nil {
			p.PoE.Requested = pendingCycle(s.Network, p.PoE)
		}
		has := func(o string) bool { return contains(p.Outlet, o) }
		if p.PoE != nil || has("cycle") || (has("on") && has("off")) {
			p.Can = append(p.Can, "power-cycle")
		}
		if has("on") || p.PoE != nil || (p.MAC != "" && canWoL && cfg.wol()) {
			p.Can = append(p.Can, "power-on")
			p.OnBy = powerOnWay(&p, cfg, canWoL)
		}
		p.CycleBy = powerCycleWay(&p)
		if p.PoE != nil || p.MAC != "" || len(p.Outlet) > 0 {
			s.Nodes[i].Power = &p
		}
	}
}

// configuredPoE: a port BALSA_POWER names, with what the network says
// about it.
func configuredPoE(n *LAN, device string, port int) *NodePoE {
	ns, name, ok := strings.Cut(device, "/")
	if !ok {
		ns, name = "", device
	}
	p := &NodePoE{Device: device, Name: name, Port: port}
	if n == nil {
		return p
	}
	for _, d := range n.Devices {
		if d.ID != name || (ns != "" && d.Namespace != ns) {
			continue
		}
		p.Device, p.Name = d.Namespace+"/"+d.ID, d.Name
		for _, dp := range d.Ports {
			if dp.Idx == port {
				p.PortName = dp.Name
				if dp.PoE != nil {
					p.PowerW = dp.PoE.PowerW
				}
			}
		}
	}
	return p
}

func pendingCycle(n *LAN, p *NodePoE) string {
	for _, d := range n.Devices {
		if d.Namespace+"/"+d.ID != p.Device {
			continue
		}
		for _, a := range d.Actions {
			if a.Name == fmt.Sprintf("power-cycle-port.%d", p.Port) && a.Result == "" {
				return a.Request
			}
		}
	}
	return ""
}

// ---- acting ----

// DeviceAction: one act on one network device.
type DeviceAction struct {
	Namespace string `json:"-"`
	Device    string `json:"-"`
	Action    string `json:"-"` // restart, upgrade, power-cycle-port
	Port      int    `json:"port,omitempty"`
	User      string `json:"-"`
}

var deviceActions = map[string]bool{"restart": true, "upgrade": true, "power-cycle-port": true}

// handleDeviceAction: POST /api/network/devices/{namespace}/{device}/{action}.
func (s *server) handleDeviceAction(w http.ResponseWriter, r *http.Request) {
	id := who(r)
	if !contains(s.actionsFor(id), "network") {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "network actions are off (BALSA_ACTIONS), or you can't use them"})
		return
	}
	req := DeviceAction{Namespace: r.PathValue("namespace"), Device: r.PathValue("device"), Action: r.PathValue("action"), User: firstNonEmpty(id.Name, "someone")}
	if !deviceActions[req.Action] {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such action: " + req.Action})
		return
	}
	if r.ContentLength != 0 {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad request: " + err.Error()})
			return
		}
	}
	if !dnsLabel.MatchString(req.Namespace) || !nodeName(req.Device) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad device"})
		return
	}
	if req.Action == "power-cycle-port" && (req.Port < 1 || req.Port > 512) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "which port?"})
		return
	}
	msg, err := s.act.DeviceAction(r.Context(), req)
	s.actionResult(w, err, msg, "device action", "device", req.Namespace+"/"+req.Device, "action", req.Action, "user", req.User)
}

// deviceRequest: the annotation that asks the operator for an action, and
// the device as the snapshot has it, checked.
func deviceRequest(n *LAN, req DeviceAction) (key string, d *NetDevice, err error) {
	if n == nil {
		return "", nil, badAction("the console doesn't read network devices (BALSA_NETWORK_DEVICES)")
	}
	for i := range n.Devices {
		if n.Devices[i].Namespace == req.Namespace && n.Devices[i].ID == req.Device {
			d = &n.Devices[i]
		}
	}
	if d == nil {
		return "", nil, &actionError{http.StatusNotFound, "no device " + req.Namespace + "/" + req.Device}
	}
	name := req.Action
	switch req.Action {
	case "upgrade":
		if !d.Upgradable {
			return "", nil, badAction("%s has no firmware upgrade waiting", d.Name)
		}
	case "power-cycle-port":
		var port *NetPort
		for i := range d.Ports {
			if d.Ports[i].Idx == req.Port {
				port = &d.Ports[i]
			}
		}
		switch {
		case port == nil:
			return "", nil, badAction("%s has no port %d", d.Name, req.Port)
		case port.PoE == nil || port.PoE.Mode == "off":
			return "", nil, badAction("port %d on %s doesn't give PoE", req.Port, d.Name)
		}
		name = fmt.Sprintf("power-cycle-port.%d", req.Port)
	}
	for _, a := range d.Actions {
		if a.Name == name && a.Result == "" {
			return "", nil, badAction("%s on %s is already asked for; waiting for the operator", name, d.Name)
		}
	}
	return annDevice + name, d, nil
}

func deviceMessage(d *NetDevice, req DeviceAction) string {
	switch req.Action {
	case "restart":
		return d.Name + " is restarting"
	case "upgrade":
		return fmt.Sprintf("%s is upgrading to %s", d.Name, firstNonEmpty(d.UpgradeTo, "its latest firmware"))
	}
	return fmt.Sprintf("port %d on %s is power cycling", req.Port, d.Name)
}

// requestDevice annotates the device object: the operator does the rest.
func (k *Kube) requestDevice(ctx context.Context, ns, name, key string) error {
	if k.devices == nil {
		return badAction("the console doesn't read network devices (BALSA_NETWORK_DEVICES)")
	}
	patch, _ := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": map[string]string{key: time.Now().UTC().Format(time.RFC3339Nano)}}})
	_, err := k.dyn.Resource(*k.devices).Namespace(ns).Patch(ctx, name, types.MergePatchType, patch, metav1.PatchOptions{FieldManager: "balsa-console"})
	return err
}

func (k *Kube) DeviceAction(ctx context.Context, req DeviceAction) (string, error) {
	n, err := k.network(ctx)
	if err != nil {
		return "", err
	}
	key, d, err := deviceRequest(n, req)
	if err != nil {
		return "", err
	}
	if err := k.requestDevice(ctx, req.Namespace, req.Device, key); err != nil {
		return "", err
	}
	return deviceMessage(d, req), nil
}

// ---- outlets ----

func callOutlet(ctx context.Context, o *Outlet) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	method := firstNonEmpty(strings.ToUpper(o.Method), http.MethodPost)
	var body *strings.Reader
	if o.Body != "" {
		body = strings.NewReader(os.ExpandEnv(o.Body))
	} else {
		body = strings.NewReader("")
	}
	req, err := http.NewRequestWithContext(ctx, method, os.ExpandEnv(o.URL), body)
	if err != nil {
		return err
	}
	for k, v := range o.Headers {
		req.Header.Set(k, os.ExpandEnv(v))
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		// Not the URL: it may hold a token.
		return fmt.Errorf("the outlet didn't answer: %s", siteError(err))
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("the outlet said %s", resp.Status)
	}
	return nil
}
