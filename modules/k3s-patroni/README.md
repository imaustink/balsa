# k3s + Patroni module

Optional. balsa itself only needs a working cluster. This module builds a
particular kind of one: **k3s servers that keep all cluster state in an
external PostgreSQL**, run by **Patroni** with automatic failover on three
dedicated hosts, instead of embedded etcd or SQLite.

```
 db hosts (3)                         k3s servers (2+)          agents
 ┌───────────────────────┐            ┌──────────────┐          ┌──────┐
 │ PostgreSQL  (Patroni) │◄── kine ───│ k3s server   │◄─────────│ k3s  │
 │ etcd: Patroni's lock  │  read-write│ k3s server   │  API     │ agent│
 │ node_exporter, backup │            └──────────────┘          └──────┘
 └───────────────────────┘
```

Why you might want it: the cluster's state lives on hosts you can size,
back up and replace on their own; the control plane servers become
stateless; a dead server or db host doesn't take the API down. Why you might
not: it's three more machines, and more to understand than `k3s server
--cluster-init`.

What's here:

| | |
|---|---|
| [`datastore.yml`](datastore.yml) | db hosts: PostgreSQL + Patroni + a 3-member etcd (role `postgres_ha`), node_exporter (`db_monitoring`), nightly backup to S3 (`datastore_backup`) |
| [`k3s.yml`](k3s.yml) | OS prep (`node_base`), then k3s servers on the datastore and agents (`k3s`) |
| [`node-base.yml`](node-base.yml) | just the OS prep; safe to run on a schedule to catch drift |
| [`db-base.yml`](db-base.yml) | the db hosts' settings that are safe to run on a schedule: their OS (`db_base`: SSH hardening, an exact `authorized_keys`, a journal cap, etcd/Patroni/PostgreSQL held back from unattended-upgrades and never restarted by needrestart, leftovers that stay gone), patroni-guard (`patroni_guard`, off by default: fails over away from a primary whose disk returns bad WAL) and per-role connection limits (`pg_role_connection_limits`) |
| [`migrate-to-etcd.yml`](migrate-to-etcd.yml), [`rollback-from-etcd.yml`](rollback-from-etcd.yml) | move a running cluster from PostgreSQL to k3s's embedded etcd, and back ([Moving to embedded etcd](#moving-to-embedded-etcd)) |
| [`server-to-agent.yml`](server-to-agent.yml) | turn a k3s server into an agent, in place ([Turning a server into an agent](#turning-a-server-into-an-agent)) |
| [`site.yml`](site.yml) | all of it, in order |
| [`host-pull.yml`](host-pull.yml) | lets hosts apply their own config from git on a timer, in check or apply mode (`host_pull`) |
| [`inventory.example.ini`](inventory.example.ini) | the groups the playbooks expect |
| [`roles/*/defaults/main.yml`](roles/) | every setting, with its default |

In the cluster, the [`k3s-patroni` component](../../components/k3s-patroni/README.md)
adds a gateway Service for apps and an operator for app databases.

## Requirements

- Three db hosts and any number of k3s nodes, Ubuntu 22.04+ or Debian 12+,
  arm64 or amd64, reachable over SSH with sudo, **by key**: `node_base`
  turns off password and root SSH logins on the k3s nodes
  (`node_ssh_hardening`, default `true`).
- Ansible 2.15+ on your machine, plus `ansible-galaxy collection install -r
  requirements.yml`.
- An S3-compatible bucket for backups.

## Setup

Run everything from this directory, with your inventory and settings kept in
your config repo (never here):

```
your-config-repo/k3s/
  inventory.ini              from inventory.example.ini
  group_vars/all.yml         your settings
  secrets.yml                NOT committed: generated passwords, or written from your secret store at run time
```

**1. Settings.** At least:

```yaml
# group_vars/all.yml
pg_hba_allowed_cidrs: [192.0.2.0/24]     # the k3s nodes (and anything else that logs in)
node_timezone: America/New_York
backup_s3_endpoint: https://s3.example.com
backup_bucket: my-backups
k3s_tls_sans: [192.0.2.5]                # an API VIP, if you'll run one (kube-vip)
# k3s_server_config: { tls-san: [198.51.100.5] }   # settings that reach running servers (a drop-in)
# k3s_agent_config: { kubelet-arg: [image-gc-high-threshold=70] }   # the same for agents
# k3s_leader_election: {}   # Kubernetes' 2 s lease renewals instead of 10 s (each one a datastore write)
# ntfy_url: https://ntfy.example.com/cluster-alerts
```

**2. Secrets.** Generate them once and keep them in a password manager or your
secret store; you need them again to add hosts and to rebuild:

```yaml
# secrets.yml
etcd_root_password: ...
etcd_patroni_password: ...
restapi_password: ...
superuser_password: ...
replication_password: ...
rewind_password: ...
k3s_datastore_password: ...
operator_password: ...          # optional: the app-database operator
backup_s3_access_key_id: ...
backup_s3_secret_access_key: ...
k3s_token: ...                  # openssl rand -hex 32
```

**3. The datastore** (db hosts → Patroni):

```sh
ansible-playbook -i ~/config/k3s/inventory.ini datastore.yml -e @~/config/k3s/secrets.yml
ssh db-a sudo -u postgres patronictl -c /etc/patroni/config.yml list   # one Leader, two streaming Replicas
```

It forms the etcd cluster, starts Patroni (which initialises PostgreSQL on the
first host and clones it to the others), creates the k3s role and database,
and installs node_exporter and the backup timer.

**4. k3s servers, then agents.** The datastore endpoint lists every db host
and asks for the writable one, so k3s follows a failover by itself:

```sh
export K3S_DATASTORE_ENDPOINT='postgres://k3s:<k3s_datastore_password>@192.0.2.11:5432,192.0.2.12:5432,192.0.2.13:5432/kubernetes?target_session_attrs=read-write'
ansible-playbook -i ~/config/k3s/inventory.ini k3s.yml -e @~/config/k3s/secrets.yml
```

Servers go one at a time (the first starts the cluster, the rest fetch its CA),
then agents.

**5. Keep the secrets in the cluster** for later: once your secret store runs,
put the token and endpoint in a Secret `kube-system/k3s-bootstrap` (keys
`token`, `datastore-endpoint`; an ExternalSecret is best). Adding a node later
is then just:

```sh
ansible-playbook -i inventory.ini k3s.yml --limit node-e   # reads the Secret with kubectl
```

**6. In the cluster,** turn on the `k3s-patroni` component with the db hosts
as `members`, and the monitoring component's datastore alerts.

## Operating it

```sh
P="sudo -u postgres patronictl -c /etc/patroni/config.yml"
ssh db-a $P list                           # members, roles, lag
ssh db-a $P switchover k3s-datastore       # planned move of the primary (a few s of paused writes)
ssh db-a $P restart k3s-datastore db-b     # restart one member (some settings need it)
ssh db-a $P pause k3s-datastore            # maintenance mode: no automatic actions
ssh db-a $P resume k3s-datastore
ssh db-a $P reinit k3s-datastore db-b      # rebuild a broken standby from the primary
```

- **Change PostgreSQL settings** with `pg_parameters` (applied through
  `patronictl edit-config` on the next run), never by editing
  `postgresql.conf`: Patroni owns it and `pg_hba.conf`.
- **Maintenance on a db host:** switch the primary away from it first if it
  holds it, then stop it. Patroni rejoins it when it's back.
- **The primary moves.** Anything you run "on the primary" (restores, manual
  dumps): check `patronictl list` first.

### Replacing a host

A db host whose disk died comes back with `datastore.yml`, limited to it, once
its OS is reinstalled with the same name and address and the other two
are running:

```sh
ansible-playbook -i inventory.ini datastore.yml --limit db-b -e @secrets.yml
ansible-playbook -i inventory.ini db-base.yml --limit db-b -e @secrets.yml
```

The role sees a host with no etcd data whose peers already form a cluster,
and joins it instead of starting a new one: it removes the member left
behind under the host's name, adds the host back as a **learner** (it
doesn't vote, so quorum never depends on it), starts etcd with
`ETCD_INITIAL_CLUSTER_STATE=existing`, and promotes it once it has caught up.
`/etc/default/etcd` is then rendered with `new` again (etcd ignores the
initial-cluster settings once it has data), so later runs change nothing.
Patroni finds an empty data directory and copies the current leader. Check
`patronictl list` (the host `streaming`) and `etcdctl member list` (three
members, no learner), then verify the copy with a full scan before relying on
it (see [When the primary's disk goes bad](#when-the-primarys-disk-goes-bad)).

Replace one host at a time. If a join stops halfway (etcd started but the
host was never promoted), the next run refuses to touch its etcd data: on
that host `sudo systemctl stop etcd && sudo rm -rf /var/lib/etcd/default`,
then run it again; it removes the half-joined member first.

### Applying config from git (host_pull)

`host-pull.yml` installs a timer on each host that applies its config from
git, the way Argo CD does for the cluster. It doesn't need Kubernetes, which
matters on the hosts Kubernetes depends on. Every 15 minutes `balsa-pull`
fetches your config repo (`host_pull_repo`) and balsa at the version its
`cluster.yaml` pins. If either moved, or the last full run is a day old, it
runs each of `host_pull_playbooks` against this host only
(`--connection local --limit <host>`), in its mode:

- `check`: `ansible-playbook --check`. Reports what would change, changes
  nothing. Start every playbook here.
- `apply`: converges the host. Use it for playbooks that restart nothing
  shared (node_exporter, the backup). Leave `datastore.yml`'s PostgreSQL /
  etcd part in `check`: three hosts applying on their own can restart etcd on
  more than one at once.

The checkouts repair themselves: each run re-reads every tracked file before
checking out, so a file changed on disk is rewritten, and a checkout git can't
use any more (a corrupt index or pack) is cloned again, as long as the remote
answers.

Results go to node_exporter's textfile collector (`balsa_pull_*`), and the
monitoring component alerts on drift (a check run that would change
something), failures and a timer that stopped (`BalsaPullDrift`,
`BalsaPullFailing`, `BalsaPullStale`).

A typical db host runs `db-base.yml` (SSH, journal, held packages,
leftovers, patroni-guard, role connection limits) in `apply`, and `datastore.yml` in
`check`. **k3s nodes** can run
it too: `{ playbook: k3s.yml, mode: check }` checks a node's k3s flags and
config against git every 15 minutes and alerts on drift through the same
`BalsaPullDrift`, without restarting k3s (it changes nothing in `check`).
That's the drift check for the cluster's own config; `node-base.yml` can go
in `apply`.

```sh
ssh db-a sudo balsa-pull status                     # last results and what would change
ssh db-a sudo balsa-pull apply playbooks/x.yml      # apply one now (same code, same secrets)
ssh db-a journalctl -u balsa-pull
```

Secrets: `host_pull_secrets` (a dict of the variables the playbooks need) is
written to a root-only file on each host and passed to every run. Most of
them are on the hosts already, in the configs the playbooks write. Leave out
what a run can do without (`k3s_datastore_password` is only needed to create
the k3s role or change its password). A private config repo is read with a
deploy key `host-pull.yml` generates on each host and prints: add it to the
repo, read-only. Never add `--diff` to these runs: a templated file's diff can
print the secrets in it to the journal.

### Failover

Automatic. Patroni holds the leader lock in etcd with a 30 s TTL. If the
primary stops renewing it (host down, PostgreSQL crashed), the most up-to-date
standby (at most `patroni_maximum_lag_on_failover` behind) is promoted, and
k3s moves to it through `target_session_attrs=read-write`. The old primary is
rewound (`pg_rewind`) and rejoins as a standby when it comes back. Every role
change posts to ntfy if `ntfy_url` is set.

Expect API writes to pause for roughly 25 seconds. Some k3s servers lose their
controller leases and restart once; running pods are not affected.
Replication is asynchronous, so a failover can lose the last few milliseconds
of writes.

`failsafe_mode` is on: if etcd is unreachable but the primary can still reach
every member's REST API, it stays primary instead of demoting itself.

#### When the primary's disk goes bad

Patroni promotes a standby only when the primary stops renewing its lock. A
primary on a failing disk can keep renewing it while it hands its standbys
WAL that its disk returned wrong (an SD card that silently loses writes does
exactly this). The standbys stop at the bad record ("unexpected pageaddr" or
"invalid record" at the same LSN on every one), fall further behind every
minute, and soon none is close enough to promote: the cluster stays on the
bad disk with no way out.

**patroni-guard** handles that (role `patroni_guard`, in `db-base.yml`; set
`patroni_guard_enabled: true`). It runs on every db host every 30 seconds
(`patroni_guard_interval`):

- **On the primary**, for each standby that is behind, it reads this host's
  WAL from that standby's replay position with `pg_waldump`: the same bytes
  the walsender streams. A healthy primary reads them back. If it can't,
  twice, while the standby hasn't moved, the primary's WAL is bad, and the
  guard:
  1. picks the standby that has replayed the most. Everything after that
     point exists only on the failing disk and is lost; if that's more than
     `patroni_guard_max_loss_bytes` (64 MiB, about ten minutes of a small
     cluster's writes), it notifies and does nothing more;
  2. raises `maximum_lag_on_failover` just enough and switches over to it.
     If the switchover doesn't finish, it stops Patroni here instead, so the
     leader key goes and the standbys fail over by themselves;
  3. fences this host: writes `/var/lib/patroni-guard/fenced`, stops Patroni
     and makes sure PostgreSQL is down. `patroni.service` doesn't start while
     that file exists (a drop-in condition), so the bad disk never serves or
     becomes a failover candidate again;
  4. puts `maximum_lag_on_failover` back once there's a new leader.
- **On a standby**, one that is on an older timeline than the leader and
  hasn't replayed anything for a minute restarts its PostgreSQL. After such a
  failover a standby can still hold the old primary's bad WAL in its own
  `pg_wal` and keep re-reading it; the restart makes it follow the new
  primary's timeline.

It does nothing while the cluster is paused, posts each step to ntfy (if
`ntfy_url` is set), and logs to `journalctl -u patroni-guard`. Alerts:
`K3sDatastorePrimaryWalUnreadable` (critical), `K3sDatastoreHostFenced`,
`K3sDatastoreGuardNotRunning`, `K3sDatastoreGuardFailing`. Try it without
acting: `patroni_guard_dry_run: true`, or `sudo patroni-guard --dry-run -v`
on the primary.

The cost of failing over is the writes between the bad record and the check:
seconds to a minute at the default interval, so the Kubernetes API can go
back that far. Restart the k3s servers afterwards if anything looks stale.

**After a fence:** replace the host's storage and reinstall it
([Replacing a host](#replacing-a-host)); it comes back as a standby copied
from the new primary. If you keep the old disk after all, `sudo rm
/var/lib/patroni-guard/fenced` and `patronictl reinit` it instead. Verify it
with a full scan before relying on it (see below).

**By hand**, when the guard didn't act (it's off, the loss was over the
limit, or no standby could take over): `K3sDatastoreNoFailoverCandidate`
(critical) fires when no standby is streaming and close behind.

1. Find out why the standbys stopped (`journalctl -u patroni` on each; the
   same "unexpected pageaddr" or "invalid record" LSN on all of them points at
   the primary's WAL; `sudo -u postgres pg_waldump -t <tli> -p <data>/pg_wal -s
   <that LSN>` on the primary confirms it) and check the primary's disk
   (`K3sDatastoreEtcdSlowDisk`).
2. If the primary's disk is suspect, **don't `reinit` standbys from it**:
   pg_basebackup copies whatever the disk returns, bad pages included (data
   checksums make it fail instead, see below). Take a logical dump through the
   running primary, which still serves what it has in memory, with k3s stopped,
   promote a standby (`patronictl failover --candidate <it> --force`, with the
   old primary's Patroni stopped), restore the dump into it, start k3s, and
   rebuild the rest from the new primary. Verify a rebuilt standby with a full
   scan (`select count(*) from kine` with index scans off) before trusting it.
   This loses nothing, but takes the API down for a while.

### Backups

A systemd timer on every db host runs nightly (`backup_schedule`); only the
writable primary dumps, the others log that they skipped. Each run uploads a
`pg_dump -Fc` of the k3s database, one of every other database (the app
databases; `backup_app_databases: false` turns that off) and the roles
(`pg_dumpall --globals-only`) to `<bucket>/<backup_prefix>/`, as
`<db>-<timestamp>.pgdump` and `globals-<timestamp>.sql`. It keeps the newest
`backup_keep` of each, records its
success for node_exporter (`k3s_datastore_backup_last_success_timestamp_seconds`:
alert when it's older than a day), and posts to ntfy if it fails.

```sh
ssh <primary> sudo systemctl start k3s-datastore-backup   # back up now
ssh <primary> journalctl -u k3s-datastore-backup
```

`k3s etcd-snapshot` does nothing on this kind of cluster: there's no embedded
etcd. This dump is the cluster backup.

### Restore

Stop k3s on every server first, so nothing writes to the datastore. Then on
the primary:

```sh
RCLONE_CONFIG=/etc/k3s-datastore-backup/rclone.conf rclone copyto s3:<bucket>/k3s-datastore/kubernetes-<ts>.pgdump /tmp/k.pgdump
sudo -u postgres psql -c 'drop database kubernetes'
sudo -u postgres psql -c 'create database kubernetes owner k3s'
sudo -u postgres pg_restore -d kubernetes --no-owner --role=k3s /tmp/k.pgdump
```

Start k3s on the servers one at a time. A dump only works with the k3s token
the cluster had when it was taken (the token encrypts bootstrap data in the
datastore): keep old tokens when you rotate.

## Turning a server into an agent

`server-to-agent.yml` converts one server at a time, while it's on the
external datastore:

```sh
ansible-playbook -i inventory.ini server-to-agent.yml -e server=node-c
```

The node keeps its name, volumes, images and running containers, so there's no
need to drain it: its pods see a k3s restart (but see
system-upgrade-controller, below). The playbook takes off the
server labels first, so that pods for servers only (kube-vip) stop properly,
and carries on once `k3s_api_url` answers from another server. If the agent
doesn't come up, it puts the server back. If the node held a kube-vip
address, the API is unreachable through it for a few seconds (7.5 s on a small
test cluster).

- **Afterwards**, move the host to `k3s_agents` in your inventory.
  `k3s.yml` fails on it until you do.
- **It refuses** `k3s_first_server`, a member of embedded etcd, and the last
  Ready server.
- **Node settings:** the agent gets `k3s_agent_config`. Kubelet or node flags
  in the server's unit don't carry over, so put them there first. Anything of
  your own in `/etc/rancher/k3s` stays.
- **system-upgrade-controller cordons it.** A new agent matches your agent
  Plan, so its Job runs there about a minute later. On the same version it
  replaces nothing, but a Plan with `cordon: true` still cordons the node for
  a moment, and others react to that: CloudNativePG switches primaries on the
  node over to a standby (10-30 s without that database), and Longhorn may
  copy a volume's last replica elsewhere, which can saturate an SD card. If
  the node runs either, move the primaries off first, at a time you choose,
  and convert it when the extra disk load doesn't matter.
- **Going back:** `-e undo=yes`. The server's files wait in
  `/var/lib/rancher/k3s-server-before-agent`. They hold the cluster's
  private keys, the token and the database password: delete them once you
  won't go back.

## Moving to embedded etcd

If your k3s servers have SSDs, their own etcd can hold the cluster's state and
the db hosts become free. `migrate-to-etcd.yml` moves a running cluster.
What changes: with three servers the API needs two of them up (on PostgreSQL
any one server is enough while the datastore is), and etcd writes on the
servers' own disks.

k3s itself imports only SQLite. That import also restarts revisions near zero,
while every running client holds much higher ones. So the playbook reads
PostgreSQL directly and builds an etcd snapshot whose revisions carry on above
the old ones, marked compacted: clients get "410 Gone" and list again. It
leaves out keys with a TTL (events, API server leases), which would otherwise
never expire, and compares every other key and value with the export.

**Before:**

- Exactly the servers that will run etcd in `k3s_server_group`: 3 (or 5), on
  SSDs. [Turn the others into agents](#turning-a-server-into-an-agent) first.
- `k3s_first_server_url` in the servers' certificate (`tls-san`). The servers
  don't use it on an external datastore, so the playbook checks it.
- Everything else that uses the db hosts' PostgreSQL moved elsewhere, if the
  hosts are to go.
- A fresh backup, and no k3s upgrade running.

**Rehearse** as often as you like. This checks the servers, their disks (99%
of synced writes under 10 ms: `migrate_max_fsync_p99_ms`) and that the live
data converts, and changes nothing k3s uses:

```sh
ansible-playbook -i inventory.ini migrate-to-etcd.yml
```

**Migrate.** The Kubernetes API is down from stopping k3s until the first
server is back (30 s on a small test cluster; the restore and k3s's start take
longer on slow hosts). Containers keep running, but nothing is rescheduled.
An API address held by kube-vip follows about 40 s later: the playbook stops
kube-vip where k3s is down, so that only the first server can claim it.

```sh
ansible-playbook -i inventory.ini migrate-to-etcd.yml -e migrate=yes
```

If a server fails to join, the first is already serving: fix the cause and
carry on with `-e migrate=yes --tags join`.

**After:** set `k3s_datastore: embedded` in your settings and run `k3s.yml`; it
refuses to run while the setting and the servers disagree. Set up snapshots
(below), and the monitoring component's `embeddedEtcd`. Keep the db hosts as
they are until you trust it.

**Going back** loses everything written since the migration:

```sh
ansible-playbook -i inventory.ini rollback-from-etcd.yml -e rollback=yes
```

It moves etcd's data aside first: k3s starts on etcd whenever it finds etcd
data, even with a datastore endpoint set. For the same reason, never copy a
server's `server/db` to another host.

Once you won't go back, delete `/etc/systemd/system/k3s.service*.pre-etcd`
(they hold the token and the database password) and
`/var/lib/rancher/k3s/server/db.etcd-*` on the servers.

### Running on embedded etcd

- **Settings** go in `k3s_server_config`, for example:

  ```yaml
  k3s_datastore: embedded
  k3s_server_config:
    etcd-expose-metrics: true          # for the monitoring component's embeddedEtcd
    etcd-snapshot-schedule-cron: "0 */6 * * *"
    etcd-snapshot-retention: 28
    etcd-s3: true
    etcd-s3-config-secret: k3s-etcd-s3 # in kube-system
  ```

  The Secret's keys are `etcd-s3-endpoint`, `etcd-s3-bucket`,
  `etcd-s3-folder`, `etcd-s3-region`, `etcd-s3-access-key` and
  `etcd-s3-secret-key`. etcd's metrics port (2381) has no authentication.
- **Restoring a snapshot** needs the token the cluster had when it was taken,
  and can't read the Secret (there's no API yet): pass the `--etcd-s3-*` flags,
  or download the file and pass `--etcd-s3=false`. Without either it stops at
  "cannot use S3 config secret when restoring snapshot", even for a local
  file. k3s documents
  [the steps](https://docs.k3s.io/cli/etcd-snapshot).
- **Replacing a server:** `kubectl delete node <name>` first, which removes its
  etcd member, then `k3s.yml --limit <name>`. Do one at a time. The first
  server is no different: it joins through `k3s_first_server_url`, so that has
  to be an address another server answers (an API VIP), or pass another
  server's.
- **A new cluster** on embedded etcd: `k3s.yml -e k3s_cluster_init=true`, once.
  Without it the first server tries to join, so reinstalling it can never
  start a second, empty cluster by accident.

## Things learned the hard way

- **Keep enough WAL.** `wal_keep_size` (2 GB here) lets a standby that was
  offline for a while catch up from the primary. With too little, a standby
  silently stops replicating and needs a reinit; the alerts on replication
  state catch it.
- **Slow storage needs looser etcd timing.** On SD cards the defaults (100 ms
  heartbeat, 1 s election) cause needless leader elections;
  `etcd_heartbeat_interval` / `etcd_election_timeout` default to 500 / 5000.
- **A configuration change restarts etcd one host at a time**, each waiting
  until it's healthy again, so the cluster never loses its quorum (and Patroni
  its lock). Only a brand-new cluster starts every member at once.
- **`systemctl disable` doesn't keep the stock PostgreSQL unit down.** On
  Debian/Ubuntu a systemd generator re-enables `postgresql@<version>-main` at
  every boot while `/etc/postgresql/<version>/main/start.conf` says `auto`, and
  it would start PostgreSQL outside Patroni after a reboot. The role sets it to
  `manual` and clears the unit's failed state (left over from a takeover, it
  fires `NodeSystemdServiceFailed`).
- **etcd must wait for the network at boot.** After a power cut every db host
  boots at once. The stock etcd unit doesn't order itself after
  `network-online.target`, so it can start before the host has its address,
  fail to bind, and stay down (it only restarts after a crash). Then Patroni
  never starts PostgreSQL and the k3s servers have no datastore. The role adds
  a drop-in (`etcd.service.d/balsa.conf`): `After=network-online.target`, and
  `Restart=on-failure` every 5 s with no start limit.
- **A k3s server that starts without its datastore can hang for good.** It
  retries for a few minutes, logs "Shutdown request received", and never
  exits, and the stock unit has no start timeout. The `k3s` role adds a
  drop-in (`k3s.service.d/balsa.conf`) on the servers. `ExecStartPre` waits
  until a db host accepts connections (at most `k3s_datastore_wait_seconds`,
  then it starts anyway), and `TimeoutStartSec` (`k3s_start_timeout`, 15 min)
  kills and restarts a start that never finishes. Containers keep running
  through that.
- **Ready isn't caught up: restart servers only after the last one caught
  up.** kine feeds each server's API watch cache by reading new rows in
  order, and compaction deletes old revisions behind it. A server whose
  reader falls behind compaction finds only deleted rows, fills each as a
  `gap-` row (about one a second, slower than a cluster writes), and never
  catches up. Every server stuck the same way, controllers crash-looping on
  cache timeouts and pods stuck Pending, for 15 hours: that's what restarting
  five servers 30 s apart (each Ready within seconds) once did. The role now
  waits after each restart until `k3s-caught-up` finds the server within
  `k3s_catch_up_max_behind` (1000) revisions of the datastore for
  `k3s_catch_up_steady_seconds` (90), and fails the play otherwise. A server
  that is behind: its log shows "Too large resource version", the monitoring
  component alerts (`KubeAPIServerCacheBehind`), and restarting k3s on it
  fixes it, one server at a time, checking with `sudo k3s-caught-up` before
  the next.
- **unattended-upgrades restarts Patroni through needrestart.** Holding the
  datastore's packages back (`db_hold_datastore_packages`) isn't enough: when
  a library they use is updated (python3 for Patroni, libssl for PostgreSQL),
  needrestart restarts the service, and restarting Patroni on the primary is a
  failover. Every host upgrades in the same morning window, so one library
  update meant up to three failovers in an hour, each one cutting k3s off its
  datastore. `db_base` now tells needrestart never to restart patroni, etcd or
  postgresql (`db_no_auto_restart_datastore`): they keep the old library until
  you restart them, standbys first, then a switchover.
- **An SD card can return the wrong bytes without an error.** A failing card
  lost writes with nothing in the kernel log: stale pages in the primary's WAL
  (both standbys stopped at the same LSN), zeroed files, and on a later
  pg_basebackup whole 4 KB sectors from elsewhere in the file. Without data
  checksums PostgreSQL never noticed; the primary kept serving correct data
  from memory. New clusters get checksums (`patroni_data_checksums`); turn
  them on for an existing one as below. etcd's `wal_fsync` latency
  (`K3sDatastoreEtcdSlowDisk`) climbing into seconds on one host was the
  earliest warning.
- **Turning on data checksums on an existing cluster** needs the primary
  offline for a minute or two per GB: stop k3s on every server, stop Patroni
  on the standbys, then on the primary `patronictl pause`, stop Patroni, run
  `sudo -u postgres /usr/lib/postgresql/<v>/bin/pg_checksums --enable -D
  <data_dir>`, start Patroni, `patronictl resume`, start k3s. Then start each
  standby's Patroni and `patronictl reinit` it (a standby must have the same
  setting as the primary; don't enable it on standbys separately).
- **etcd 3.4 can't promote a learner through a follower when auth is on.**
  The follower forwards `member promote` to the leader without the caller's
  credentials; the leader logs `error promoting member … (auth: user name is
  empty)` and the client gets `request timed out`. Send it to the leader's own
  endpoint (`etcdctl endpoint status --cluster` shows which); the role does.
- **The PostgreSQL package creates a cluster of its own.** Installed on its
  own, `postgresql-<v>` runs initdb for a default `main` cluster in the same
  data directory Patroni uses. A new cluster would then start from it, without
  data checksums, and a host joining a running cluster stops with `system ID
  mismatch`. The role sets `create_main_cluster = false` before the first
  install and makes only the configuration files (Patroni's `config_dir`,
  which it expects in Debian's layout). On a fresh Ubuntu image even the PGDG
  setup script is missing until `postgresql-common` is installed.
- **smartd fails on SD cards.** node_exporter's package pulls in
  smartmontools, whose daemon exits when no disk has SMART data. The
  `db_monitoring` role turns it off on such hosts.
- **openipmi fails on hosts without a BMC.** Images that ship `ipmitool` pull
  in openipmi, whose init script fails at every boot on a Raspberry Pi or a
  VM. `db_monitoring` masks it where the firmware lists no IPMI device
  (SMBIOS type 38).
- **k3s's role is not a superuser.** It owns its database and the kine
  objects in it, which is all kine needs.
- **The operator's admin is not a superuser either:** `CREATEDB CREATEROLE`,
  with `createrole_self_grant = 'set, inherit'` so it can manage what it
  created (PostgreSQL 16+), and nothing else.
- **Never print `/etc/systemd/system/k3s.service*`** on a server: they hold
  the token and the datastore password.
- **Upgrade k3s with system-upgrade-controller Plans**, not this playbook (it
  only installs where k3s is missing). Don't change a Plan while its Job
  runs: the controller kills the Job, even mid-`dpkg`.
- **Adopting hosts set up some other way:** the first run discards the etcd
  package's default single-node member. It refuses to touch any other etcd
  data and stops with an error; if your hosts already form a cluster, point
  `etcd_cluster_marker` at a file that exists on them. To take over a running
  PostgreSQL, run with `patroni_start: false` and `patroni_bootstrap_pause:
  true`, start Patroni on the current primary first, then the others, and
  `patronictl resume` when all are streaming.

## Known gaps

- etcd and the Patroni REST API speak plain HTTP (with passwords): keep the
  db hosts on a trusted network.
- App databases get a nightly `pg_dump` only: no WAL archive, no
  point-in-time recovery. A failover can also lose their last few
  milliseconds of writes (asynchronous replication).
