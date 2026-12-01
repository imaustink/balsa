{{/* The container's ports. Unprivileged, so the pod needs no capabilities;
the Services map 53 onto dnsPort. */}}
{{- define "blocky.dnsPort" -}}8053{{- end -}}
{{- define "blocky.httpPort" -}}4000{{- end -}}

{{- define "blocky.host" -}}
{{- .Values.ingress.host | default (printf "blocky.%s" .Values.balsa.domain) -}}
{{- end -}}

{{- define "blocky.labels" -}}
app.kubernetes.io/name: blocky
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: balsa
{{- end -}}

{{- define "blocky.selector" -}}
app.kubernetes.io/name: blocky
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/* config.yml: the user's config with the chart's ports. */}}
{{- define "blocky.config" -}}
{{- $cfg := deepCopy .Values.config -}}
{{- $_ := set $cfg "ports" (dict "dns" (printf ":%s" (include "blocky.dnsPort" .)) "http" (printf ":%s" (include "blocky.httpPort" .))) -}}
{{- toYaml $cfg -}}
{{- end -}}
