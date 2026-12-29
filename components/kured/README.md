# kured

[kured](https://kured.dev) (Kubernetes Reboot Daemon) reboots nodes that need
it after OS updates, safely. One app, `kured`: the upstream chart in
`kube-system`, with balsa's defaults in [`values/kured.yaml`](values/kured.yaml).

## How it decides

A node needs a reboot when `/var/run/reboot-required` exists (apt writes it
after a kernel or libc update). kured then:

1. waits for the window: 03:00-05:00 in the cluster config's `timezone`,
   checked every 10 minutes;
2. takes a cluster-wide lock, so only one node reboots at a time;
3. checks Prometheus (with the monitoring component) and holds off while any
   of these alerts is firing: `LonghornVolumeDegraded`,
   `LonghornVolumeFaulted`, `CNPGInstanceDown`, `CNPGReplicaNotStreaming`,
   `CNPGReplicationLag`, `KubeNodeNotReady`, `KubeNodeUnreachable`,
   `KubeNodeReadinessFlapping`, `KubeStatefulSetReplicasMismatch`, and with
   the k3s + Patroni datastore its `K3sDatastore...` alerts (`MemberDown`,
   `NoPrimary`, `PostgresDown`, `ReplicaNotStreaming`, `ReplicationLag`,
   `TooFewReplicas`, `FailsafeActive`, `Paused`), or with k3s's embedded etcd
   `K3sEtcdMemberDown` and `K3sEtcdNoLeader`. Only these: an unrelated alert
   shouldn't hold back patching;
4. cordons and drains the node, respecting PodDisruptionBudgets. The two
   that allow no disruptions clear up by themselves: CloudNativePG switches a
   primary over to a replica once its node is cordoned, and Longhorn (with
   the longhorn component's `node-drain-policy`,
   `block-for-eviction-if-contains-last-replica`) copies the last replica of
   a volume to another node before letting go of it. If the drain isn't done
   after `drainTimeout` (60 minutes), kured uncordons the node, releases the
   lock and tries again later; it never reboots a node it couldn't drain
   (`forceReboot: false`);
5. reboots, uncordons when the node is back, and keeps the lock 20 more
   minutes so replicas resync and alerts clear before the next node.

A lock left by a node that died mid-reboot is released after 2 hours.

kured only reboots; it doesn't install updates. Nodes get updates from
unattended-upgrades or the system-upgrade-controller component.

## Settings

Override in `<config.path>/kured/values.yaml`, under `configuration`:

| Key | Default |
|---|---|
| `startTime` / `endTime` | `3:00` / `5:00` |
| `timeZone` | the cluster config's `timezone` |
| `alertFilterRegexp` | the alerts above (alerts of components you don't run never fire) |
| `drainTimeout` | `60m` |
| `forceReboot` | `false`: `true` reboots after `drainTimeout` even if the drain didn't finish, overriding PDBs |
| `lockReleaseDelay` | `20m` |

## Operating it

- Which nodes are waiting: `kubectl get nodes -o custom-columns=NAME:.metadata.name,REBOOT:.metadata.annotations.weave\.works/kured-reboot-in-progress`,
  or the `kured_reboot_required` metric.
- Hold all reboots: `kubectl -n kube-system annotate ds kured weave.works/kured-node-lock='{"nodeID":"manual"}'`;
  remove the annotation to release.
