{{/*
The catalog: one file per component in catalog/, read with .Files. Returns
a dict of component name -> catalog entry, as YAML (include returns strings).
*/}}
{{- define "balsa.catalog" -}}
{{- $out := dict -}}
{{- range $path, $_ := .Files.Glob "catalog/*.yaml" -}}
{{- $entry := $.Files.Get $path | fromYaml -}}
{{- if hasKey $entry "Error" -}}
{{- fail (printf "%s: %s" $path $entry.Error) -}}
{{- end -}}
{{- $_ := set $out (base $path | trimSuffix ".yaml") $entry -}}
{{- end -}}
{{- toYaml $out -}}
{{- end -}}

{{/*
"true" if component .name is enabled: the user's components.<name>.enabled if
set, else the catalog default.
*/}}
{{- define "balsa.enabled" -}}
{{- $user := index (.root.Values.components | default dict) .name | default dict -}}
{{- if hasKey $user "enabled" -}}
{{- if $user.enabled }}true{{ end -}}
{{- else if .entry.enabled -}}
true
{{- end -}}
{{- end -}}

{{/*
The platform PriorityClass's name, or "" when `priorityClass.enabled` is
false. For catalog `values:` of platform components.
*/}}
{{- define "balsa.priorityClassName" -}}
{{- with .Values.priorityClass -}}
{{- if .enabled }}{{ .name }}{{ end -}}
{{- end -}}
{{- end -}}

{{/*
Checks the cluster config: required keys, and that every component and app
named under `components` exists (a typo would otherwise be silently ignored).
*/}}
{{- define "balsa.validate" -}}
{{- $catalog := include "balsa.catalog" .root | fromYaml -}}
{{- if not .root.Values.config.repoURL -}}
{{- fail "config.repoURL is required: the git repo that holds your cluster config" -}}
{{- end -}}
{{- if not .root.Values.domain -}}
{{- fail "domain is required, e.g. example.com" -}}
{{- end -}}
{{- range $name, $user := .root.Values.components | default dict -}}
{{- if not (hasKey $catalog $name) -}}
{{- fail (printf "components.%s: no such component (see charts/bootstrap/catalog/)" $name) -}}
{{- end -}}
{{- range $app, $_ := ($user | default dict).apps | default dict -}}
{{- if not (hasKey (index $catalog $name).apps $app) -}}
{{- fail (printf "components.%s.apps.%s: no such app in component %s" $name $app $name) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
One Argo CD Application.

  .root       the chart context
  .component  component name
  .name       app name (the Application name)
  .entry      the app's catalog entry
  .user       components.<component>.apps.<name> from the cluster config

Sources: the app's chart (upstream: a Helm repository), its `source` (upstream:
a path in another git repo, a Helm chart unless `helm: false`) or a path in
balsa, plus `ref` sources for the value files: $balsa (balsa's defaults for an
upstream chart) and $config (the user's overrides).

Helm value precedence, lowest first:
  1. the chart's own defaults
  2. balsa's defaults (upstream charts and sources: entry.defaults, a file in
     balsa)
  3. the config repo: user.valueFiles, or <config.path>/<name>/values.yaml
     if it exists
  4. valuesObject: `balsa` (the cluster config, balsa charts only), then the
     entry's `values` template, then user.values
  5. helm parameters: entry.parameters, then user.parameters. Argo CD
     substitutes its build environment ($ARGOCD_APP_REVISION, ...) in these.
*/}}
{{- define "balsa.application" -}}
{{- $V := .root.Values -}}
{{- $e := .entry -}}
{{- $u := .user | default dict -}}
{{- $isChart := hasKey $e "chart" -}}
{{- $isSource := hasKey $e "source" -}}
{{- $upstream := or $isChart $isSource -}}
{{- $useHelm := or $isChart (ternary $e.helm true (hasKey $e "helm")) -}}
{{- $valueFiles := list -}}
{{- $needBalsaRef := false -}}
{{- if and $upstream $e.defaults -}}
{{- $valueFiles = append $valueFiles (printf "$balsa/%s" $e.defaults) -}}
{{- $needBalsaRef = true -}}
{{- end -}}
{{- if hasKey $u "valueFiles" -}}
{{- range $u.valueFiles -}}
{{- $valueFiles = append $valueFiles (printf "$config/%s" .) -}}
{{- end -}}
{{- else -}}
{{- $valueFiles = append $valueFiles (printf "$config/%s/%s/values.yaml" (trimSuffix "/" $V.config.path) .name) -}}
{{- end -}}
{{- $vo := dict -}}
{{- if not $upstream -}}
{{- $_ := set $vo "balsa" (omit $V "components" "root" "renderRoot") -}}
{{- end -}}
{{- if $e.values -}}
{{- $derived := tpl $e.values .root | fromYaml -}}
{{- if hasKey $derived "Error" -}}
{{- fail (printf "catalog %s, app %s: values: %s" .component .name $derived.Error) -}}
{{- end -}}
{{- $vo = mustMergeOverwrite $vo $derived -}}
{{- end -}}
{{- if $u.values -}}
{{- $vo = mustMergeOverwrite $vo (deepCopy $u.values) -}}
{{- end -}}
{{- $main := dict -}}
{{- if $isChart -}}
{{- $main = dict "repoURL" $e.chart.repoURL "chart" $e.chart.name "targetRevision" ($u.targetRevision | default $e.chart.version | toString) -}}
{{- else if $isSource -}}
{{- $main = dict "repoURL" $e.source.repoURL "path" $e.source.path "targetRevision" ($u.targetRevision | default $e.source.targetRevision | toString) -}}
{{- else -}}
{{- $main = dict "repoURL" $V.balsa.repoURL "path" $e.path "targetRevision" ($u.targetRevision | default $V.balsa.targetRevision | toString) -}}
{{- end -}}
{{- if $useHelm -}}
{{- $helm := dict "ignoreMissingValueFiles" true "valueFiles" $valueFiles -}}
{{- if $e.releaseName -}}
{{- $_ := set $helm "releaseName" $e.releaseName -}}
{{- end -}}
{{- if $vo -}}
{{- $_ := set $helm "valuesObject" $vo -}}
{{- end -}}
{{- $params := concat ($e.parameters | default list) ($u.parameters | default list) -}}
{{- if $params -}}
{{- $_ := set $helm "parameters" $params -}}
{{- end -}}
{{- $_ := set $main "helm" $helm -}}
{{- end -}}
{{- if $e.directory -}}
{{- $_ := set $main "directory" $e.directory -}}
{{- end -}}
{{- $sources := list $main -}}
{{- if $needBalsaRef -}}
{{- $sources = append $sources (dict "repoURL" $V.balsa.repoURL "targetRevision" ($V.balsa.targetRevision | toString) "ref" "balsa") -}}
{{- end -}}
{{- if $useHelm -}}
{{- $sources = append $sources (dict "repoURL" $V.config.repoURL "targetRevision" ($V.config.targetRevision | toString) "ref" "config") -}}
{{- end -}}
{{- $app := dict
  "apiVersion" "argoproj.io/v1alpha1"
  "kind" "Application"
  "metadata" (dict "name" .name "namespace" $V.argocd.namespace "labels" (dict "balsa/component" .component))
  "spec" (dict
    "project" $V.argocd.project
    "destination" (dict "server" $V.argocd.server "namespace" $e.namespace)
    "sources" $sources) -}}
{{- $app = mustMergeOverwrite $app (deepCopy ($e.application | default dict)) (deepCopy ($u.application | default dict)) -}}
{{- toYaml $app -}}
{{- end -}}
