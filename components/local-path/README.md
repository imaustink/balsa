# local-path

[local-path-provisioner](https://github.com/rancher/local-path-provisioner)
gives a PVC a directory on the disk of the node its pod runs on. Optional
(`enabled: false` by default). It adds StorageClass `local-path`, which is
never the default class: a workload asks for it by name.

## What it's for

Workloads that keep their own copies on other nodes: CloudNativePG clusters
(streaming replication), Raft stores, anything with a replica set of its own.
On replicated block storage such as [longhorn](../longhorn/), every write
from such a workload goes through a storage engine, over iSCSI, and to as
many disks as the volume has replicas, on top of the copies the workload
already makes. A local volume writes once, to the disk the pod runs on, at
the disk's own latency, with no storage daemon per volume.

Two Postgres instances on `local-path` keep the same two copies of the data
as two instances on one-replica Longhorn volumes, without the engine and
replica processes in between. They don't make the disk itself any faster:
an `fsync` still waits for the disk, and no storage layer can shorten that
without weakening durability.

Don't use it for a workload with only one copy of its data: a volume here
is lost with its node's disk. Use replicated storage for those, or have the
workload replicate (for SQLite, [Litestream](https://litestream.io)).

## Enable it

```yaml
# cluster config
components:
  local-path:
    enabled: true
```

Then give a workload `storageClass: local-path`. For a CloudNativePG
`Cluster`:

```yaml
spec:
  instances: 2
  storage:
    storageClass: local-path
    size: 10Gi
```

One app, `local-path`, in namespace `local-path-storage`, from the
provisioner's chart in its git repo (it isn't published to a Helm
repository), with balsa's defaults in
[`values/local-path-provisioner.yaml`](values/local-path-provisioner.yaml).

## How volumes behave

- **Where**: `/var/lib/local-path-provisioner/<pv>_<namespace>_<pvc>` on the
  node. The provisioner's helper pod makes the directory when the PVC is
  bound and deletes it when the PVC is deleted (`reclaimPolicy: Delete`).
- **Bound when the pod is scheduled** (`WaitForFirstConsumer`), so the
  scheduler picks the node with the pod's own affinity rules, then the PV is
  pinned to that node for good.
- **A pod with a volume here only runs on that node.** Drained for a reboot,
  it waits, `Pending`, until the node is back. If the node is gone for good,
  delete the PVC and the pod so the workload rebuilds the copy elsewhere
  (CloudNativePG: `kubectl cnpg destroy <cluster> <instance>`).
- **The size is not enforced.** Every volume on a node shares that node's
  filesystem. `kubelet_volume_stats_*` report the node filesystem's size
  and free space (the volumes are `local` PVs, not `hostPath`), so a
  "volume filling" alert becomes a "node disk filling" alert. Keep
  the kubelet's `nodefs` eviction threshold in mind: a database that fills
  the node's disk gets pods evicted from it.
- **No snapshots, no backups.** Back up through the workload
  (CloudNativePG's Barman Cloud plugin, for example).

## Moving a CloudNativePG cluster onto it

Changing `storage.storageClass` on an existing `Cluster` changes nothing
for the instances it already has: CloudNativePG uses the class only for new
PVCs. To move the data, replace the instances one at a time, while the
primary is healthy:

1. Set `storage.storageClass: local-path` and sync.
2. For each replica: `kubectl cnpg destroy <cluster> <n>`. CloudNativePG
   clones a new instance from the primary onto `local-path`. Wait until it
   streams (`kubectl cnpg status <cluster>`).
3. `kubectl cnpg promote <cluster> <new instance>` to make a moved instance
   the primary, then destroy the old primary the same way.

Raising `instances` by one for the move keeps the usual number of copies
throughout; lower it again at the end.

## Settings

Everything in the chart's
[`values.yaml`](https://github.com/rancher/local-path-provisioner/blob/v0.0.38/deploy/chart/local-path-provisioner/values.yaml)
can be overridden in `<config.path>/local-path/values.yaml`. The common
ones:

| Value | balsa's default | Change it to |
| --- | --- | --- |
| `nodePathMap` | every node: `/var/lib/local-path-provisioner` | put volumes on a data disk (`node: <name>` entries per node), or `paths: []` for a node that must take none |
| `storageClass.name` | `local-path` | anything else, for example when k3s's bundled class of the same name is still on |
| `storageClass.reclaimPolicy` | `Delete` | `Retain`, to keep directories after their PVC goes (clean them up by hand) |
| `configmap.helperPod.tolerations` | none | tolerations for nodes with taints that should still take volumes |

k3s ships the same provisioner (its `local-storage` addon), with a default
StorageClass `local-path`. balsa's [k3s role](../../modules/k3s-patroni/)
turns it off (`--disable local-storage`); with this component on, keep it
off.
