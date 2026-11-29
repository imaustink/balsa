{{- define "pocket-id.host" -}}
{{- .Values.host | default (printf "pocket-id.%s" (required "domain is required" .Values.balsa.domain)) -}}
{{- end -}}
