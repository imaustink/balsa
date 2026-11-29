// Renders an ApplicationSet go template the way Argo CD's ApplicationSet
// controller does for a git files generator: text/template with Sprig's
// generic functions (minus env/expandenv/getHostByName) plus toYaml/fromYaml,
// missingkey=error, and `.` = the file's content plus `.path`.
//
//	go run . <template file> <app file> <app file path in repo>
package main

import (
	"bytes"
	"fmt"
	"os"
	"path"
	"strings"
	"text/template"

	"github.com/Masterminds/sprig/v3"
	"gopkg.in/yaml.v3"
)

func main() {
	tpl, err := os.ReadFile(os.Args[1])
	check(err)
	raw, err := os.ReadFile(os.Args[2])
	check(err)
	params := map[string]interface{}{}
	check(yaml.Unmarshal(raw, &params))
	p := os.Args[3]
	base := path.Base(p)
	params["path"] = map[string]interface{}{
		"path":               path.Dir(p),
		"basename":           path.Base(path.Dir(p)),
		"filename":           base,
		"basenameNormalized": path.Base(path.Dir(p)),
		"filenameNormalized": strings.ReplaceAll(base, ".", "-"),
		"segments":           strings.Split(path.Dir(p), "/"),
	}
	funcs := sprig.GenericFuncMap()
	delete(funcs, "env")
	delete(funcs, "expandenv")
	delete(funcs, "getHostByName")
	funcs["toYaml"] = func(v interface{}) string { b, _ := yaml.Marshal(v); return strings.TrimSuffix(string(b), "\n") }
	t, err := template.New("t").Option("missingkey=error").Funcs(funcs).Parse(string(tpl))
	check(err)
	var out bytes.Buffer
	check(t.Execute(&out, params))
	fmt.Print(out.String())
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}
