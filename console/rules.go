package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"path"
	"reflect"
	"regexp"
	"strings"

	utilyaml "k8s.io/apimachinery/pkg/util/yaml"
	"sigs.k8s.io/yaml"
)

// File name prefixes of the router objects the console writes, one per
// file: port forwards and firewall policies.
const (
	ForwardPrefix = "portforward-"
	PolicyPrefix  = "firewall-"
)

// RouterKind is a kind of router object the console may write:
// <folder>/<prefix><name>.yaml, holding one object of that kind.
type RouterKind struct {
	Prefix, APIVersion, Kind string
}

// Rules say which files a proposal may change.
type Rules struct {
	// One YAML file per tenant app.
	AppsPath string
	// Router objects, if the console knows the router's (their kind comes
	// from the cluster).
	RouterPath  string
	RouterKinds []RouterKind
	// Blocky's values file, if the console edits DNS.
	DNSFile string
	// k3s-config's values file, if the console rolls OS upgrades.
	UpgradesFile string
	// The network's device objects, if the console stages firmware
	// updates: in the files directly in DevicesPath, only spec.firmware of
	// Device documents may change. DeviceFiles is their content now, by
	// path (a file that isn't there can't be written).
	DevicesPath string
	DeviceFiles map[string]string
}

// firmwareVersion is what spec.firmware.version may be set to: a version
// (as the operator's CRD allows it), or latest.
var firmwareVersion = regexp.MustCompile(`^(latest|[0-9A-Za-z][0-9A-Za-z.+-]*)$`)

// yamlDocs decodes each document of a (possibly multi-document) YAML file.
// A document of only comments is nil.
func yamlDocs(content string) ([]map[string]any, error) {
	r := utilyaml.NewYAMLReader(bufio.NewReader(strings.NewReader(content)))
	var out []map[string]any
	for {
		b, err := r.Read()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		var doc map[string]any
		if err := yaml.Unmarshal(b, &doc); err != nil {
			return nil, err
		}
		out = append(out, doc)
	}
}

// checkDevices: a file of device objects may only have spec.firmware of its
// Device documents changed: the same documents, in the same order, equal
// once spec.firmware is left out, and each spec.firmware a {version}.
func checkDevices(c FileChange, old string, exists bool) error {
	switch {
	case c.Delete:
		return fmt.Errorf("%s: device files can be changed, not deleted", c.Path)
	case !exists:
		return fmt.Errorf("%s: the console only changes device files that are already there", c.Path)
	case len(c.Content) > 512<<10:
		return fmt.Errorf("%s: too big", c.Path)
	}
	before, err := yamlDocs(old)
	if err != nil {
		return fmt.Errorf("%s: the file as it is isn't YAML: %v", c.Path, err)
	}
	after, err := yamlDocs(c.Content)
	if err != nil {
		return fmt.Errorf("%s: not YAML: %v", c.Path, err)
	}
	// Comment-only documents don't count.
	drop := func(docs []map[string]any) []map[string]any {
		out := docs[:0:0]
		for _, d := range docs {
			if d != nil {
				out = append(out, d)
			}
		}
		return out
	}
	before, after = drop(before), drop(after)
	if len(before) != len(after) {
		return fmt.Errorf("%s: only spec.firmware of Device objects can change here; the file had %d objects, now %d", c.Path, len(before), len(after))
	}
	for i := range after {
		b, a := withoutFirmware(before[i]), withoutFirmware(after[i])
		if !reflect.DeepEqual(b, a) {
			return fmt.Errorf("%s: only spec.firmware of Device objects can change here; object %d (%s) changes otherwise", c.Path, i+1, docName(after[i]))
		}
		if after[i]["kind"] != "Device" {
			continue
		}
		spec, _ := after[i]["spec"].(map[string]any)
		fw, has := spec["firmware"]
		if !has || fw == nil {
			continue
		}
		m, ok := fw.(map[string]any)
		v, _ := m["version"].(string)
		if !ok || len(m) != 1 || !firmwareVersion.MatchString(v) {
			return fmt.Errorf("%s: spec.firmware of %s must be {version: <a version, or latest>}", c.Path, docName(after[i]))
		}
	}
	return nil
}

// holdsDevice: the file, as it is, has a Device object in it. Where the
// devices share their folder with the router objects the console writes,
// only such files are device files; the rest are the router rules'.
func holdsDevice(content string) bool {
	docs, err := yamlDocs(content)
	if err != nil {
		return true // can't tell: the stricter rule
	}
	for _, d := range docs {
		if d != nil && d["kind"] == "Device" {
			return true
		}
	}
	return false
}

// withoutFirmware: a copy of a Device document without spec.firmware
// (other documents as they are).
func withoutFirmware(doc map[string]any) map[string]any {
	if doc["kind"] != "Device" {
		return doc
	}
	spec, ok := doc["spec"].(map[string]any)
	if !ok {
		return doc
	}
	out := make(map[string]any, len(doc))
	for k, v := range doc {
		out[k] = v
	}
	s := make(map[string]any, len(spec))
	for k, v := range spec {
		if k != "firmware" {
			s[k] = v
		}
	}
	out["spec"] = s
	return out
}

// docName: a document's kind and metadata.name, for messages.
func docName(doc map[string]any) string {
	md, _ := doc["metadata"].(map[string]any)
	n, _ := md["name"].(string)
	k, _ := doc["kind"].(string)
	return firstNonEmpty(strings.TrimSpace(k+" "+n), "an object")
}

// checkUpgrades: k3s-config's values file stays a values file, and its
// nodesOs a map with a string run.
func checkUpgrades(c FileChange) error {
	if c.Delete {
		return fmt.Errorf("%s: k3s-config's values can be changed, not deleted", c.Path)
	}
	if len(c.Content) > 256<<10 {
		return fmt.Errorf("%s: too big", c.Path)
	}
	var doc map[string]any
	if err := yaml.Unmarshal([]byte(c.Content), &doc); err != nil {
		return fmt.Errorf("%s: not YAML: %v", c.Path, err)
	}
	nodesOs, ok := doc["nodesOs"].(map[string]any)
	if !ok {
		return fmt.Errorf("%s: nodesOs must be a map", c.Path)
	}
	if _, ok := nodesOs["run"].(string); !ok {
		return fmt.Errorf("%s: nodesOs.run must be a string", c.Path)
	}
	return nil
}

func (rk RouterKind) check(c FileChange, clean string) error {
	name := strings.TrimSuffix(strings.TrimPrefix(path.Base(clean), rk.Prefix), ".yaml")
	if !dnsLabel.MatchString(name) {
		return fmt.Errorf("%s: the file name must be %s<name>.yaml, a DNS label", c.Path, rk.Prefix)
	}
	if c.Delete {
		return nil
	}
	if len(c.Content) > 64<<10 {
		return fmt.Errorf("%s: too big", c.Path)
	}
	// One document: a "---" may only come before the object starts.
	started := false
	for _, line := range strings.Split(c.Content, "\n") {
		t := strings.TrimSpace(line)
		if t == "---" && started {
			return fmt.Errorf("%s: one object per file", c.Path)
		}
		started = started || t != "" && t != "---" && !strings.HasPrefix(t, "#")
	}
	var doc struct {
		APIVersion string `json:"apiVersion"`
		Kind       string `json:"kind"`
		Metadata   struct {
			Name string `json:"name"`
		} `json:"metadata"`
	}
	if err := yaml.Unmarshal([]byte(c.Content), &doc); err != nil {
		return fmt.Errorf("%s: not YAML: %v", c.Path, err)
	}
	if doc.APIVersion != rk.APIVersion || doc.Kind != rk.Kind {
		return fmt.Errorf("%s: only %s %s objects", c.Path, rk.APIVersion, rk.Kind)
	}
	if doc.Metadata.Name != name {
		return fmt.Errorf("%s: metadata.name must be %q, from the file's name", c.Path, name)
	}
	return nil
}

// checkDNS: Blocky's values file stays a values file: a YAML map, whose
// config (Blocky's own) is a map too. It's never deleted.
func checkDNS(c FileChange) error {
	if c.Delete {
		return fmt.Errorf("%s: Blocky's values can be changed, not deleted", c.Path)
	}
	if len(c.Content) > 256<<10 {
		return fmt.Errorf("%s: too big", c.Path)
	}
	var doc map[string]any
	if err := yaml.Unmarshal([]byte(c.Content), &doc); err != nil {
		return fmt.Errorf("%s: not YAML: %v", c.Path, err)
	}
	if cfg, ok := doc["config"]; ok && cfg != nil {
		if _, isMap := cfg.(map[string]any); !isMap {
			return fmt.Errorf("%s: config must be a map (Blocky's config)", c.Path)
		}
	}
	return nil
}

// validateChanges keeps proposals to the apps folder (one YAML file per app,
// named after the app), to router objects the console writes (one per file,
// in their folder), and to Blocky's values file.
func validateChanges(req *ProposeRequest, r Rules) error {
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" {
		return errors.New("a title is required")
	}
	if len(req.Changes) == 0 {
		return errors.New("nothing to change")
	}
	appsPath := strings.Trim(r.AppsPath, "/")
	seen := map[string]bool{}
	for _, c := range req.Changes {
		clean := path.Clean(c.Path)
		if seen[clean] {
			return fmt.Errorf("%s: changed twice", c.Path)
		}
		seen[clean] = true
		if r.DNSFile != "" && clean == c.Path && clean == r.DNSFile {
			if err := checkDNS(c); err != nil {
				return err
			}
			continue
		}
		if dp := strings.Trim(r.DevicesPath, "/"); dp != "" && clean == c.Path && path.Dir(clean) == dp && dp != appsPath &&
			(dp != r.RouterPath || holdsDevice(r.DeviceFiles[clean])) {
			if !strings.HasSuffix(clean, ".yaml") && !strings.HasSuffix(clean, ".yml") {
				return fmt.Errorf("%s: in %s the console only changes YAML files", c.Path, dp)
			}
			old, exists := r.DeviceFiles[clean]
			if err := checkDevices(c, old, exists); err != nil {
				return err
			}
			continue
		}
		if r.UpgradesFile != "" && clean == c.Path && clean == r.UpgradesFile {
			if err := checkUpgrades(c); err != nil {
				return err
			}
			continue
		}
		if r.RouterPath != "" && clean == c.Path && path.Dir(clean) == r.RouterPath && r.RouterPath != appsPath {
			var kind *RouterKind
			for i, k := range r.RouterKinds {
				if strings.HasPrefix(path.Base(clean), k.Prefix) && strings.HasSuffix(clean, ".yaml") {
					kind = &r.RouterKinds[i]
				}
			}
			if kind == nil {
				var names []string
				for _, k := range r.RouterKinds {
					names = append(names, k.Prefix+"<name>.yaml")
				}
				return fmt.Errorf("%s: in %s the console only writes %s", c.Path, r.RouterPath, strings.Join(names, ", "))
			}
			if err := kind.check(c, clean); err != nil {
				return err
			}
			continue
		}
		if err := checkApp(c, clean, appsPath); err != nil {
			return err
		}
	}
	return nil
}

func checkApp(c FileChange, clean, appsPath string) error {
	if clean != c.Path || path.Dir(clean) != appsPath || !strings.HasSuffix(clean, ".yaml") {
		return fmt.Errorf("%s: only %s/<name>.yaml files can be changed", c.Path, appsPath)
	}
	name := strings.TrimSuffix(path.Base(clean), ".yaml")
	if !dnsLabel.MatchString(name) {
		return fmt.Errorf("%s: the file name must be the app's name, a DNS label", c.Path)
	}
	if !c.Delete && strings.TrimSpace(c.Content) == "" {
		return fmt.Errorf("%s: empty file", c.Path)
	}
	if len(c.Content) > 256<<10 {
		return fmt.Errorf("%s: too big", c.Path)
	}
	if c.Delete {
		return nil
	}
	var doc map[string]any
	if err := yaml.Unmarshal([]byte(c.Content), &doc); err != nil {
		return fmt.Errorf("%s: not YAML: %v", c.Path, err)
	}
	if doc["name"] != name {
		return fmt.Errorf("%s: name must be %q, the file's name", c.Path, name)
	}
	// An app file either brings its own chart or manifests, or describes
	// a container through the app interface, which needs an image.
	byo := false
	for _, k := range []string{"chart", "manifests", "source", "sources"} {
		_, has := doc[k]
		byo = byo || has
	}
	if img, _ := doc["image"].(string); img == "" && !byo {
		return fmt.Errorf("%s: image is required", c.Path)
	}
	if _, ok := doc["path"]; ok {
		return fmt.Errorf("%s: a top-level path key clashes with Argo CD's file generator", c.Path)
	}
	return nil
}
