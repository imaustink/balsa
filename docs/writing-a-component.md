# Writing a component

A component is one platform service (cert-manager, Longhorn, Vault, ...). It
can be switched on and off as a unit, and it deploys as one or more Argo CD
Applications, called apps here.

A component lives in two places:

```
charts/bootstrap/catalog/<component>.yaml   what to deploy: its apps, their sources and sync settings
components/<component>/                     what gets deployed
  README.md                                 what it is, its settings, how to operate it
  values/<app>.yaml                         balsa's defaults for an upstream chart
  <chart>/                                  a balsa chart, for anything that isn't an upstream chart
```

(The catalog sits inside the bootstrap chart because Helm can only read files
in the chart's own directory.)

## The catalog entry

```yaml
# charts/bootstrap/catalog/cert-manager.yaml
description: One line, shown in the docs.
enabled: true            # the default; users override with components.<name>.enabled
requires: [traefik]      # components that must be enabled too (optional)
apps:
  cert-manager:          # the Application name
    namespace: cert-manager
    # optional: a template rendering "true" or "false", for an app that only
    # some settings need. The user's apps.<app>.enabled wins over it.
    # enabled: '{{ dig "components" "cert-manager" "someSetting" false .Values.AsMap }}'
    # Either an upstream chart...
    chart:
      repoURL: https://charts.jetstack.io
      name: cert-manager
      version: v1.21.3
      oci:               # only for OCI registries: the Argo CD repository Secret to create
        secretName: repo-example-oci
        name: example
    releaseName: cert-manager                        # optional; defaults to the app name
    defaults: components/cert-manager/values/cert-manager.yaml
    values: |            # optional: values derived from the cluster config, a template
      global:
        domain: argocd.{{ .Values.domain }}
    # ...or a path in another git repo, for a project that ships its chart
    # (or manifests) in git rather than a Helm repository...
    source:
      repoURL: https://github.com/example/project.git
      path: charts/project
      targetRevision: main   # a branch, tag or commit; users override per app
    # ...or a path in this repo: a chart (gets values) or plain manifests.
    path: components/cert-manager/config
    helm: true           # path and source: false for plain manifests or a kustomization
    directory: { recurse: true }   # only with helm: false
    parameters:          # optional Helm parameters; Argo CD substitutes
      - { name: image.tag, value: $ARGOCD_APP_REVISION }   # its build env in them
    application:         # merged into the Application as is
      metadata:
        annotations: {}
      spec:
        syncPolicy: {...}
        ignoreDifferences: [...]
```

Write `application.spec.syncPolicy` in full for every app. Choose `prune`
deliberately: `false` for anything that owns CRDs or data.

## Values

Each app's Helm values come from, lowest precedence first:

1. the chart's own defaults (for a balsa chart, its `values.yaml`)
2. `defaults`: balsa's defaults for an upstream chart
3. the user's config repo: the files in `components.<c>.apps.<app>.valueFiles`,
   or `<config.path>/<app>/values.yaml` if it exists
4. `valuesObject`, built from:
   - for balsa charts, `balsa`: the cluster config (minus `components`, `root`
     and `renderRoot`, which are the bootstrap chart's own), so templates read
     `.Values.balsa.domain`, `.Values.balsa.ingress.className`, ...
   - the catalog entry's `values` template
   - the user's `components.<c>.apps.<app>.values`, from `cluster.yaml` or
     any file in `config.files`: always last

Upstream charts (`chart` or `source`) don't get `balsa`: their values are
passed straight to the chart, and many charts use the `global` key themselves.

5. Helm `parameters`: the catalog entry's, then the user's
   `components.<c>.apps.<app>.parameters`. Use them for what needs Argo CD's
   build environment, such as `$ARGOCD_APP_REVISION` (the commit of the app's
   own source, even with the `ref` sources beside it).

Argo CD always ranks `valuesObject` above value files, so a value the
catalog derives (step 4) beats the per-app value files of step 3. The user's
`values` in the cluster config always win, and the cluster config can be
split across files (`config.files`, e.g. `cluster.d/<component>.yaml`), so
anything can still be overridden from a file in git. Derive only what really
follows from the cluster config (hostnames from `domain`, issuer URLs,
whether another component is enabled). Leave the rest to `defaults`, and say
in the component's README which keys are derived.

A catalog `values` template can check other components with the bootstrap
chart's helpers:

```
{{- $cat := include "balsa.catalog" . | fromYaml }}
{{- if include "balsa.enabled" (dict "root" $ "name" "oauth2-proxy" "entry" (index $cat "oauth2-proxy" | default dict)) }}
...
{{- end }}
```

## Rules for balsa charts

- **Every cluster-specific value is a setting.** Domains, hostnames, IPs,
  CIDRs, emails, buckets, endpoints, node names, ASNs, time zones, Vault paths:
  read them from `.Values.balsa.*` (the cluster config) or the chart's own
  values. Nothing in this repo names a real person, domain or network. In
  examples, use `example.com` and `192.0.2.0/24` (RFC 5737).
- **Defaults are generic and safe.** A setting with no sensible default fails
  with `required "... is required"` instead of guessing.
- **Optional parts are switched off by values**, for example `iam.create:
  false` for objects that need the ACK component.
- **`extraObjects: []`** is accepted by every balsa chart and rendered as is.
  It's how a cluster keeps its own objects in the same Application while it
  moves onto balsa.
- **Hostnames** default to `<name>.<balsa.domain>` and can be overridden.
- **Secrets** always come from the secret store
  (`.Values.balsa.secretStore`) through an ExternalSecret. Never put a value in
  values.
- Objects holding data carry
  `argocd.argoproj.io/sync-options: Prune=false,Delete=false`.

## Moving a running cluster onto a component without downtime

A cluster that already runs these services moves onto balsa one app at a time.
Each move only changes where an existing Application gets its manifests from,
so the sync must be a no-op:

- the same Application name, destination namespace and Helm `releaseName`;
- the same sync settings (`application`);
- the same rendered objects.

Prove it before switching:

```sh
pip install -r tools/requirements.txt
tools/render bootstrap -f cluster.yaml > new-apps.yaml
tools/render compare --old <dir of current Application manifests> --new new-apps.yaml \
  --repo https://github.com/you/homelab=../homelab \
  --repo https://github.com/imaustink/balsa=. \
  --app cert-manager
```

`compare` renders both sides the way Argo CD does (helm, kustomize, or plain
directories) and diffs them object by object, and diffs the Applications
excluding their sources. Every app must report `SAME`. If you deliberately
change a label or an annotation along the way, review that change and put it in
its own pull request.
