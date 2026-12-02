# Running on small nodes

balsa runs fine on Raspberry Pis and other small machines booting from SD
cards or USB flash, but that hardware fails in ways a datacenter doesn't. This
page collects what to turn on and what to watch; each point links to the
component that handles it.

## Storage: flash stalls, and "healthy" isn't proof

Consumer flash stalls for seconds while its controller collects garbage.
Everything that writes through it (Longhorn replicas, Postgres WAL, etcd,
Prometheus' TSDB) has to ride that out.

- **Longhorn:** set `diskProfile: flash` in `longhorn-config`. It gives
  replicas 30 s instead of 8 s before they're failed, and rebuilds and engine
  upgrades one at a time per node, so one stall doesn't cascade into rebuilds
  that stall the other disks ([longhorn](../components/longhorn/README.md#slow-or-flaky-disks-sd-cards-usb-sticks)).
- **Databases that replicate themselves** (CloudNativePG) don't need Longhorn
  to replicate too: give them the `longhorn-single` StorageClass (1 replica,
  local to the pod). Three Longhorn replicas of a Postgres volume means every
  write lands on three SD cards ([cloudnative-pg](../components/cloudnative-pg/README.md)).
- **Keep write-heavy work off Longhorn** where you can: Prometheus scrapes
  every 60 s instead of 30 s, keeps no series that k3s reports twice, has
  the API server's SLO rules off, and its metrics are on a single replica
  ([monitoring](../components/monitoring/README.md)).
- **A volume can report healthy while its filesystem has I/O errors.**
  Longhorn's health is about replicas, not the filesystem on top. When an app
  logs `EIO` or remounts read-only, check the node's `dmesg`.
- **A CloudNativePG standby can report healthy on an old timeline**, not
  replicating at all. The `CNPGReplicaNotStreaming` alert catches it
  ([cloudnative-pg](../components/cloudnative-pg/README.md)).

## The k3s datastore (optional k3s + Patroni)

If the cluster's state lives in PostgreSQL on dedicated hosts
([module](../modules/k3s-patroni/README.md)):

- etcd (Patroni's lock) runs with a 500 ms heartbeat and a 5 s election
  timeout instead of 100 ms / 1 s, and Patroni with `failsafe_mode`, so a
  storage stall that starves etcd doesn't demote the primary.
- Configuration changes restart etcd one host at a time, waiting until each is
  healthy, so the lock never loses its quorum.
- kured won't reboot a node while any `K3sDatastore*` alert is firing
  ([kured](../components/kured/README.md)).
- The stock `postgresql@<version>-main` unit is kept from starting at boot
  (`start.conf` = `manual`), so a reboot can't start PostgreSQL outside
  Patroni.
- smartd is turned off on hosts with no SMART data (SD cards), instead of
  sitting in a failed state and alerting forever.
- **Leader-election leases renew every 10 s, not 2 s,** and each renewal is
  a datastore write: at Kubernetes' defaults they were three quarters of the
  datastore's writes. The k3s servers' controllers (`k3s_leader_election`),
  kube-vip (5 s) and app databases (`database.primaryLease`) are set; a hard
  node failure then hands leadership over in 30-60 s instead of 15 s. Many
  operators (controller-runtime's 2 s) can't be changed.

## Reboots and upgrades

- kured reboots one node at a time, in a night window, never while a
  storage or database alert is firing, and gives up on a drain after 10
  minutes (Longhorn's and Postgres' PodDisruptionBudgets would block it
  forever) ([kured](../components/kured/README.md)).
- **Never change a system-upgrade-controller Plan while its Job is running.**
  The controller re-renders the Job and kills the pod, possibly halfway
  through `dpkg` ([system-upgrade-controller](../components/system-upgrade-controller/README.md)).

## Images and CPUs

- Check that every image has an **arm64** build before you deploy it.
- A Raspberry Pi 4 is **ARMv8.0**. Images built for ARMv8.2 or later (some
  databases' newer major versions, anything compiled with `-march` for
  newer cores) crash with "illegal instruction". The Pi 5 is ARMv8.2.
- k3s runs the controller-manager, scheduler and proxy inside its own binary
  with their metrics on localhost; balsa doesn't scrape them, rather than
  alerting `TargetDown` forever.

## Alerts on a phone

- ntfy rejects a templated message over 4096 bytes, about nine alerts;
  balsa caps each message at 5 alerts so big groups still arrive
  ([monitoring](../components/monitoring/README.md#alerts)).

## Helm-adopted apps

If you adopt apps that were `helm install`ed before, removing a field from
their values may not remove it from the cluster: the old `helm` field manager
still owns it, and the app shows Synced
([argocd](../components/argocd/README.md)).
