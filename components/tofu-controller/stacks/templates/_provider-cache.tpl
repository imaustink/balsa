{{/*
What a stack with cacheProviders adds to its runner pod (values.yaml,
providerCache). Called with (dict "pc" .Values.providerCache "name" <stack>). Lists, appended to whatever the stack's spec already sets.
*/}}
{{- define "tofu-stacks.providerCache" -}}
{{- $pc := .pc -}}
env:
  {{- /* The stack's name, rendered in: tofu-controller hands the runner
         this env as written, so a $(VAR) reference is never expanded. */}}
  - name: TF_PLUGIN_CACHE_DIR
    value: {{ printf "%s/%s-tf-runner" (trimSuffix "/" $pc.hostPath) .name | quote }}
  - name: TF_PLUGIN_CACHE_MAY_BREAK_DEPENDENCY_LOCK_FILE
    value: "true"
volumes:
  - name: tofu-provider-cache
    hostPath: { path: {{ $pc.hostPath | quote }}, type: DirectoryOrCreate }
volumeMounts:
  - { name: tofu-provider-cache, mountPath: {{ $pc.hostPath | quote }} }
initContainers:
  - name: provider-cache-owner
    image: {{ $pc.initImage | quote }}
    command: [chown, {{ printf "%d:%d" (int $pc.runnerUser) (int $pc.runnerUser) | quote }}, {{ $pc.hostPath | quote }}]
    securityContext:
      runAsUser: 0
      runAsNonRoot: false
      allowPrivilegeEscalation: false
      capabilities: { drop: [ALL], add: [CHOWN] }
    volumeMounts:
      - { name: tofu-provider-cache, mountPath: {{ $pc.hostPath | quote }} }
{{- end -}}
