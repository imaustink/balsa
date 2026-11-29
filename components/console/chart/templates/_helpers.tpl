{{- define "console.host" -}}
{{- .Values.host | default (printf "console.%s" (required "balsa.domain is required" .Values.balsa.domain)) -}}
{{- end -}}

{{- define "console.labels" -}}
app.kubernetes.io/name: balsa-console
app.kubernetes.io/managed-by: balsa
{{- end -}}
