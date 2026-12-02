package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// withFirmware sets spec.firmware.version of one Device in the demo's file,
// the way the frontend does: one line added under its spec.
func withFirmware(t *testing.T, content, device, version string) string {
	t.Helper()
	marker := "  name: " + device + "\n"
	i := strings.Index(content, marker)
	if i < 0 {
		t.Fatalf("no device %s", device)
	}
	j := strings.Index(content[i:], "spec:\n")
	at := i + j + len("spec:\n")
	return content[:at] + "  firmware:\n    version: \"" + version + "\"\n" + content[at:]
}

func TestCheckDevices(t *testing.T) {
	rules := Rules{AppsPath: "apps", DevicesPath: "network/devices",
		DeviceFiles: map[string]string{demoDevicesFile: demoDevicesYAML}}
	propose := func(changes ...FileChange) error {
		return validateChanges(&ProposeRequest{Title: "t", Changes: changes}, rules)
	}
	ok := withFirmware(t, demoDevicesYAML, "switch-rack", "7.2.123.16565")
	if err := propose(FileChange{Path: demoDevicesFile, Content: ok}); err != nil {
		t.Fatalf("firmware only: %v", err)
	}
	both := withFirmware(t, withFirmware(t, demoDevicesYAML, "gateway", "latest"), "ap-hallway", "6.7.10")
	if err := propose(FileChange{Path: demoDevicesFile, Content: both}); err != nil {
		t.Fatalf("two devices: %v", err)
	}
	// Comments and formatting don't count; removing spec.firmware is fine.
	if err := propose(FileChange{Path: demoDevicesFile, Content: strings.ReplaceAll(demoDevicesYAML, "# UniFi id", "# id")}); err != nil {
		t.Fatalf("comments: %v", err)
	}

	bad := map[string]struct {
		c    FileChange
		want string
	}{
		"another field": {FileChange{Path: demoDevicesFile, Content: strings.Replace(ok, "ledOverride: \"on\"", "ledOverride: \"off\"", 1)},
			"object 2 (Device switch-rack) changes otherwise"},
		"a mode change": {FileChange{Path: demoDevicesFile, Content: strings.Replace(ok, "mode: Manage", "mode: Observe", 1)},
			"object 1 (Device gateway) changes otherwise"},
		"an object removed": {FileChange{Path: demoDevicesFile, Content: ok[:strings.LastIndex(ok, "---")]},
			"the file had 3 objects, now 2"},
		"an object added": {FileChange{Path: demoDevicesFile, Content: ok + "---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: x\n"},
			"the file had 3 objects, now 4"},
		"reordered": {FileChange{Path: demoDevicesFile, Content: func() string {
			docs := strings.Split(demoDevicesYAML, "---\n")
			return docs[0] + "---\n" + docs[2] + "---\n" + docs[1] + "---\n" + docs[3]
		}()}, "object 1 (Device switch-rack) changes otherwise"},
		"firmware with more": {FileChange{Path: demoDevicesFile, Content: strings.Replace(ok, "    version:", "    channel: beta\n    version:", 1)},
			"must be {version"},
		"a bad version": {FileChange{Path: demoDevicesFile, Content: withFirmware(t, demoDevicesYAML, "gateway", "$(rm -rf)")},
			"must be {version"},
		"deleted":      {FileChange{Path: demoDevicesFile, Delete: true}, "not deleted"},
		"a new file":   {FileChange{Path: "network/devices/new.yaml", Content: ok}, "already there"},
		"not YAML":     {FileChange{Path: demoDevicesFile, Content: "a: [\n"}, "not YAML"},
		"not a YAML":   {FileChange{Path: "network/devices/x.json", Content: "{}"}, "only changes YAML files"},
		"deeper":       {FileChange{Path: "network/devices/sub/x.yaml", Content: ok}, "only apps/<name>.yaml"},
		"outside path": {FileChange{Path: "network/devices/../x.yaml", Content: ok}, "only apps/<name>.yaml"},
	}
	for name, b := range bad {
		if err := propose(b.c); err == nil || !strings.Contains(err.Error(), b.want) {
			t.Errorf("%s: %v, want %q", name, err, b.want)
		}
	}

	// A Device-looking document of another kind gets nothing: spec.firmware
	// is a Device's only.
	cm := "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: x\nspec:\n  a: 1\n"
	rules.DeviceFiles["network/devices/cm.yaml"] = cm
	if err := propose(FileChange{Path: "network/devices/cm.yaml", Content: cm + "  firmware:\n    version: \"1\"\n"}); err == nil {
		t.Error("firmware on a ConfigMap")
	}
	// Without the folder set, its files are like any other path.
	rules.DevicesPath = ""
	if err := propose(FileChange{Path: demoDevicesFile, Content: ok}); err == nil {
		t.Error("devices folder not set up, but allowed")
	}
}

// The server checks against the files as they are in the repo.
func TestProposeFirmware(t *testing.T) {
	s, _ := demoServer(t)
	s.repo.DevicesPath = demoDevicesPath
	h := s.routes(testWeb)
	body := func(content string) string {
		b, _ := json.Marshal(ProposeRequest{Title: "Update Rack switch firmware to 7.2.123.16565",
			Changes: []FileChange{{Path: demoDevicesFile, Content: content}}})
		return string(b)
	}
	if w := do(h, "POST", "/api/proposals", body(withFirmware(t, demoDevicesYAML, "switch-rack", "7.2.123.16565"))); w.Code != 201 {
		t.Fatalf("firmware: %d %s", w.Code, w.Body)
	}
	w := do(h, "POST", "/api/proposals", body(strings.Replace(demoDevicesYAML, "mode: Manage", "mode: Observe", 1)))
	if w.Code != 422 || !strings.Contains(w.Body.String(), "only spec.firmware of Device objects can change here") {
		t.Fatalf("other change: %d %s", w.Code, w.Body)
	}
	var st RepoState
	if w := do(h, "GET", "/api/repo", ""); json.Unmarshal(w.Body.Bytes(), &st) != nil || len(st.Devices) != 1 || st.Devices[0].Path != demoDevicesFile {
		t.Fatalf("repo devices: %s", w.Body)
	}
}

// A merged firmware pull request: the pretend operator upgrades the device,
// and the Firmware condition follows.
func TestDemoFirmware(t *testing.T) {
	d := newDemo()
	d.mergeIn = 0
	d.sim.settle, d.sim.upgrade = 0, time.Hour
	ctx := context.Background()
	sw := func() NetDevice {
		s, err := d.Snapshot(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, n := range s.Network.Devices {
			if n.ID == "switch-rack" {
				return n
			}
		}
		t.Fatal("no switch")
		return NetDevice{}
	}
	if f := sw().Firmware; f != nil {
		t.Fatalf("firmware before: %+v", f)
	}
	content := withFirmware(t, withFirmware(t, demoDevicesYAML, "switch-rack", "7.2.123.16565"), "ap-hallway", "6.0.1")
	if _, err := d.Propose(ctx, ProposeRequest{Title: "fw", Changes: []FileChange{{Path: demoDevicesFile, Content: content}}}, ""); err != nil {
		t.Fatal(err)
	}
	st, _ := d.State(ctx)
	if len(st.Devices) != 1 || st.Devices[0].Content != content {
		t.Fatalf("merged file: %+v", st.Devices)
	}
	n := sw()
	if n.State != "Upgrading" || n.Firmware == nil || n.Firmware.Version != "7.2.123.16565" || n.Firmware.Reason != "Upgrading" {
		t.Fatalf("upgrading: %+v %+v", n, n.Firmware)
	}
	d.sim.upgrade = 0
	n = sw()
	if n.Version != "7.2.123.16565" || n.Upgradable || n.Firmware.Status != "True" || n.Firmware.Message != "running 7.2.123.16565" {
		t.Fatalf("upgraded: %+v %+v", n, n.Firmware)
	}
	var fwAct *NetAction
	for i := range n.Actions {
		if n.Actions[i].Name == "firmware" {
			fwAct = &n.Actions[i]
		}
	}
	if fwAct == nil || fwAct.Request != "7.2.123.16565" || fwAct.Result != "Succeeded" {
		t.Fatalf("firmware action: %+v", n.Actions)
	}
	s, _ := d.Snapshot(ctx)
	for _, x := range s.Network.Devices {
		if x.ID == "ap-hallway" && (x.Firmware == nil || x.Firmware.Reason != "NotOffered" || !strings.Contains(x.Firmware.Message, "offers no upgrade")) {
			t.Fatalf("ap: %+v", x.Firmware)
		}
		if x.ID == "gateway" && x.Firmware != nil {
			t.Fatalf("gateway: %+v", x.Firmware)
		}
	}
}

// The fixture replays merged firmware updates the same way.
func TestFixtureFirmware(t *testing.T) {
	dir := t.TempDir()
	snap := Snapshot{Time: time.Now().UTC(), Cluster: Cluster{Repo: Repo{URL: "https://github.com/example/homelab", AppsPath: "apps", DevicesPath: demoDevicesPath}},
		Network: demoLAN(time.Now())}
	b, _ := json.Marshal(snap)
	os.WriteFile(filepath.Join(dir, "snapshot.json"), b, 0o644)
	b, _ = json.Marshal(RepoState{Devices: []AppFile{{Name: "devices", Path: demoDevicesFile, Content: demoDevicesYAML}}})
	os.WriteFile(filepath.Join(dir, "repo.json"), b, 0o644)
	f, err := newFixture(dir)
	if err != nil {
		t.Fatal(err)
	}
	f.mergeIn, f.sim.settle, f.sim.upgrade = 0, 0, 0
	content := withFirmware(t, demoDevicesYAML, "switch-rack", "latest")
	if _, err := f.Propose(context.Background(), ProposeRequest{Title: "fw", Changes: []FileChange{{Path: demoDevicesFile, Content: content}}}, ""); err != nil {
		t.Fatal(err)
	}
	if st, _ := f.State(context.Background()); len(st.Devices) != 1 || st.Devices[0].Content != content {
		t.Fatalf("merged: %+v", st.Devices)
	}
	s, _ := f.Snapshot(context.Background())
	for _, d := range s.Network.Devices {
		if d.ID == "switch-rack" && (d.Version != "7.2.123.16565" || d.Firmware == nil || d.Firmware.Reason != "UpToDate") {
			t.Fatalf("switch: %+v %+v", d, d.Firmware)
		}
	}
}

// GitHub: every YAML file in the devices folder, and a pull request's
// device files with their content.
func TestGitHubDevices(t *testing.T) {
	b64 := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/repos/you/homelab")
		reply := func(v any) { json.NewEncoder(w).Encode(v) }
		switch {
		case p == "/contents/network/devices":
			reply([]map[string]string{
				{"type": "file", "name": "050-devices.yaml", "path": "network/devices/050-devices.yaml", "sha": "d1"},
				{"type": "file", "name": "README.md", "path": "network/devices/README.md", "sha": "d2"},
				{"type": "dir", "name": "old", "path": "network/devices/old", "sha": "d3"},
			})
		case p == "/contents/network/devices/050-devices.yaml":
			reply(map[string]string{"content": b64(demoDevicesYAML), "encoding": "base64", "sha": "d1"})
		case p == "/contents/apps":
			reply([]map[string]string{})
		case p == "/pulls":
			reply([]map[string]any{{"number": 3, "title": "Update Rack switch firmware", "head": map[string]string{"ref": BranchPrefix + "fw-1", "sha": "h3"}}})
		case p == "/pulls/3/files":
			reply([]map[string]string{{"filename": "network/devices/050-devices.yaml", "status": "modified"}})
		case p == "/commits/h3/status":
			reply(map[string]any{"total_count": 0})
		default:
			w.WriteHeader(404)
			reply(map[string]string{"message": "Not Found"})
		}
	}))
	defer srv.Close()
	g, _ := newGitHub("https://github.com/you/homelab", "main", "apps", nil, srv.URL)
	g.devicesPath = "network/devices"
	st, err := g.State(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Devices) != 1 || st.Devices[0].Path != "network/devices/050-devices.yaml" || st.Devices[0].Content != demoDevicesYAML {
		t.Fatalf("devices: %+v", st.Devices)
	}
	if len(st.Proposals) != 1 || st.Proposals[0].Changes[0].Content != demoDevicesYAML {
		t.Fatalf("proposal: %+v", st.Proposals)
	}
	// Not set up: no devices at all.
	g2, _ := newGitHub("https://github.com/you/homelab", "main", "apps", nil, srv.URL)
	if st, _ := g2.State(context.Background()); st.Devices != nil {
		t.Fatalf("not set up: %+v", st.Devices)
	}
}

// The snapshot carries spec.firmware and the Firmware condition.
func TestNetDeviceFirmware(t *testing.T) {
	u := &unstructured.Unstructured{Object: map[string]any{
		"metadata": map[string]any{"name": "sw", "namespace": "unifi"},
		"spec":     map[string]any{"mac": "00:00:5e:00:53:02", "firmware": map[string]any{"version": "7.2.0"}},
		"status": map[string]any{"conditions": []any{
			map[string]any{"type": "Ready", "status": "True"},
			map[string]any{"type": "Firmware", "status": "False", "reason": "NotOffered", "message": "running 7.1.26; 7.2.0 is not offered"},
		}},
	}}
	d := toNetDevice(u)
	if d.Firmware == nil || d.Firmware.Version != "7.2.0" || d.Firmware.Reason != "NotOffered" || d.Firmware.Message != "running 7.1.26; 7.2.0 is not offered" {
		t.Fatalf("firmware: %+v", d.Firmware)
	}
	delete(u.Object["spec"].(map[string]any), "firmware")
	if d := toNetDevice(u); d.Firmware != nil {
		t.Fatalf("unmanaged: %+v", d.Firmware)
	}
}

// Devices in the folder the console writes router objects to: files with a
// Device in them are device files; the router objects are the router rules',
// and the folder's other files are still nobody's.
func TestCheckDevicesSharedFolder(t *testing.T) {
	obj := func(kind, name string) string {
		return "apiVersion: example.com/v1alpha1\nkind: " + kind + "\nmetadata:\n  name: " + name + "\nspec: {}\n"
	}
	rules := Rules{AppsPath: "apps", DevicesPath: "unifi", RouterPath: "unifi",
		RouterKinds: []RouterKind{{Prefix: ForwardPrefix, APIVersion: "example.com/v1alpha1", Kind: "PortForward"}},
		DeviceFiles: map[string]string{
			"unifi/050-devices.yaml":       demoDevicesYAML,
			"unifi/030-port-forwards.yaml": obj("PortForward", "web"),
			"unifi/portforward-game.yaml":  obj("PortForward", "game"),
		}}
	propose := func(c FileChange) error {
		return validateChanges(&ProposeRequest{Title: "t", Changes: []FileChange{c}}, rules)
	}
	ok := withFirmware(t, demoDevicesYAML, "switch-rack", "7.2.123.16565")
	if err := propose(FileChange{Path: "unifi/050-devices.yaml", Content: ok}); err != nil {
		t.Errorf("firmware: %v", err)
	}
	if err := propose(FileChange{Path: "unifi/050-devices.yaml", Content: strings.Replace(ok, "mode: Manage", "mode: Observe", 1)}); err == nil {
		t.Error("a device file changed otherwise")
	}
	for _, c := range []FileChange{
		{Path: "unifi/portforward-new.yaml", Content: obj("PortForward", "new")},
		{Path: "unifi/portforward-game.yaml", Content: obj("PortForward", "game") + "# edited\n"},
		{Path: "unifi/portforward-game.yaml", Delete: true},
	} {
		if err := propose(c); err != nil {
			t.Errorf("%s: %v", c.Path, err)
		}
	}
	if err := propose(FileChange{Path: "unifi/030-port-forwards.yaml", Delete: true}); err == nil || !strings.Contains(err.Error(), "only writes portforward-<name>.yaml") {
		t.Errorf("a file that's neither: %v", err)
	}
	// A new file pretending to be a forward but holding a Device: the router
	// rules refuse its kind.
	if err := propose(FileChange{Path: "unifi/portforward-x.yaml", Content: obj("Device", "x")}); err == nil {
		t.Error("a Device written as a forward")
	}
}
