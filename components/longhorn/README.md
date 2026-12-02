# longhorn

[Longhorn](https://longhorn.io) provides the cluster's persistent volumes: the
default StorageClass `longhorn` (3 replicas), `longhorn-single` (1 replica,
local to the pod), a UI, and nightly backups to the cluster's S3 bucket.

| App | What | Settings |
| --- | --- | --- |
| `longhorn` | The Longhorn chart (CRDs, manager, CSI driver) | [`values/longhorn.yaml`](values/longhorn.yaml); yours in `<config.path>/longhorn/values.yaml` |
| `longhorn-config` | The UI Ingress, recurring jobs, Longhorn Settings, StorageClass `longhorn-single` | [`config/values.yaml`](config/values.yaml); yours in `<config.path>/longhorn-config/values.yaml` |

Requires the `traefik` and `cert-manager` components. With the default
middlewares, the UI also needs `oauth2-proxy`.

## Setup

- **Disk.** Longhorn stores replicas under `defaultSettings.defaultDataPath`
  (chart default `/var/lib/longhorn`). On nodes with one disk, every replica
  on a node shares it: two volumes with replicas on the same node aren't
  independent.
- **UI** at `https://longhorn.<domain>`: LAN-only (Traefik `lan-only`
  middleware) and behind a sign-in (oauth2-proxy), because Longhorn's UI has
  no login and can delete volumes. Inside the cluster, a NetworkPolicy
  (`ui.networkPolicy`, `longhorn-ui-ingress-only`) lets only the ingress
  controller reach the UI pods, so other pods can't call its API either.
  Its certificate comes from
  `letsencrypt-dns01`, because a LAN-only name can't pass HTTP-01. Without
  Traefik:
  `kubectl -n longhorn-system port-forward svc/longhorn-frontend 8080:80`.
- **Backups.** `backups.s3` in the cluster config sets the backup target
  (`s3://<bucket>@<region>/longhorn/`). The credentials are Secret
  `longhorn-backup-secret` (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
  `AWS_ENDPOINTS`), from the secret store. The recurring job `nightly-backups`
  backs up the volumes in group `backup`. Put a volume in it **through its
  PersistentVolumeClaim**, in git, so the choice survives the volume being
  recreated: an app's volume through the app interface takes `backup: true`
  (or a group's name); any other chart, set these two labels on the claim
  (balsa's ntfy and pocket-id take them as `persistence.labels`):

  ```yaml
  recurring-job.longhorn.io/source: enabled          # Longhorn copies the claim's job labels to its volume
  recurring-job-group.longhorn.io/backup: enabled    # the group
  ```

  Don't label the Longhorn Volume itself: that lives only in the cluster,
  and a restored or rebuilt volume silently drops out of backups. Never
  point a backup job at the `default` group: every volume is in it.
- **Postgres.** Databases that replicate themselves (CloudNativePG) don't need
  Longhorn's replicas as well: give them `storageClass: longhorn-single` (1
  replica, `dataLocality: best-effort`), so each instance keeps a local volume
  and every write isn't copied across the network to other disks. balsa's
  monitoring and vault use it too. `singleReplicaClass.enabled: false` in
  `longhorn-config` leaves it out; a StorageClass can't change in place, so to
  adopt one you already have, its spec must match
  [`config/templates/storageclass-single.yaml`](config/templates/storageclass-single.yaml).

## Slow or flaky disks (SD cards, USB sticks)

Consumer flash stalls for seconds while its controller collects garbage. With
Longhorn's defaults, a stall fails the replica, and the rebuild loads other
disks into more stalls, until a volume has no healthy replica left and returns
I/O errors. If your nodes run on flash, set in `longhorn-config`:

```yaml
diskProfile: flash
```

which applies these Longhorn settings (anything in `settings` overrides them):

| Setting | Value | Why |
|---|---|---|
| `engine-replica-timeout` | `{"v1":"30","v2":"30"}` | ride out a stall (default 8 s) |
| `concurrent-replica-rebuild-per-node-limit` | `1` | one rebuild at a time per node |
| `orphan-resource-auto-deletion` | `replica-data` | clean up after failed rebuilds |
| `concurrent-automatic-engine-upgrade-per-node-limit` | `1` | upgrade engines one volume at a time |

Keep write-heavy work off Longhorn, and back up only what you can't rebuild.

**A volume can report healthy while its filesystem has I/O errors.** Longhorn's
health is about replicas, not the filesystem on top. When an app logs `EIO`
or a read-only remount, check the node's kernel log (`dmesg`) and the pod's
mount, even if the UI is green.

## Replica counts from git

Longhorn copies a StorageClass's `numberOfReplicas` into a volume only when it
creates it, so changing the class (say, `longhorn` from 3 to 2 once every
volume is backed up off-site) never reaches existing volumes, and a count
edited in the UI stays edited. `replicaCount.followStorageClass: true` in
`longhorn-config` adds an hourly CronJob that sets each volume's count to its
class's. For a lowered count Longhorn deletes the extra replica itself, but
only while `replica-auto-balance` isn't `disabled` (set it to `least-effort`
in `settings`). A PVC annotated `longhorn-config.balsa/replicas: manual` is
left alone. Change the class (the Longhorn chart's
`persistence.defaultClassReplicaCount`, and the `default-replica-count`
setting) in the same change that turns this on, or it raises volumes back to
the old count.

## Operating it

- Upgrade one minor version at a time. The `longhorn` app has `prune: false`
  because the chart owns the CRDs: a chart version that dropped one must never
  make Argo CD delete it, and every volume with it.
- Longhorn Settings in `settings` are partial objects: only `value` is set.
  Yours merge with balsa's two defaults; `null` leaves one at Longhorn's own
  default:
  - `node-down-pod-deletion-policy: delete-both-statefulset-and-deployment-pod`.
    When a node dies, Longhorn deletes the pods on it that use its volumes,
    so they start elsewhere. Without this, StatefulSet pods stay Terminating
    until someone force-deletes them.
  - `node-drain-policy: block-for-eviction-if-contains-last-replica`. A drain
    copies a volume's only healthy replica (every `longhorn-single` volume)
    to another node before it finishes, instead of blocking. That costs a
    copy of the data across disks on each drain; kured's drains wait for it
    (kured component).
- Don't manage individual Volume or Node objects with Argo CD. They're named
  after PVs and change when a volume is recreated, and pruning one deletes the
  volume. Apply those by hand, server-side.
