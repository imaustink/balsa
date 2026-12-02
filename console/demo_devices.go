package main

import (
	"crypto/sha1"
	"fmt"
	"time"
)

// The demo's device objects in git: one multi-document file, the way
// unifi-operator's unifi-export writes them. A merged pull request that sets
// spec.firmware.version makes the pretend operator upgrade the device.

const (
	demoDevicesPath = "network/devices"
	demoDevicesFile = demoDevicesPath + "/devices.yaml"
)

const demoDevicesYAML = `# Exported by unifi-export from https://192.0.2.1 (site default).
# The LAN's adopted devices. Firmware is managed where spec.firmware is set.
---
# UniFi id 6650a1e0c1d2e3f4a5b6c7d1: matches the spec
apiVersion: unifi.imaustink.github.io/v1alpha1
kind: Device
metadata:
  name: gateway
  namespace: unifi
spec:
  controllerRef:
    name: home
  mac: 00:00:5e:00:53:01
  name: Gateway
  mode: Manage
---
# UniFi id 6650a1e0c1d2e3f4a5b6c7d2: matches the spec
apiVersion: unifi.imaustink.github.io/v1alpha1
kind: Device
metadata:
  name: switch-rack
  namespace: unifi
spec:
  controllerRef:
    name: home
  mac: 00:00:5e:00:53:02
  name: Rack switch
  mode: Manage
  ledOverride: "on" # so it can be found in the rack
---
# UniFi id 6650a1e0c1d2e3f4a5b6c7d3: matches the spec
apiVersion: unifi.imaustink.github.io/v1alpha1
kind: Device
metadata:
  name: ap-hallway
  namespace: unifi
spec:
  controllerRef:
    name: home
  mac: 00:00:5e:00:53:03
  name: Hallway AP
  mode: Manage
  radios:
    - radio: na
      channel: "36"
      width: 80
`

func (d *Demo) setDevices(content string) {
	d.devices = AppFile{Name: "devices", Path: demoDevicesFile, SHA: fmt.Sprintf("%x", sha1.Sum([]byte(content))), Content: content}
}

// deviceFirmware: spec.firmware.version of each Device in these files, by
// namespace/name.
func deviceFirmware(files ...string) map[string]string {
	out := map[string]string{}
	for _, f := range files {
		docs, _ := yamlDocs(f)
		for _, doc := range docs {
			if doc == nil || doc["kind"] != "Device" {
				continue
			}
			md, _ := doc["metadata"].(map[string]any)
			spec, _ := doc["spec"].(map[string]any)
			fw, _ := spec["firmware"].(map[string]any)
			if v, _ := fw["version"].(string); v != "" {
				ns, _ := md["namespace"].(string)
				name, _ := md["name"].(string)
				out[ns+"/"+name] = v
			}
		}
	}
	return out
}

// applyFirmware does what unifi-operator does with spec.firmware, on a
// pretend LAN: each device gets the version it asks for; one that's offered
// is upgraded (once per version, by sim); the Firmware condition says how
// it goes. Call it with the LAN as observed, then sim.apply, then again
// with done set, for the condition.
func applyFirmware(lan *LAN, want map[string]string, sim *nodeSim, now time.Time, done bool) {
	if lan == nil {
		return
	}
	for i := range lan.Devices {
		d := &lan.Devices[i]
		v, ok := want[d.Namespace+"/"+d.ID]
		if !ok {
			continue
		}
		if !done {
			d.Firmware = &NetFirmware{Version: v}
			if d.Version != v && d.Upgradable && (d.UpgradeTo == v || v == "latest") {
				sim.firmware(d.Namespace+"/"+d.ID, d.UpgradeTo, now)
			}
			continue
		}
		f := d.Firmware
		switch {
		case f == nil:
		case d.Version == v || (v == "latest" && !d.Upgradable):
			f.Status, f.Reason, f.Message = "True", "UpToDate", "running "+d.Version
		case d.State == "Upgrading":
			f.Status, f.Reason, f.Message = "False", "Upgrading", "upgrading from "+d.Version
		case d.Upgradable && (d.UpgradeTo == v || v == "latest"):
			f.Status, f.Reason, f.Message = "False", "Upgrading", fmt.Sprintf("upgrade from %s to %s requested", d.Version, d.UpgradeTo)
		default:
			offers := "no upgrade"
			if d.Upgradable {
				offers = d.UpgradeTo
			}
			f.Status, f.Reason = "False", "NotOffered"
			f.Message = fmt.Sprintf("running %s; %s is not offered (the controller offers %s); the operator never downgrades", d.Version, v, offers)
		}
	}
}
