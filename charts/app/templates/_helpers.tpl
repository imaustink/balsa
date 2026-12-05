{{- define "app.name" -}}
{{- required "name is required" .Values.name -}}
{{- end -}}

{{- define "app.labels" -}}
app.kubernetes.io/name: {{ include "app.name" . }}
app.kubernetes.io/managed-by: balsa
{{- end -}}

{{- define "app.selector" -}}
app.kubernetes.io/name: {{ include "app.name" . }}
{{- end -}}

{{/* The app's hostname, or "" for no Ingress. */}}
{{- define "app.hostname" -}}
{{- if .Values.hostname -}}
{{- .Values.hostname -}}
{{- else if .Values.host -}}
{{- printf "%s.%s" .Values.host (required "balsa.domain is required" .Values.balsa.domain) -}}
{{- end -}}
{{- end -}}

{{- define "app.issuer" -}}
{{- .Values.balsa.sso.issuer | default (printf "https://pocket-id.%s" .Values.balsa.domain) -}}
{{- end -}}

{{- define "app.validate" -}}
{{- if not (kindIs "bool" .Values.reload) -}}
{{- fail (printf "reload must be true or false, not %v" .Values.reload) -}}
{{- end -}}
{{- if not (has .Values.exposure (list "public" "lan")) -}}
{{- fail (printf "exposure must be public or lan, not %q" .Values.exposure) -}}
{{- end -}}
{{- if not (has .Values.sso (list "none" "proxy" "oidc")) -}}
{{- fail (printf "sso must be none, proxy or oidc, not %q" .Values.sso) -}}
{{- end -}}
{{- if and (ne .Values.sso "none") (not (include "app.hostname" .)) -}}
{{- fail "sso needs a host (or hostname)" -}}
{{- end -}}
{{- if eq .Values.sso "proxy" -}}
{{- $host := include "app.hostname" . -}}
{{- $suffix := printf ".%s" .Values.balsa.domain -}}
{{- if or (not (hasSuffix $suffix $host)) (contains "." (trimSuffix $suffix $host)) -}}
{{- fail (printf "sso: proxy needs a host directly under %s (oauth2-proxy's wildcard callback covers one level), not %s" .Values.balsa.domain $host) -}}
{{- end -}}
{{- end -}}
{{- $names := list "http" -}}
{{- range .Values.ports -}}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9]*[a-z0-9])?$" (toString .name)) -}}
{{- fail (printf "ports: name %q must be a lowercase DNS label (at most 15 characters)" (toString .name)) -}}
{{- end -}}
{{- if gt (len (toString .name)) 15 -}}
{{- fail (printf "ports: name %q is longer than 15 characters" .name) -}}
{{- end -}}
{{- if has .name $names -}}
{{- fail (printf "ports: name %q is used twice (\"http\" is `port`)" .name) -}}
{{- end -}}
{{- $names = append $names .name -}}
{{- if not (has (.protocol | default "TCP") (list "TCP" "UDP")) -}}
{{- fail (printf "ports: %s: protocol must be TCP or UDP" .name) -}}
{{- end -}}
{{- end -}}
{{- if .Values.loadBalancer.enabled -}}
{{- range .Values.loadBalancer.ports -}}
{{- if not (has . $names) -}}
{{- fail (printf "loadBalancer.ports: %q isn't \"http\" or a name in ports" .) -}}
{{- end -}}
{{- end -}}
{{- if and (empty .Values.ports) (empty .Values.loadBalancer.ports) -}}
{{- fail "loadBalancer needs ports, or loadBalancer.ports: [http]" -}}
{{- end -}}
{{- end -}}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9]*[a-z0-9])?$" (include "app.name" .)) -}}
{{- fail "name must be a DNS label: lowercase letters, digits and -" -}}
{{- end -}}
{{- end -}}
