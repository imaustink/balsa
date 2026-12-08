package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
)

var gvrDevice = schema.GroupVersionResource{Group: "unifi.example.com", Version: "v1alpha1", Resource: "devices"}

func testSwitch(annotations map[string]any, requests ...any) *unstructured.Unstructured {
	u := obj("unifi.example.com/v1alpha1", "Device", "unifi", "rack", map[string]any{
		"spec": map[string]any{"mac": "00:00:5e:00:53:02", "name": "Rack switch"},
		"status": map[string]any{
			"conditions": []any{map[string]any{"type": "Ready", "status": "True"}},
			"actions":    requests,
			"observed": map[string]any{
				"state": "Connected", "model": "US8P60", "modelName": "USW 8 PoE", "type": "usw", "version": "7.1",
				"upgradable": true, "upgradeTo": "7.2", "ip": "192.0.2.2", "uptime": int64(3600),
				"observedAt": "2026-12-02T10:00:00Z",
				"ports": []any{
					map[string]any{"idx": int64(2), "name": "nuc", "up": true, "speed": int64(1000),
						"clients": []any{map[string]any{"mac": "00:00:5e:00:53:a2", "ip": "192.0.2.12", "name": "nuc"}}},
					map[string]any{"idx": int64(1), "name": "pi", "up": true, "speed": int64(1000),
						"poe":     map[string]any{"capable": true, "mode": "auto", "powerW": "5.10"},
						"clients": []any{map[string]any{"mac": "00:00:5e:00:53:a1", "ip": "192.0.2.11", "name": "pi"}}},
					map[string]any{"idx": int64(3), "name": "off", "poe": map[string]any{"capable": true, "mode": "off"}},
					map[string]any{"idx": int64(4), "name": "no poe", "poe": map[string]any{"capable": false}},
				},
			},
		},
	})
	if annotations != nil {
		u.Object["metadata"].(map[string]any)["annotations"] = annotations
	}
	return u
}

func testAP() *unstructured.Unstructured {
	return obj("unifi.example.com/v1alpha1", "Device", "unifi", "ap", map[string]any{
		"spec": map[string]any{"mac": "00:00:5e:00:53:03"},
		"status": map[string]any{"observed": map[string]any{
			"state": "Connected", "type": "uap",
			"clients": []any{map[string]any{"mac": "00:00:5e:00:53:b1", "ip": "192.0.2.13", "essid": "home", "signal": int64(-52), "rxBytes": int64(10), "txBytes": int64(20)}},
		}},
	})
}

func netKube(objs []runtime.Object, devices ...runtime.Object) (*Kube, *fake.Clientset, *dynamicfake.FakeDynamicClient) {
	cs := fake.NewSimpleClientset(objs...)
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{gvrDevice: "DeviceList", gvrController: "ControllerList"}, devices...)
	d, c := gvrDevice, gvrController
	return &Kube{cs: cs, dyn: dyn, devices: &d, controller: &c, power: &PowerConfig{}, host: hostJob{Namespace: "kube-system"}}, cs, dyn
}

func readyNode(name, ip string, ready bool) *corev1.Node {
	n := testNode(name, nil)
	st := corev1.ConditionFalse
	if ready {
		st = corev1.ConditionTrue
	}
	n.Status.Conditions = []corev1.NodeCondition{{Type: corev1.NodeReady, Status: st}}
	n.Status.Addresses = []corev1.NodeAddress{{Type: corev1.NodeInternalIP, Address: ip}}
	return n
}

func TestNetworkRead(t *testing.T) {
	ctrl := obj("router.example.com/v1alpha1", "Controller", "unifi", "home", map[string]any{
		"status": map[string]any{"site": map[string]any{
			"wan":     map[string]any{"up": true, "ip": "198.51.100.1", "isp": "Fiber", "latencyMs": int64(9), "downloadBps": int64(1000), "uploadBps": int64(200), "uptime": int64(60), "availability": "99.9"},
			"clients": map[string]any{"wired": int64(4), "wireless": int64(7)},
			"remoteAccess": []any{
				map[string]any{"type": "teleport", "name": "Teleport", "subnet": "192.0.2.129/28", "clients": []any{
					map[string]any{"name": "travel-router", "ip": "192.0.2.134", "uptime": int64(583), "rxBytes": int64(55), "txBytes": int64(264)}}},
				map[string]any{"type": "wireguard", "name": "WireGuard", "subnet": "192.0.2.145/28", "port": int64(51820)},
			},
		}},
	})
	k, _, _ := netKube(nil, testAP(), testSwitch(map[string]any{
		annDevice + "restart":            "t2",
		annDevice + "power-cycle-port.1": "t1",
		"other/annotation":               "x",
	}, map[string]any{"name": "power-cycle-port.1", "request": "t1", "result": "Succeeded", "time": "2026-12-02T10:00:01Z"}), ctrl)
	n, err := k.network(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(n.Devices) != 2 || n.Devices[0].ID != "rack" || n.Devices[1].ID != "ap" {
		t.Fatalf("switch before AP: %+v", n.Devices)
	}
	sw := n.Devices[0]
	if sw.Name != "Rack switch" || sw.Model != "USW 8 PoE" || !sw.Upgradable || sw.UpgradeTo != "7.2" || sw.Uptime != 3600 || !sw.Ready || sw.ObservedAt == nil {
		t.Errorf("switch: %+v", sw)
	}
	if len(sw.Ports) != 4 || sw.Ports[0].Idx != 1 || sw.Ports[0].PoE == nil || sw.Ports[0].PoE.PowerW != "5.10" || sw.Ports[1].PoE != nil || sw.Ports[3].PoE != nil {
		t.Errorf("ports: %+v", sw.Ports)
	}
	if got := fmt.Sprint(sw.Actions); !strings.Contains(got, "power-cycle-port.1 t1 Succeeded") || !strings.Contains(got, "restart t2  ") {
		t.Errorf("requests: %s", got)
	}
	if ap := n.Devices[1]; ap.Name != "ap" || len(ap.Clients) != 1 || ap.Clients[0].Signal != -52 || ap.Clients[0].TxBytes != 20 {
		t.Errorf("ap: %+v", ap)
	}
	if n.WAN == nil || !n.WAN.Up || n.WAN.ISP != "Fiber" || n.WAN.LatencyMs != 9 || n.Wired != 4 || n.Wireless != 7 {
		t.Errorf("site: %+v %+v", n.WAN, n)
	}
	if got := fmt.Sprintf("%+v", n.RemoteAccess); got != "[{Type:teleport Name:Teleport Subnet:192.0.2.129/28 Port:0 Clients:[{Name:travel-router IP:192.0.2.134 Uptime:583 RxBytes:55 TxBytes:264}]} {Type:wireguard Name:WireGuard Subnet:192.0.2.145/28 Port:51820 Clients:[]}]" {
		t.Errorf("remoteAccess: %s", got)
	}

	none := &Kube{}
	if n, err := none.network(context.Background()); n != nil || err != nil {
		t.Errorf("no devices resource: %v %v", n, err)
	}
}

func TestApplyPower(t *testing.T) {
	k, _, _ := netKube(nil, testSwitch(nil), testAP())
	lan, _ := k.network(context.Background())
	s := &Snapshot{Network: lan, Nodes: []Node{
		{Name: "pi", IP: "192.0.2.11"}, {Name: "nuc", IP: "192.0.2.12"}, {Name: "wifi", IP: "192.0.2.13"},
		{Name: "far", IP: "198.51.100.9"}, {Name: "plug", IP: "198.51.100.10"}, {Name: "skip", IP: "198.51.100.99"},
	}}
	cfg, err := parsePowerConfig(`{"nodes": {
		"plug": {"on": {"url": "http://plug/on"}, "off": {"url": "http://plug/off"}},
		"far":  {"poe": {"device": "rack", "port": 3}, "mac": "00-00-5E-00-53-FF"},
		"skip": {"none": true}}}`)
	if err != nil {
		t.Fatal(err)
	}
	applyPower(s, cfg, true)
	p := func(i int) string {
		pw := s.Nodes[i].Power
		if pw == nil {
			return "nil"
		}
		poe := ""
		if pw.PoE != nil {
			poe = fmt.Sprintf("%s:%d", pw.PoE.Device, pw.PoE.Port)
		}
		return fmt.Sprintf("poe=%s mac=%s outlet=%v can=%v", poe, pw.MAC, pw.Outlet, pw.Can)
	}
	for i, want := range []string{
		"poe=unifi/rack:1 mac=00:00:5e:00:53:a1 outlet=[] can=[power-cycle power-on]",
		"poe= mac=00:00:5e:00:53:a2 outlet=[] can=[power-on]",
		"poe= mac=00:00:5e:00:53:b1 outlet=[] can=[power-on]",
		"poe=unifi/rack:3 mac=00:00:5e:00:53:ff outlet=[] can=[power-cycle power-on]",
		"poe= mac= outlet=[off on] can=[power-cycle power-on]",
		"nil",
	} {
		if got := p(i); got != want {
			t.Errorf("%s: %s, want %s", s.Nodes[i].Name, got, want)
		}
	}
	if s.Network.Devices[0].Ports[0].Clients[0].Node != "pi" || s.Network.Devices[1].Clients[0].Node != "wifi" {
		t.Error("clients aren't named after their nodes")
	}
	// No image to send Wake-on-LAN from, or turned off: no power-on by it.
	s.Nodes[1].Power = nil
	applyPower(s, &PowerConfig{}, false)
	if got := p(1); got != "poe= mac=00:00:5e:00:53:a2 outlet=[] can=[]" {
		t.Errorf("no wol: %s", got)
	}
	off := false
	applyPower(s, &PowerConfig{WoL: &off}, true)
	if got := p(1); got != "poe= mac=00:00:5e:00:53:a2 outlet=[] can=[]" {
		t.Errorf("wol off: %s", got)
	}
	// Without a network, only what's configured.
	s2 := &Snapshot{Nodes: []Node{{Name: "far"}}}
	applyPower(s2, cfg, true)
	if s2.Nodes[0].Power == nil || s2.Nodes[0].Power.PoE.Device != "rack" {
		t.Errorf("configured without a network: %+v", s2.Nodes[0].Power)
	}
}

func TestParsePowerConfig(t *testing.T) {
	for _, bad := range []string{
		`{"nodes": {"a": {"mac": "nope"}}}`,
		`{"nodes": {"a": {"on": {"url": "file:///etc/passwd"}}}}`,
		`{"nodes": {"a": {"bogus": 1}}}`,
		`[`,
	} {
		if _, err := parsePowerConfig(bad); err == nil {
			t.Errorf("%s: no error", bad)
		}
	}
	if c, err := parsePowerConfig(""); err != nil || !c.wol() {
		t.Errorf("empty: %v %v", c, err)
	}
}

func TestDeviceAction(t *testing.T) {
	ctx := context.Background()
	k, _, dyn := netKube(nil, testSwitch(map[string]any{annDevice + "restart": "pending"}))
	ann := func() map[string]string {
		u, err := dyn.Resource(gvrDevice).Namespace("unifi").Get(ctx, "rack", metav1.GetOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return u.GetAnnotations()
	}
	if msg, err := k.DeviceAction(ctx, DeviceAction{Namespace: "unifi", Device: "rack", Action: "upgrade"}); err != nil || msg != "Rack switch is upgrading to 7.2" {
		t.Fatalf("upgrade: %q %v", msg, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, ann()[annDevice+"upgrade"]); err != nil {
		t.Errorf("upgrade annotation: %v", ann())
	}
	if _, err := k.DeviceAction(ctx, DeviceAction{Namespace: "unifi", Device: "rack", Action: "power-cycle-port", Port: 1}); err != nil {
		t.Fatal(err)
	}
	if ann()[annDevice+"power-cycle-port.1"] == "" {
		t.Errorf("port annotation: %v", ann())
	}
	for _, c := range []struct {
		req  DeviceAction
		code int
		want string
	}{
		{DeviceAction{Namespace: "unifi", Device: "rack", Action: "restart"}, 422, "already asked for"},
		{DeviceAction{Namespace: "unifi", Device: "rack", Action: "power-cycle-port", Port: 2}, 422, "doesn't give PoE"},
		{DeviceAction{Namespace: "unifi", Device: "rack", Action: "power-cycle-port", Port: 3}, 422, "doesn't give PoE"},
		{DeviceAction{Namespace: "unifi", Device: "rack", Action: "power-cycle-port", Port: 9}, 422, "no port 9"},
		{DeviceAction{Namespace: "unifi", Device: "gone", Action: "restart"}, 404, "no device"},
	} {
		_, err := k.DeviceAction(ctx, c.req)
		var ae *actionError
		if !errors.As(err, &ae) || ae.code != c.code || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%+v: %v", c.req, err)
		}
	}
	if _, _, err := deviceRequest(nil, DeviceAction{}); err == nil {
		t.Error("no network: no error")
	}
	n := &LAN{Devices: []NetDevice{{ID: "x", Namespace: "y", Name: "X"}}}
	if _, _, err := deviceRequest(n, DeviceAction{Namespace: "y", Device: "x", Action: "upgrade"}); err == nil || !strings.Contains(err.Error(), "no firmware upgrade") {
		t.Errorf("not upgradable: %v", err)
	}
	if err := (&Kube{}).requestDevice(ctx, "a", "b", "c"); err == nil {
		t.Error("no devices resource: no error")
	}
}

func TestPowerActions(t *testing.T) {
	ctx := context.Background()
	var calls []string
	plug := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
		if r.URL.Path == "/broken" {
			w.WriteHeader(500)
		}
	}))
	defer plug.Close()
	t.Setenv("PLUG_TOKEN", "s3cret")
	nodes := []runtime.Object{
		readyNode("pi", "192.0.2.11", true), readyNode("nuc", "192.0.2.12", false),
		readyNode("plug", "198.51.100.10", true), readyNode("bare", "198.51.100.11", false), readyNode("helper", "198.51.100.12", true),
	}
	k, cs, dyn := netKube(nodes, testSwitch(nil))
	var err error
	k.power, err = parsePowerConfig(fmt.Sprintf(`{"nodes": {"plug": {"cycle": {"url": "%s/cycle", "headers": {"Authorization": "Bearer ${PLUG_TOKEN}"}}, "on": {"url": "%s/broken", "method": "get"}}}}`, plug.URL, plug.URL))
	if err != nil {
		t.Fatal(err)
	}
	k.selfImage = "ghcr.io/example/console:1"
	act := func(node, action string) (string, error) {
		return k.NodeAction(ctx, NodeAction{Node: node, Action: action, User: "alice"})
	}

	// PoE: an annotation on the switch.
	if msg, err := act("pi", "power-cycle"); err != nil || !strings.Contains(msg, "port 1 on Rack switch") {
		t.Fatalf("poe: %q %v", msg, err)
	}
	u, _ := dyn.Resource(gvrDevice).Namespace("unifi").Get(ctx, "rack", metav1.GetOptions{})
	if u.GetAnnotations()[annDevice+"power-cycle-port.1"] == "" {
		t.Errorf("no annotation: %v", u.GetAnnotations())
	}
	if _, err := act("pi", "power-cycle"); err == nil || !strings.Contains(err.Error(), "already asked for") {
		t.Errorf("twice: %v", err)
	}
	if _, err := act("pi", "power-on"); err == nil || !strings.Contains(err.Error(), "up already") {
		t.Errorf("power on a node that's up: %v", err)
	}

	// Wake-on-LAN: a Job on another node that's up.
	if msg, err := act("nuc", "power-on"); err != nil || !strings.Contains(msg, "00:00:5e:00:53:a2") {
		t.Fatalf("wol: %q %v", msg, err)
	}
	jobs, _ := cs.BatchV1().Jobs("kube-system").List(ctx, metav1.ListOptions{})
	if len(jobs.Items) != 1 {
		t.Fatalf("jobs: %d", len(jobs.Items))
	}
	j := jobs.Items[0].Spec.Template.Spec
	if j.NodeName == "nuc" || j.NodeName == "bare" || !j.HostNetwork || j.Containers[0].Image != "ghcr.io/example/console:1" ||
		strings.Join(j.Containers[0].Command, " ") != "/console wol 00:00:5e:00:53:a2" || *j.SecurityContext.RunAsNonRoot != true {
		t.Errorf("wol job: %+v", j)
	}
	if _, err := act("nuc", "power-cycle"); err == nil || !strings.Contains(err.Error(), "can't power cycle") {
		t.Errorf("nothing to cycle nuc with: %v", err)
	}

	// An outlet.
	if msg, err := act("plug", "power-cycle"); err != nil || msg != "plug's outlet is power cycling" {
		t.Fatalf("outlet: %q %v", msg, err)
	}
	if strings.Join(calls, "|") != "POST /cycle Bearer s3cret" {
		t.Errorf("outlet calls: %v", calls)
	}
	cs.CoreV1().Nodes().UpdateStatus(ctx, readyNode("plug", "198.51.100.10", false), metav1.UpdateOptions{})
	if _, err := act("plug", "power-on"); err == nil || !strings.Contains(err.Error(), "500") {
		t.Errorf("a broken outlet: %v", err)
	}

	// Nothing at all.
	if _, err := act("bare", "power-on"); err == nil || !strings.Contains(err.Error(), "can't power bare on") {
		t.Errorf("bare: %v", err)
	}
	// Events say who.
	evs, _ := cs.CoreV1().Events("default").List(ctx, metav1.ListOptions{})
	found := false
	for _, e := range evs.Items {
		found = found || (e.Reason == "ConsolePower-cycle" && strings.Contains(e.Message, "alice"))
	}
	if !found {
		t.Errorf("no event for the power cycle: %d events", len(evs.Items))
	}
}

func TestPowerOffOn(t *testing.T) {
	if testing.Short() {
		t.Skip("waits 5s between off and on")
	}
	var calls []string
	plug := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls = append(calls, r.URL.Path) }))
	defer plug.Close()
	k, _, _ := netKube([]runtime.Object{readyNode("p", "198.51.100.1", true)})
	k.power, _ = parsePowerConfig(fmt.Sprintf(`{"nodes": {"p": {"on": {"url": "%s/on"}, "off": {"url": "%s/off"}}}}`, plug.URL, plug.URL))
	if msg, err := k.NodeAction(context.Background(), NodeAction{Node: "p", Action: "power-cycle"}); err != nil || !strings.Contains(msg, "off and on") {
		t.Fatalf("%q %v", msg, err)
	}
	if strings.Join(calls, " ") != "/off /on" {
		t.Errorf("calls: %v", calls)
	}
}

func TestWoLJobNameAndPacket(t *testing.T) {
	j := wolJob("kube-system", "img", "a", strings.Repeat("n", 60), "00:00:5e:00:53:ff", time.Unix(1700000000, 0))
	if len(j.Name) > 63 || j.Name != "balsa-wol-1700000000" {
		t.Errorf("name: %s", j.Name)
	}
	var _ *batchv1.Job = j
	p, err := magicPacket("00:00:5e:00:53:ff")
	if err != nil || len(p) != 102 || !bytes.Equal(p[:6], bytes.Repeat([]byte{0xff}, 6)) || !bytes.Equal(p[96:], []byte{0x00, 0x00, 0x5e, 0x00, 0x53, 0xff}) {
		t.Errorf("packet: %x %v", p, err)
	}
	if _, err := magicPacket("00:00:5e:00:53:ff:00:11"); err == nil { // check-public: ok (an EUI-64)
		t.Error("an EUI-64: no error")
	}
	if err := wakeOnLAN(nil); err == nil {
		t.Error("no MAC: no error")
	}
	if err := wakeOnLAN([]string{"zz"}); err == nil {
		t.Error("bad MAC: no error")
	}
}

func TestNetworkAPI(t *testing.T) {
	s, d := demoServer(t)
	s.act = d
	h := s.routes(nil)
	if w := do(h, "POST", "/api/network/devices/unifi/switch-rack/restart", ""); w.Code != http.StatusForbidden {
		t.Fatalf("off: %d %s", w.Code, w.Body)
	}
	s.actions = []string{"nodes"}
	if w := do(h, "POST", "/api/nodes/pi-01/power-cycle", ""); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "power actions are off") {
		t.Fatalf("power off: %d %s", w.Code, w.Body)
	}
	s.actions = []string{"nodes", "power", "network"}
	for _, c := range []struct {
		path, body string
		code       int
		want       string
	}{
		{"/api/network/devices/unifi/switch-rack/explode", "", 404, "no such action"},
		{"/api/network/devices/unifi/switch-rack/power-cycle-port", "", 400, "which port"},
		{"/api/network/devices/unifi/switch-rack/power-cycle-port", `{"port":8}`, 422, "doesn't give PoE"},
		{"/api/network/devices/Bad_NS/switch-rack/restart", "", 400, "bad device"},
		{"/api/network/devices/unifi/switch-rack/restart", "{", 400, "bad request"},
		{"/api/network/devices/unifi/switch-rack/restart", "", 200, "Rack switch is restarting"},
		{"/api/network/devices/unifi/switch-rack/restart", "", 422, "already asked for"},
		{"/api/network/devices/unifi/switch-rack/power-cycle-port", `{"port":6}`, 200, "port 6 on Rack switch"},
		{"/api/nodes/pi-03/power-cycle", "", 200, "port 3 on Rack switch"},
		{"/api/nodes/pi-03/power-cycle", "", 422, "already asked for"},
		{"/api/nodes/nuc-01/power-cycle", "", 200, "outlet"},
		{"/api/nodes/pi-01/power-on", "", 422, "up already"},
	} {
		if w := do(h, "POST", c.path, c.body); w.Code != c.code || !strings.Contains(w.Body.String(), c.want) {
			t.Errorf("%s %s: %d %s", c.path, c.body, w.Code, w.Body)
		}
	}
	snap, _ := d.Snapshot(context.Background())
	for _, n := range snap.Nodes {
		if (n.Name == "pi-03" || n.Name == "nuc-01") && n.Ready {
			t.Errorf("%s is still up after a power cycle", n.Name)
		}
		if n.Name == "pi-03" && (n.Power == nil || n.Power.PoE.Requested == "") {
			t.Errorf("pi-03: no pending request: %+v", n.Power)
		}
	}
	// The pretend operator gets to them.
	d.sim.settle = 0
	snap, _ = d.Snapshot(context.Background())
	sw := snap.Network.Devices[1]
	if sw.State != "Provisioning" || len(sw.Actions) != 3 {
		t.Errorf("switch after: %s %+v", sw.State, sw.Actions)
	}
	for _, a := range sw.Actions {
		if a.Result != "Succeeded" {
			t.Errorf("%s: %q", a.Name, a.Result)
		}
	}
	if w := do(h, "POST", "/api/network/devices/unifi/switch-rack/upgrade", ""); w.Code != 200 {
		t.Fatalf("upgrade: %d %s", w.Code, w.Body)
	}
	d.sim.upgrade = 0
	snap, _ = d.Snapshot(context.Background())
	if sw := snap.Network.Devices[1]; sw.Upgradable || sw.Version != "7.2.123.16565" {
		t.Errorf("after the upgrade: %+v", sw)
	}
	// The fixture pretends the same way.
	f := &Fixture{sim: newNodeSim()}
	if _, err := f.sim.device(DeviceAction{Namespace: "unifi", Device: "ap-hallway", Action: "restart"}, snap, time.Now()); err != nil {
		t.Error(err)
	}
}
