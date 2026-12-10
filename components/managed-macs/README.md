# managed-macs

Manage Macs from the cluster with [skiff](https://github.com/imaustink/skiff).
Homebrew packages, `defaults`, files, launchd services, scripts, SSH (server,
keys, client config, known hosts) and system settings (hostname, time zone,
firewall, power, software update) are custom resources in `mac-system`. A
root daemon on each Mac applies the ones that select it and writes back, per
Mac, how it went. A Mac that's asleep or away catches up when it's back.
Optional (`enabled: false` by default).

Each Mac joins as a Node (`mac-<hostname>`) so `kubectl get nodes` shows it
and its labels (`skiff.kurpuis.com/macos`, `…/model`, `…/laptop`) can select
resources. It carries a NoSchedule taint. The one pod a Mac runs is skiff's
own, from the `skiff` DaemonSet: the Mac reconciles while that pod is on it,
so `kubectl -n mac-system get pods`, `describe` and `logs` show each Mac's
skiff. Any other pod sent to a Mac is refused, never run.

| App | What | Source | Sync |
|---|---|---|---|
| `skiff-crds` (wave -1) | the CRDs | skiff repo, `deploy/crds` | never pruned |
| `skiff-access` | namespace `mac-system`; Macs' read access and the `skiff-mac-content` Role; the policy that lets a Mac write only its own status | skiff repo, `deploy/access` | prune |
| `skiff-workload` | the `skiff` DaemonSet: which Macs are managed | skiff repo, `deploy/workload` | prune |
| `managed-macs` (wave 1) | who may join, which Macs read Secrets, alerts | this chart | prune |

The skiff apps follow skiff's `main`, so the CRDs always match what a
current skiff binary knows. The chart is the part that differs between
clusters.

## Enable it

```yaml
# cluster config
components:
  managed-macs:
    enabled: true
```

Then join each Mac (on the Mac, with a token from `k3s token create --ttl 1h`):

```sh
sudo skiff join --server https://<api-server>:6443 --token K10…
```

The Mac gets a node client certificate, approved automatically (below), and
starts the daemon. Put the Mac resources in git (a tenant app in
`mac-system`, say). skiff's
[examples](https://github.com/imaustink/skiff/tree/main/examples) have one of
each kind. Who can write `mac-system` has root on every Mac: keep it to
Argo CD.

## Settings

`components.managed-macs.apps.managed-macs.values`, or
`<config.path>/managed-macs/values.yaml`:

| Key | Default | What |
|---|---|---|
| `bootstrap.groups` | `[system:bootstrappers:k3s:default-node-token]` | bootstrap token groups that may ask for a node client certificate. k3s's join tokens are in this group already, so it lets in nobody who couldn't join a node. `[]` stops new Macs joining |
| `bootstrap.autoApprove` | `true` | approve those requests. `false`: `kubectl certificate approve` each Mac |
| `bootstrap.autoRenew` | `true` | Macs renew their own certificate before it expires |
| `secretReaders` | `[]` | Macs (node names) that may read Secrets and ConfigMaps in `mac-system`, for `contentFrom`, `privateKeyFrom` and the other `*From` fields. One RoleBinding each |
| `nodeNamePattern` | `mac-.*` | which nodes are Macs, for the alerts |
| `monitoring.notSeenFor` | `7d` | `MacNotSeen` after a Mac hasn't been Ready once in this long; `""` turns it off |
| `extraObjects` | `[]` | your own objects, rendered as is |

## What it changes elsewhere

When this component is on:

- **monitoring**: kube-prometheus-stack's `KubeNodeNotReady` and
  `KubeNodeUnreachable` are disabled (`defaultRules.disabled`), and this
  chart ships them again with the Macs left out: a closed lid is normal.
  `MacNotSeen` (info) is a nudge for a Mac that's been gone a while.
- **argocd**: a health check for every skiff kind, one `argocd-cm` key each
  (`resource.customizations.health.skiff.kurpuis.com_<Kind>`). A new skiff
  kind needs adding to the list in `charts/bootstrap/catalog/argocd.yaml`.
  An app holding Mac
  resources is Degraded when any Mac failed one, Progressing until every Mac
  that reports has applied the latest version, and Healthy otherwise. Macs
  that are asleep haven't reported, so they don't hold it up.

## Bend it

- **Pin skiff.** Set the same commit on all three skiff apps:

  ```yaml
  components:
    managed-macs:
      enabled: true
      apps:
        skiff-crds:   { targetRevision: <sha> }
        skiff-access: { targetRevision: <sha> }
        skiff-workload: { targetRevision: <sha> }
  ```
- **Take a Mac out of management** without unjoining it: narrow the
  DaemonSet's `nodeSelector` (skiff's `deploy/workload`), or turn
  `skiff-workload` off (`apps: {skiff-workload: {enabled: false}}`) to stop
  managing every Mac.

- **Tokens in another group** (a dedicated one, so ordinary k3s join tokens
  can't make Macs): `bootstrap.groups: [system:bootstrappers:macs]`.
- **Approve Macs by hand:** `bootstrap.autoApprove: false`.
- **Nodes named differently** (`skiff join --name`): `nodeNamePattern`.
- Anything else in the Applications: `components.managed-macs.apps.<app>.application`.

## Notes

- `skiff-crds` never prunes: deleting a CRD deletes every resource of its
  kind, and Macs keep what was applied but stop being managed.
- Macs dial out to the API server and nothing dials in, so a Mac away from
  home needs a route to it (a VPN), not a port forward.
- The namespace is `mac-system`: skiff's Role and a Mac's config both name
  it.
