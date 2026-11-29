{{/* secretStoreRef for every ExternalSecret here: the cluster's secret store. */}}
{{- define "esc.storeRef" -}}
secretStoreRef:
  kind: {{ .Values.balsa.secretStore.kind }}
  name: {{ .Values.balsa.secretStore.name }}
{{- end -}}

{{/*
An ExternalSecret copying properties of one secret-store key into a Secret.
  .root  chart context
  .name, .namespace, .remoteKey
  .data  list of { secretKey, property }, in order
*/}}
{{- define "esc.mapped" -}}
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: {{ .name }}
  namespace: {{ .namespace }}
spec:
  refreshInterval: {{ .refreshInterval | default .root.Values.refreshInterval }}
  {{- include "esc.storeRef" .root | nindent 2 }}
  target:
    name: {{ .name }}
    creationPolicy: Owner
  data:
    {{- range .data }}
    - secretKey: {{ .secretKey }}
      remoteRef: { key: {{ $.remoteKey }}, property: {{ .property }} }
    {{- end }}
{{- end -}}
