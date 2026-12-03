# gitops-drift

A daily scan for live objects that **nothing in git accounts for**: things
made by hand (`kubectl apply`, a console, a forgotten script) that a
rebuild from git would lose. Off by default.

An object is reported when all of these hold:

- Argo CD doesn't track it (no `argocd.argoproj.io/tracking-id` annotation);
- no controller owns it (no `ownerReferences`);
- no allowlist rule matches it.

It reads **metadata only** (`PartialObjectMetadataList`), never a Secret's
data. With the `monitoring` component, `GitOpsDrift` fires when the scan
hasn't succeeded for over a day, because it found something or failed.

| App | Namespace | What |
|---|---|---|
| `gitops-drift` | `gitops-drift` | A CronJob (daily, 07:30 node time), its ServiceAccount with `list` on every resource type, the scanner and allowlist in a ConfigMap, and the alert |

## Reading a finding

The list is the failed Job's log, one object per line (resource, namespace,
name, created):

```sh
kubectl -n gitops-drift get jobs
kubectl -n gitops-drift logs job/<the failed job>
```

For each object, one of:

1. **Put it in git** (an app's manifests or chart, a balsa setting), and let
   Argo CD adopt it.
2. **Delete it** if nothing needs it.
3. **Allowlist it**, only if it's runtime state a controller makes without
   an owner reference (a generated certificate, a per-user Secret an app
   creates). Never to hide something made by hand.

## Allowlist

balsa's defaults ([`chart/files/default-allowlist.json`](chart/files/default-allowlist.json))
cover Kubernetes and k3s, and the runtime state of balsa's components:
Longhorn's volumes and CSI parts, cert-manager's certificates and account
keys, Bank-Vaults' unseal keys, StatefulSet claims, tofu-controller's runner
TLS, CloudNativePG's monitoring ConfigMaps. Your own rules go in
`allowlist.extra` in the app's values; they're added to the defaults:

```yaml
components:
  gitops-drift:
    enabled: true
    apps:
      gitops-drift:
        values:
          allowlist:
            extra:
              - namespace: myapp
                resource: secrets
                name: session-.*
                reason: myapp's per-user session Secrets, made by the app
          skipResources:
            extra: ['widgets\.example\.com']   # never list this type
```

A rule matches when every key it has matches, as full-match regular
expressions:

| Key | Matches |
|---|---|
| `resource` | `plural.group`, or `plural` for the core group (`secrets`, `deployments.apps`) |
| `namespace` | the namespace, `-` when cluster-scoped |
| `name` | the name |
| `annotation`, `label` | some annotation / label key on the object |

Every rule needs a `reason`. Rendering fails without one, and so does the
scan. `allowlist.defaults: false` starts from nothing.

`skipResources` lists types never listed at all: high-churn or purely
runtime types (events, pods, Jobs, Longhorn's volumes, ...).

## Settings

| Value | Default | |
|---|---|---|
| `schedule` | `30 7 * * *` | in the nodes' local time |
| `image` | `python:3.13-slim` | any image with Python 3; the scanner uses only the standard library |
| `allowlist.defaults` | `true` | balsa's rules |
| `allowlist.extra` | `[]` | your rules |
| `skipResources.extra` | `[]` | your skipped types |

## Notes

- `list` on Secrets could read their data; the scan asks for metadata only,
  and nothing else runs in the namespace or gets the ServiceAccount's token.
- Run it now: `kubectl -n gitops-drift create job --from=cronjob/gitops-drift now`.
- Exit status: 0 nothing found, 1 something found, 2 the scan failed. A
  failed scan is retried up to 3 times (10 s, 20 s, 40 s later), so one API
  blip doesn't cost a day; a scan that found something isn't.
