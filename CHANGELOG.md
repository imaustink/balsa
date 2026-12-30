# Changelog

## v0.46.3

- **gitops-drift: k3s's etcd snapshot records aren't drift.** With embedded
  etcd, k3s keeps an `ETCDSnapshotFile` per snapshot, and the daily scan
  reported every one as an object outside git.

## v0.46.2

- **kured: no reboots while k3s's embedded etcd is missing a member.**
  `K3sEtcdMemberDown` and `K3sEtcdNoLeader` join the alerts it waits on.
  With three servers, rebooting one while another is down stops the
  Kubernetes API. Changes nothing where those alerts don't exist
  (`embeddedEtcd.enabled` in monitoring).
- **k3s-patroni: `migrate-to-etcd.yml` works with an API address held by
  kube-vip.** kube-vip outlives a stopped k3s, so a server with no API could
  claim the address and the others couldn't join through it. The playbook now
  stops it on every server but the first; k3s starts it again.
- **k3s-patroni, docs:** restoring a snapshot needs `--etcd-s3=false` when
  `etcd-s3-config-secret` is in the servers' config.

## v0.46.1

- **k3s-patroni, docs: a converted server gets cordoned.** After
  `server-to-agent.yml`, system-upgrade-controller runs your agent Plan on the
  node. It replaces nothing on the same version, but with `cordon: true` it
  cordons the node for a moment, which makes CloudNativePG switch over
  primaries there and Longhorn move last replicas. The README says what to do
  first.
- **k3s-patroni: `migrate-to-etcd.yml` works on db hosts without the `acl`
  package.** It stopped at "In recovery?", before stopping k3s or exporting
  anything.
- **k3s-patroni: the export leaves out `compact_rev_key_apiserver`,** where
  kine keeps the API server's compaction marker. It refused it as an unknown
  key, so a cluster that had been up for a while couldn't migrate. The API
  server makes a new one on etcd.

## v0.46.0

- **k3s-patroni: turn a server into an agent, in place.**
  `server-to-agent.yml -e server=<host>` converts one k3s server on an
  external datastore, for example to get down to the three that will run
  etcd. The node keeps its name, volumes and running containers: to its pods
  it's a k3s restart. If the agent doesn't come up, the server is put back;
  `-e undo=yes` does that later. See "Turning a server into an agent" in the
  module's README.
- Nothing changes on upgrade unless you run it.

## v0.45.0

- **k3s-patroni: move a running cluster to k3s's embedded etcd.**
  `migrate-to-etcd.yml` turns the PostgreSQL datastore into an etcd snapshot,
  compares every key, and restores it into the k3s servers one at a time. The
  Kubernetes API is down until the first server is back; containers keep
  running. Without `-e migrate=yes` it's a rehearsal on the live data that
  changes nothing. `rollback-from-etcd.yml` goes back to PostgreSQL. See
  "Moving to embedded etcd" in the module's README.
- **k3s role: `k3s_datastore: embedded`** for servers on embedded etcd.
  `external` stays the default. The role now also checks that a server is on
  the datastore the setting names, and fails if not. A first server that's
  reinstalled joins the cluster; only `-e k3s_cluster_init=true` starts one.
- **monitoring: `embeddedEtcd`** (off by default) scrapes k3s's etcd and alerts
  on a member down, no leader, a slow disk, a filling database, and snapshots
  missing or not uploaded to S3.
- Nothing changes on upgrade unless you use these.

## v0.44.1

- **console: the cluster's CPU and memory leave out dedicated nodes.** A
  node with a `NoSchedule` or `NoExecute` taint (a bastion, a skiff Mac, a
  tainted control plane) adds capacity ordinary pods can't use, so the
  cluster gauges and sparklines no longer count it, and the panel names
  what it left out. Taints Kubernetes adds by itself
  (`node.kubernetes.io/*`: cordoned, not ready, under pressure) and
  `PreferNoSchedule` don't count as dedicated. If every node is tainted,
  all are counted. Each node's own CPU and memory are shown as before, and
  its panel lists its taints. Nodes gain `taints` in the snapshot.
- Console image 0.10.1.

## v0.44.0

- **managed-macs: Prometheus metrics from skiff** (`metrics.enabled`, off by
  default; `metrics.nodes` lists the Macs). A Mac's kubelet API is only
  reachable through the API server, so a `ScrapeConfig` reads skiff's
  `/metrics` through the node proxy, as a `skiff-metrics` ServiceAccount
  that may use `nodes/proxy` on the listed Macs only. `SkiffMetricsDown`
  fires when a Mac that's up can't be scraped. Needs a skiff that serves
  `/metrics`.
- **managed-macs replaces `TargetDown`**, as it already did the node alerts:
  the catalog disables kube-prometheus-stack's when managed-macs is on, and
  managed-macs ships the same rule without skiff's job, since a sleeping
  Mac's scrape fails. With metrics off it fires exactly as before.

## v0.43.2

- **tofu-controller: `cacheProviders` really keeps one directory per stack.**
  The cache path was `<hostPath>/$(BALSA_RUNNER_POD)`, meant to expand to the
  runner pod's name, but tofu-controller hands the runner its env as written,
  so every stack on a node shared one directory literally named
  `$(BALSA_RUNNER_POD)`, and two stacks running at once could write to it
  together. The path is now rendered per stack,
  `<hostPath>/<stack>-tf-runner`, as the docs said. The first run of each
  stack on a node downloads its providers again. The old directory isn't
  removed: delete `<hostPath>/$(BALSA_RUNNER_POD)` on the nodes (quote it in
  the shell).

## v0.43.1

- **system-upgrade-controller: `agent-plan` selects only Linux nodes.** It
  selected every node that isn't a control plane, so a virtual-kubelet node
  (a Mac joined to the cluster, say) got a k3s upgrade Job that stayed
  Pending forever. Linux nodes are upgraded as before: the Plan's hash
  doesn't cover the selector, so nothing runs again on upgrade.
- **The `nodesOs.nodeSelector` default is documented as replaced, not
  merged.** A selector of your own needs `kubernetes.io/os In [linux]` too.

## v0.43.0

- **k3s-patroni: `datastore.yml` replaces a db host.** A reinstalled host
  (say, after its disk died) now rejoins the running cluster with
  `datastore.yml --limit <host>`. Before, that took several steps by hand.
  The `postgres_ha` role sees a host with no etcd data whose peers already
  form a cluster, removes the member left behind under its name, adds it back
  as a learner, starts it with `ETCD_INITIAL_CLUSTER_STATE=existing` and
  promotes it once it has caught up, sending the promote to the leader (etcd
  3.4 drops the credentials of one forwarded by a follower). Patroni then
  copies the leader. See the module README, "Replacing a host".
- **k3s-patroni: no default PostgreSQL cluster on new hosts.** Installing
  `postgresql-<v>` ran initdb for a `main` cluster in Patroni's data
  directory, so a new cluster started from it without data checksums, and a
  joining host stopped with `system ID mismatch`. Before the first install the
  role now installs `postgresql-common` (a fresh Ubuntu image lacks the PGDG
  setup script), sets `create_main_cluster = false`, and creates only the
  configuration files Patroni uses.
- **k3s-patroni: the first run on a new cluster no longer fails** applying
  `pg_parameters` because Patroni hadn't published its configuration yet.

Hosts already running are left as they are: every change applies only to a
host without PostgreSQL or without etcd data, and `/etc/default/etcd`
renders byte for byte as before. No upgrade step.

## v0.42.0

- **tofu-controller: an optional provider cache, `cacheProviders`.** Every
  plan runs in a new runner pod, so `tofu init` downloaded and unpacked every
  provider into the pod's scratch space on the node's disk each time:
  hashicorp/aws is ~850 MB a run, about 80 GiB a day at the default
  15-minute interval, which wears out SD cards. With `cacheProviders: true`
  in the `tofu-stacks` app's `stackDefaults` (or on one stack), each node
  keeps a hostPath cache, `/var/cache/tofu-plugins/<stack>-tf-runner`, and a
  provider version is downloaded once per node. It needs `tofu-system` to
  allow hostPath volumes and a root init container. Off by default: nothing
  changes until it's set. `providerCache` sets the path, the runner's uid
  and the init image.

## v0.41.0

- **local-path: a new component, off by default.** Rancher's
  [local-path-provisioner](https://github.com/rancher/local-path-provisioner)
  with StorageClass `local-path` (not the default class): a volume is a
  directory on the disk of the node its pod runs on. It's for workloads
  that replicate themselves, such as CloudNativePG clusters: Postgres on
  local disks with streaming replication keeps its copies without a storage
  engine, iSCSI and replica processes under every write. Volumes are `local`
  PVs, bound when the pod is scheduled, deleted with their PVC, and their
  size isn't enforced. The component README says how to move an existing
  CloudNativePG cluster onto it, one instance at a time.

## v0.40.0

- **traefik: `lanOnly.sourceRanges` replaces the `lan-only` allowlist.**
  When set, it is the whole list, in place of `network.lanCIDRs`,
  `network.podCIDR` and `lanOnly.extraSourceRanges`. Traefik's allowlist
  can't exclude an address, so this is how to leave one out, such as the
  router's hairpin NAT address. Through it, anything that may reach the
  internet from a hairpinned network (pods limited to public addresses, say)
  reached the LAN-only names; the component README explains when that's
  safe to close. Unset, nothing changes.

## v0.39.1

- **managed-macs: a renamed or removed Mac no longer holds a resource's
  health.** Argo CD's health check for skiff resources leaves out
  `status.nodes` entries from Macs the resource no longer selects by name
  (`kubernetes.io/hostname` in its `nodeSelector`). Only a Mac can write
  its own entry, so a Mac that was renamed or removed left entries that
  kept the resource Progressing or Degraded for good. Selectors on other
  labels count every entry, as before.

## v0.39.0

- **dynamic-dns: a new component, off by default.** Keeps DNS records on
  the cluster's public IPv4 address with
  [dynamic-dns-operator](https://github.com/imaustink/dynamic-dns-operator).
  A `DynamicDNSRecord` names a record; the operator asks Google, OpenDNS and
  Cloudflare for the address over DNS (no HTTP services), takes the answer
  a majority agrees on, and writes it into an external-dns `DNSEndpoint`,
  which the external-dns component publishes. A failed check keeps the last
  address. With monitoring, it gets a ServiceMonitor and the
  `DynamicDNSRecordNotReady` alert. Records go in the app's `records` value
  or anywhere in your config repo. To move a static record over, see the
  component's README: add the record first, remove the old `DNSEndpoint`
  after.

## v0.38.0

- **managed-macs: skiff runs as a workload.** A new app, `skiff-workload`,
  deploys skiff's `skiff` DaemonSet (`deploy/workload`). A Mac reconciles
  while its skiff pod is on it, so `kubectl -n mac-system get pods`,
  `describe` and `logs` show each Mac's skiff, and narrowing the DaemonSet
  takes a Mac out of management. Needs a skiff with the DaemonSet support;
  Macs on it manage nothing without this app. With monitoring,
  `KubePodNotReady` and `KubeDaemonSetRolloutStuck` are replaced by the same
  rules minus the Macs (an asleep Mac's pod is unready), plus
  `SkiffNotReady`: a Mac is up but its skiff pod isn't Ready.

## v0.37.1

- **gitops-drift: tofu-controller's runtime objects are no longer drift.**
  The default allowlist now covers the per-stack `ExternalArtifact`s that
  Flux's source-watcher makes (`perStackArtifacts`) and the `tfstate-*`
  Secrets tofu-controller writes for a stack with no backend of its own.
  Before, the scan failed every day once either existed.

## v0.37.0

- **console: the grid is a floor plan.** The network the nodes are on is
  one rectangular plate, its name, VLAN and zone along its front edge,
  replacing the dashed ellipse. The router stands on its back corner. Nodes
  stand on it in a grid instead of a ring. The cells nearest the router are
  the yard, where sites and Services stand in rows; it grows to hold them,
  so the plate stays filled however many nodes and sites there are. Gates
  are doorways in the plate's back walls. The datastore, providers and
  backup buckets line up along its left wall, and staged changes sit along
  its right.
- **console: wires instead of beams.** Traffic, backup and datastore links
  run along the floor at right angles to the plan, under the nodes. They're
  faint until something is hovered or picked, which lights its whole way in.
  Requests still travel along them. Before, every link arced across the
  scene at the same brightness.
- **console: a calmer grid.** No glows on the node slabs, softer pod
  colors, square pads instead of round ones, and labels in the display
  face. The router lists only the port forwards that are off, failing or
  leave the cluster; hover it for all of them.
- **console: the k3s datastore's hosts are servers on the plate** when
  they're on the nodes' network (known from the router's firewall): one
  per cell, drawn like a node, with the database on top and its role,
  state and lag on its side. The primary is signed PRIMARY. WAL streams
  from it to each replica as dots along a line: steady when in sync,
  slower and amber when behind, dashed red with no dots when not
  streaming. Otherwise the datastore stays outside along the left wall,
  with the same streaming lines. All hosts are drawn the same height now,
  since height means memory elsewhere in the grid. Before, the datastore
  was one pad outside the plate and the primary was drawn taller.
- **console: nodes are servers.** Each node is a 2U chassis, more than
  twice as tall as the old slab, so its labels fit. The front has rack
  ears, its name and hardware (`arm64 · 4 CPU · 8.0Gi`), four drive bays,
  a power light (green when ready, amber when cordoned, red when not
  ready) and the update light. The side has its OS over the CPU and memory
  meters, now readable. Before, the name, spec and meters were squeezed
  onto a thin slab and shrank to fit.
- **console: the grid is much lighter on phones.** Everything that moves
  (request dots, WAL streaming, backup flows, blinking lights) is drawn in
  layers of its own over the still scene, so an animation frame repaints a
  few dots instead of the whole grid. On a phone-sized page at 4× CPU
  throttling, idle paint went from about 113 to 31 ms a second and raster
  from about 100 to 13. Drop-shadow glows on lights are gone, and
  a crashing pod no longer pulses (its alarm above it still bobs). The
  console stops polling while its tab is hidden.
- **console: the plan's spare cells are at the yard's edge**, not a bare
  patch at the plate's front corner.
- **console: the ways in from away, and who is on them.** Off the
  network's right edge, a FROM AWAY plate has a lane for each way into the
  lab (the router's VPN servers and UniFi Teleport), headed with how many
  are connected, and a tunnel to it from the router: requests along it
  while anyone is on it, faint and dashed while no one is. The clients
  connected now stand in their lane as small devices, with their name,
  address and how long they've been on; hover one for its traffic. The ways
  in come from the router object's `status.site.remoteAccess`, which
  unifi-operator reports from 0.11.0; without it, nothing changes.
- **console: nodes in through a VPN stand off the plate**, as servers in the
  lane of the way in they come by (or a lane of their own), amber while
  their tunnel is being set up, dashed red when it's down. The console
  reads skiff's `MacWireGuard` resources (its ClusterRole gains get, list
  and watch on `macwireguards.skiff.kurpuis.com`) and, first, the Node
  annotations `balsa.imaustink.github.io/vpn` and
  `balsa.imaustink.github.io/vpn-address`, for any other VPN.
- **console: nodes at home on another network get a plate for it.** The
  console finds each node in the router's client lists (each access
  point's and switch port's), by its address or by its hardware
  addresses. A node seen on a network other than the cluster's (a Mac on
  the Wi-Fi, say) stands on a plate for that network, in front of FROM
  AWAY. The plate is named for the network and says where the router sees
  the node (`mac-02 · Hallway AP, Wi-Fi home`). A node in through a tunnel
  that the router sees at home is at home, not away. Hardware addresses
  come from the Node annotation `balsa.imaustink.github.io/macs` or skiff's
  `skiff.kurpuis.com/macs`, which skiff keeps current on each Mac. Nodes
  also gain `lan` (where the router sees them) in the snapshot. Without the
  router's devices or a firewall, nothing changes.
- Console image 0.10.0.

## v0.36.0

- **managed-macs: Argo CD health for skiff's new kinds**: `MacUser`,
  `MacGroup`, `MacSudoers`, `MacRosetta`, `MacNVRAM`, `MacTimeMachine`,
  `MacPrinter` and `MacLoginItem` (skiff's Phase 5). Until a cluster's
  skiff CRDs include them, the extra keys do nothing.

## v0.35.1

- **managed-macs: Argo CD could no longer sync itself.** v0.35.0 put the
  skiff health check in `argocd-cm` under one key ending in `_*`, which isn't
  a valid ConfigMap key: the API server refuses the ConfigMap, and the
  `argocd` app shows Unknown with a ComparisonError. It's now one key per
  skiff kind (`resource.customizations.health.skiff.kurpuis.com_<Kind>`),
  with the same check. `tests/render` now checks every `argocd-cm` key.

## v0.35.0

- **New component: managed-macs** (off by default). Manage Macs from the
  cluster with [skiff](https://github.com/imaustink/skiff). Homebrew
  packages, `defaults`, files, launchd services, scripts, SSH, WireGuard
  tunnels and system settings are custom resources in `mac-system`, and a
  root daemon on each Mac applies the ones that select it and reports back
  per Mac. Three
  Applications: `skiff-crds` and `skiff-access` from skiff's repo (`main`;
  pin with `targetRevision`), and this component's chart. The chart covers
  who may join with a bootstrap token (k3s's group by default, approved
  automatically), which Macs may read Secrets (`secretReaders`), and alerts.
- **With managed-macs on, monitoring leaves Macs out of `KubeNodeNotReady`
  and `KubeNodeUnreachable`**: a closed lid is normal. Nothing changes when
  it's off. `MacNotSeen` (info) fires for a Mac not seen in 7 days.
- **With managed-macs on, Argo CD gets a health check for skiff's kinds**:
  Degraded when a Mac failed a resource, Progressing until every reporting
  Mac has applied it.

## v0.34.0

- **aktis installs aktis's published charts**
  (`oci://ghcr.io/imaustink/charts/{aktis,community-components}`) instead of
  rendering its git repo. A published `aktis` chart pins the platform images
  to its release's commit, so the image-tag `parameters` are gone. To follow
  aktis's releases, set a semver range such as `"0.*"` as both apps'
  `targetRevision`. A `targetRevision` of `production` or a commit no longer
  works: use a chart version or a range.
- **aktis: the `aktis-crds` app is gone.** The CRDs ship in the aktis chart,
  annotated `Prune=false,Delete=false`, so `aktis-platform` takes them over
  and Argo CD never removes them. On upgrade, the root deletes the
  `aktis-crds` Application but not the CRDs: balsa's Applications have no
  resources-finalizer. Check for one first if you added it yourself
  (`kubectl -n argocd get app aktis-crds -o jsonpath='{.metadata.finalizers}'`).
- **aktis: drop `tag:` for the platform images from your values.** A tag there
  overrides the one the chart pins.

## v0.33.0

- **tofu-controller: fetch on push** (`components.tofu-controller.receiver:
  true`, off by default). A new app, `flux-notification-controller` (Flux's
  notification-controller, with RBAC of its own instead of upstream's
  cluster-admin binding), serves a GitHub `Receiver` for the stacks'
  `GitRepository`: a push is fetched at once, not at the next
  `source.interval`, and the stacks it changed run. tofu-stacks renders the
  `Receiver`; its token, generated once in the cluster (External Secrets'
  Password generator; or from the secret store, `receiver.token`), with
  `extraData` to hand it to a stack that manages the webhook; an Ingress for
  `tofu-hooks.<domain>` routing only `/hook/`; and a `DNSEndpoint` to
  `dns.publicTarget`. See the component README for the webhook on GitHub.
  Off, nothing renders differently.

## v0.32.0

- **tofu-controller: one artifact per stack** (`components.tofu-controller.
  perStackArtifacts: true`, off by default). Until now every commit to the
  stacks' branch re-ran every stack, whatever it changed. With this on, a new
  app, `flux-source-watcher` (Flux's source-watcher, with RBAC of its own
  instead of upstream's cluster-admin binding), copies each stack's `path`
  into an `ExternalArtifact` whose revision is a digest of its files, and
  tofu-controller reads stacks from those. A commit then re-runs only the
  stacks whose files it changed. A stack that reads files elsewhere in the
  repository lists them in its new `extraPaths`. Turning it on runs each
  stack once (its source changes). Off, nothing renders differently.
- **Catalog apps can be switched on by a setting:** an app's `enabled` may be
  a template rendering `"true"` or `"false"` (the user's
  `apps.<app>.enabled` still wins). Every existing app is unchanged.

## v0.29.0

- **New component: aktis** (off by default). Deploys
  [Aktis](https://github.com/imaustink/aktis), a Kubernetes-native agent
  platform, as three Applications from its git repo: `aktis-crds` (the
  core-controller CRDs, never pruned), `aktis-platform` (the system chart,
  release `agent-controller`) and `aktis-catalog` (the Tool/Skill/Agent
  catalog, release `community-components`). They follow aktis's `production`
  branch, with the platform images at the rendered commit; pin a commit with
  each app's `targetRevision`. Your values go in
  `<config.path>/aktis-platform/values.yaml` and `.../aktis-catalog/values.yaml`.
- **Catalog entries can deploy from another git repo** (`source: {repoURL,
  path, targetRevision}`), a Helm chart unless `helm: false`, and can set Helm
  `parameters` (Argo CD substitutes `$ARGOCD_APP_REVISION` in them). Users
  can add `components.<c>.apps.<app>.parameters`. Nothing changes for
  existing components.
- **tenants: deleting an app file no longer deletes the app's objects.** The
  README promised this, but Argo CD's ApplicationSet controller adds a
  resources-finalizer to every Application it generates unless
  `preserveResourcesOnDeletion` is set, so deleting an app file deleted
  everything the app had deployed, its PVCs included unless they carried
  `Delete=false`. The ApplicationSet now sets it, and on upgrade the controller
  removes the finalizer from existing tenant Applications.

## v0.28.0

- **console: the forge draws an app the way traffic reaches it.** Left to
  right: who connects (Internet, LAN, or other apps in the cluster), the
  router forward, the website or load balancer, the sign-in or port, and the
  app; then what the app uses (database, volumes, secrets, settings) and the
  backups. Columns are labelled, and arrows show which way traffic goes.
  Before, everything hung off the app as a tree, so a load balancer's port
  forward came after the load balancer instead of before it. Adding and
  removing components works as before.
- **console: a load balancer is set up in one place.** Its dialog lists
  every port with a switch for "on the load balancer". You can add, rename
  or remove a port there, and an Internet switch with a WAN port adds the
  router forward. Each port shows its route, e.g.
  `internet :2456 → router → 192.0.2.201:25565 → app :25565`. A port's own
  dialog has the same Internet switch, and without a load balancer it says
  that only the cluster reaches the port. Once you change which ports are on
  the load balancer, the app file lists them in `loadBalancer.ports`, instead
  of leaving it empty to mean every extra port.
- **console: an Internet forward or a DNS record on its own.** Drop one on
  the grid, with or without an app, to forward a router port to any address
  (a NAS, a camera, another app's load balancer) or to add a record to
  Blocky. Each is drawn from where traffic comes from to where it goes. It's
  staged in the same pull request as the app: a forward file in the
  router's forwards folder, and an edit to Blocky's values file (the same
  one the DNS page edits). A record that replaces one Blocky already has
  says so. Each needs the console to be able to write that kind of file;
  the palette says why when it can't.
- **console: firewall rules in the forge.** On the left, the LAN is now one
  box per zone that can reach the load balancer or a LAN website, each with
  the policy that lets it in (or "same zone", or UniFi's default). The
  console works this out from the router's live policies, the same way the
  Firewall page's check does. Drop a **Firewall rule** on the load balancer
  or website to let in a zone that can't reach it yet: it starts as an allow
  from the first such zone to its address and ports. The dialog says what
  the rule changes, e.g. "now blocked (UniFi's default); with this rule
  allowed". A rule can also go on the grid by itself, to allow, block or
  reject any zone-to-zone traffic; a block is drawn in red. Each rule is a
  `firewall-<id>.yaml` policy next to the forwards, staged in the same pull
  request. Port forwards still need no rule: UniFi opens its own way for
  them.
- **App files: `reload` and `deploymentAnnotations`** (both off by default;
  a file without them renders as before). `reload: true` puts
  `reloader.stakater.com/auto` on the app's Deployment, so with the
  `reloader` component on, the app restarts when a `secretEnv` key, its
  database credentials or its OIDC client change.
  `deploymentAnnotations` puts any annotation on the Deployment as is, e.g.
  Reloader's `secret.reloader.stakater.com/reload` to watch only one Secret.
  `reload` must be `true` or `false`.
- **console: a Reloader component in the forge.** Drop it on an app to set
  `reload: true`. Its dialog lists what the app would restart for. A warning
  shows when the cluster doesn't run the reloader component, or when the app
  reads no secret yet.
- console: the forge's dialogs no longer start with a blank band above
  their title.
- console: the forge's "+" menu no longer squeezes its rows until their text
  overlaps, and it stays on screen next to the "+".
- **console: the grid draws the k3s datastore.** With the k3s-patroni
  component, the PostgreSQL cluster k3s keeps the cluster in (through kine)
  stands first in the row outside the cluster: a cylinder per host, the
  primary taller, and a link from each k3s server to it. Each host says its
  role and anything wrong (stopped, not answering, how far a replica is
  behind); hover it for addresses and lag. Red when there's no primary or no
  host answers. The console reads the hosts from the gateway's
  `postgres-gateway` ConfigMap (a new Role: `get` on that object only, in
  the gateway's namespace) and asks each host's Patroni REST API for
  `GET /cluster` on port 8008, which the console's pods must be able to
  reach, as the gateway's do. Off with `components.console.datastore:
  false`. Nothing changes without k3s-patroni.
- Console image 0.9.0.

## v0.27.0

Lessons from a datastore primary on a failing SD card, which ran for ten
hours with no standby able to take over.

- **k3s-patroni: patroni-guard fails over away from a primary whose disk
  returns bad WAL** (role `patroni_guard` in `db-base.yml`, off by default:
  `patroni_guard_enabled`). Patroni fails over only when the primary stops
  renewing its lock; a primary on a failing disk keeps renewing it while its
  standbys sit stuck on a WAL record it handed them wrong. Every 30 seconds,
  on the primary, the guard reads its own WAL from each lagging standby's
  replay position (`pg_waldump`). If it can't read it back, it switches over
  to the standby that has replayed the most (falling back to stopping Patroni
  when the switchover can't finish), fences the host so its Patroni doesn't
  start again, and puts `maximum_lag_on_failover` back. It loses the writes
  since the bad record, so it won't fail over past
  `patroni_guard_max_loss_bytes` (64 MiB). On a standby, one stuck on an old
  timeline after a failover restarts itself to follow the new primary.
  Metrics `balsa_patroni_guard_*`; alerts `K3sDatastorePrimaryWalUnreadable`
  (critical), `K3sDatastoreHostFenced`, `K3sDatastoreGuardNotRunning`,
  `K3sDatastoreGuardFailing`.
- **k3s-patroni: needrestart never restarts patroni, etcd or postgresql**
  (`db_base`, `db_no_auto_restart_datastore`, on by default). Holding the
  packages back wasn't enough: an update to a library they use (python3,
  libssl) made needrestart restart Patroni, and on the primary that's a
  failover. With every db host upgrading in the same morning window, one
  library update caused up to three failovers in an hour, each cutting k3s
  off its datastore. Restart them by hand, standbys first, then a switchover.
- **monitoring: `K3sDatastoreNoFailoverCandidate` (critical).** There's a
  primary and no standby is streaming and close behind it
  (`datastore.failoverCandidateMaxLagBytes`, 64 MiB), so nothing can take
  over. Patroni fails over only when the primary is gone; a primary that is
  merely sick (a failing disk serving its standbys bad WAL) keeps the cluster
  with no way out, and until now that was only a warning.
- **k3s-patroni: new clusters get data checksums** (`patroni_data_checksums`,
  Patroni's `bootstrap.initdb`). Only applies when a cluster is first
  created; the module README says how to turn them on for an existing one.
  Without them PostgreSQL can't tell when the disk returns the wrong bytes,
  and pg_basebackup copies bad pages to a new standby without complaint.
- **host_pull: `balsa-pull` repairs its checkouts.** It re-reads every
  tracked file before checking out, so a file changed on disk is rewritten,
  and clones a checkout again when git can't use it (a corrupt index or pack)
  and the remote answers. Before, a zeroed `.git/index` failed every run until
  someone deleted the directory.
- Module README: when the primary's disk goes bad (patroni-guard, and
  recovering by hand without copying a bad disk), and turning on checksums.

## v0.26.0

- **New component `reloader`** (off by default): Stakater Reloader, which
  restarts a workload when a Secret or ConfigMap it uses changes, so a value
  changed in the secret store reaches pods that read it only at start.
  Opt-in per workload (`reloader.stakater.com/auto` or
  `secret.reloader.stakater.com/reload` on the Deployment); watches every
  namespace by default, or only `reloader.namespaces` with
  `watchGlobally: false` (a Role per namespace, no ClusterRole). Restarts
  bump a pod-template annotation, so Argo CD doesn't see them as drift.
  gitops-drift allowlists its `reloader-meta-info` ConfigMap.
- **ntfy: accounts from git** (`auth`, empty by default). `auth.users`
  (name, role, password hash in the secret store), `auth.access` and
  `auth.tokens` (in the secret store) are provisioned by ntfy at every start:
  the user database follows git, a removed entry is deleted, and provisioned
  accounts can't be changed by hand. Hashes and tokens come through an
  ExternalSecret; the Deployment asks a Reloader to restart it when they
  change. Hand-made accounts are left alone; see the component README for
  moving them over without changing anyone's password.
- **ntfy restarts when its config changes.** A `checksum/config` pod
  annotation: before, a `config` change updated the ConfigMap but ntfy kept
  the old settings until something restarted it. Upgrading restarts ntfy
  once.

## v0.25.1

- **gitops-drift: a scan that couldn't finish is retried.** A scan that fails
  (exit 2, e.g. the API restarting) now gets up to 3 more tries, 10 s, 20 s
  and 40 s later; one that finds something (exit 1) still fails at once
  (`podFailurePolicy`), and a pod evicted by a drain doesn't count. Before, a
  single refused connection failed the day's scan: the Argo CD app showed
  Degraded and `GitOpsDrift` would fire a day later with nothing drifted.

## v0.25.0

- **k3s-patroni, role `k3s`: a server must catch up before the next
  restarts.** After restarting a server for a config change, the role used to
  wait only for its node to be Ready, which takes seconds. Now it also waits
  (new `/usr/local/bin/k3s-caught-up`) until the server's API watch cache is
  within `k3s_catch_up_max_behind` (1000) revisions of the datastore for
  `k3s_catch_up_steady_seconds` (90), and fails the play after
  `k3s_catch_up_timeout_seconds` (600) so no other server restarts. Five
  servers restarted 30 s apart once left kine on every one of them behind its
  compaction, which it never recovers from: hours of stale reads and
  crash-looping controllers.
- **monitoring: `KubeAPIServerCacheBehind`** (new `apiserver` group, on by
  default; `apiserver.rules: false` drops it). Critical when, for 15 minutes,
  over half of an API server's watch-cache consistency checks fail or its
  consistent reads fall back to storage. Both stay under 10% normally and sat
  at 100% through that outage; backtested over a week, it fires only then.

- **longhorn-config: replica counts from git** (`replicaCount.followStorageClass`,
  off by default). An hourly CronJob sets each Longhorn volume's replica count
  to its StorageClass's `numberOfReplicas`, which Longhorn otherwise copies only
  at creation: a class change now reaches existing volumes, and hand edits are
  undone. Lowered counts are trimmed by Longhorn itself while
  `replica-auto-balance` isn't `disabled`. A PVC annotated
  `longhorn-config.balsa/replicas: manual` is skipped.

## v0.24.2

Fewer writes to the k3s datastore and a lighter Prometheus, measured on a
9-node Raspberry Pi cluster.

- **Leader-election leases renew less often.** Each renewal is a write to the
  k3s datastore, and at Kubernetes' 2 s they were ~75% of its writes.
  - k3s-patroni, role `k3s`: new `k3s_leader_election` (default 60/40/10 s)
    for the controller-manager, scheduler and k3s's own controllers. It's
    added to the server config drop-in and a unit drop-in, and a change
    restarts k3s one server at a time. `{}` keeps 15/10/2.
  - kube-vip: 30/20/5 s (was 15/10/2). If the VIP holder dies hard, the VIP
    moves after ~35 s instead of ~17 s; nodes reach the API through k3s's
    own server list meanwhile.
  - The app chart's `database.primaryLease` (CloudNativePG
    `spec.primaryLease`): 30/20/10 s (was CloudNativePG's 15/10/2). A standby
    promotes ~30 s after the primary's node dies hard; a switchover still
    hands over at once.
- **Prometheus keeps ~25% fewer series** (~77k of ~305k on a 5-server
  cluster):
  - the API server's SLO rules (availability, burn rate, latency histogram,
    SLO alerts) are off, ~2.5 s of evaluation a minute, and so is the
    `apiserver_request_sli_duration_seconds` histogram only they read;
  - the apiserver job no longer keeps the kubelet's, scheduler's and volume
    metrics that k3s serves from the same registry, and the kubelet job no
    longer keeps the scheduler's, watch cache's and feature-gate series;
  - Longhorn's REST client and workqueue histograms are dropped.
  No other rule reads any of them. The API server dashboard's SLO and latency
  panels go blank; turn the four `defaultRules.rules.kubeApiserver*` back on
  (and remove the relabeling) to restore them.

## v0.24.1

- **console: devices next to the router objects.**
  `components.console.network.devicesPath` can now be the same folder as
  the router objects the console writes (`BALSA_ROUTER_FORWARDS_PATH`), as
  when unifi-export's `050-devices.yaml` sits with the other unifi
  manifests. Only files with a `Device` in them get the firmware-only rule;
  before, every file there did, so the console couldn't open, change or
  close a port forward or firewall policy in that folder. A devices folder
  of its own is as strict as before.
- Console image 0.8.1.

## v0.24.0

The console's grid, easier to read: pods with what they bring, the gates
along the ring, and each site's name over the pods it reaches. Each node
shows its OS and whether it's up to date, the same cluster can be read as a
rack or traced app by app, and, if a cluster turns them on, nodes can be
cordoned, drained, rebooted, upgraded and powered from the console. The
console also checks every site, and shows the LAN (devices, ports, PoE,
clients, the internet link) when an operator keeps it in the cluster.

- **console: is each node up to date?** Each node shows its OS and a light:
  green when it has had the latest run of every system-upgrade-controller
  Plan that selects it, amber when one waits its turn (or its kernel is
  older than its peers'), cyan while one runs, magenta when kured says it
  waits for a reboot. A sign floats over a node mid-update. The cluster
  panel sums it up. Needs the system-upgrade-controller component (and
  kured for reboots); the console now reads Plans (`upgrade.cattle.io`).
- **console: a panel per node.** Click a node (or find it with ⌘K): its OS,
  kernel and k3s version, each Plan's state on it, and a pending reboot.
- **console: roll an OS upgrade across the nodes**, by pull request: it
  bumps `nodesOs.run` in k3s-config's values, and system-upgrade-controller
  runs `nodes-os` on every node again, one at a time. Offered when that
  values file is in the repo the console opens pull requests on
  (`BALSA_UPGRADES_FILE`, set by the catalog), and not while a run is going.
- **console: node actions, off by default.** With
  `components.console.actions: [nodes]`, people who may stage changes can,
  straight away rather than through git: run the OS Plan on one node now,
  cordon and uncordon, drain (evictions, which respect disruption budgets),
  and reboot or shut down (a one-shot privileged Job on the node, in
  `kube-system`, that never retries). Each asks first and leaves an Event
  on the node naming who. Turning them on gives the console's ServiceAccount
  `patch` on nodes, `create` on `pods/eviction`, events (in `default`) and
  Jobs in `kube-system`.
- **console: rack and trace.** Besides the map, the grid reads as a rack (a
  unit per node, its pods slotted in by memory, its load and update light)
  or as a trace (each app from its way in, through the app, to the nodes
  its pods run on). Hover lights an app everywhere; the choice is
  remembered.
- **console: a quieter look.** Graphite panels with hairlines instead of
  glowing glass; sentence-case labels instead of tracked capitals; one type
  scale; an off-white primary button. Cyan marks the selection, and colour
  otherwise means health, staged changes, or an app. The grid and the
  rack's faceplates keep theirs. Only things that are happening blink.

- **console: pods with their sidecars and volumes.** A pod with more than
  one container, or with volumes, stands on a tile of its own: its main
  container at the back, the others beside it instead of stacked on it, and
  each volume it mounts as a cylinder wired to it. Its tooltip lists its
  volumes. The snapshot's pods now say which claims they mount (`volumes`).
- **console: the gates along the ring.** Every address traffic comes in by
  stands in the ring's gap by the router, between the machines; the ring
  leaves a wider gap when there are more of them. The hub in the middle,
  and its block, are gone.
- **console: hovering a gate lights its chain.** An ingress gate lights the
  sites that come in by it and the pods they reach; everything else fades.
  A gate lights only the beams leaving it.
- **console: sites on the grid.** Each Ingress host is a component of its
  own, in rows below the gates: a beam from the gate it comes in by, and on
  to each pod it reaches (one host can reach more than one app). Named
  without the cluster's domain; LAN-only sites dashed. Hover one to light
  its way in and fade the rest; click to open the app.
- **console: outside the cluster, as clouds.** Providers and backup buckets
  float as clouds over their pads instead of stacked disks.
- **console: the apps panel** lists tenants or the platform, one at a time;
  a long list scrolls and can be searched, and a tab says when something on
  it needs attention. **Events** (was Signals) scroll on their own.
- **console: no flashing on pan and zoom.** A gesture moves the painted
  scene; it's redrawn once, sharp, when the gesture rests.
- **console: fixture mode, for working on it.** `capture-fixture.sh` saves
  a running console's view of its cluster and repo; `go run . --fixture`
  replays it, with proposals that merge themselves. See `console/README.md`.
- **console: is each site up?** Every Ingress host is fetched once a
  minute from inside the cluster; its window on the grid, and the trace,
  show a light and the response time, and why when it's down (5xx, timeout,
  a certificate that doesn't verify). On by default; `balsa.dev/check-path`
  and `balsa.dev/check: "false"` on an Ingress bend it, and
  `BALSA_SITE_CHECKS: "off"` turns it off.
- **console: the network.** With `components.console.network.devices` naming
  an operator's device resource (unifi-operator's
  `unifi.imaustink.github.io/v1alpha1/devices`, which needs unifi-operator
  0.8.0 for the live status), a Network page shows the internet link (from
  the router object, `BALSA_ROUTER`), every switch, access point and gateway
  with its firmware, ports, PoE draw and clients, and which client is which
  node. The catalog grants the console read on that resource. Off unless
  set.
- **console: network actions, off by default.** With `network` in
  `components.console.actions`: restart a device, upgrade its firmware, power
  cycle a PoE port. Each is an annotation on the device object that the
  operator carries out once; the console gets `patch` on the devices.
- **console: firmware updates through git.** With
  `components.console.network.devicesPath` naming the config repo folder the
  device objects are synced from (`BALSA_NETWORK_DEVICES_PATH`), a device
  with a firmware upgrade waiting gets an **Update** button (and **Update
  all**, for several): a pull request setting `spec.firmware.version` to the
  offered version on its Device document, comments and everything else kept,
  even in a multi-document file as unifi-export writes them. Once Argo CD
  syncs it, the operator installs it; the page shows the pull request as
  staged, then the operator's `Firmware` condition. The console never holds
  a UniFi credential, and the server refuses any change in that folder other
  than `spec.firmware` on Device documents. A device that isn't in the
  folder keeps the direct annotation (**Upgrade now**, with `network`
  actions). Needs unifi-operator 0.9.0 for `spec.firmware` (the live status
  and actions need 0.8.0). Off unless set.
- **console: the way in, on the grid.** Each site's beam goes through its
  app's Service before the pods. The DNS records the cluster keeps
  (external-dns's DNSEndpoints), where they lead: those the internet uses
  above the router, CNAMEs wired to the A records they point at; those for
  a LAN address on their ingress gate, inside the network, marked LAN
  only. A dashed boundary marks the network (VLAN) the
  nodes are on, and its firewall zone, when the router's firewall is in the
  cluster. With external-dns on, the console's ClusterRole gains read on
  `dnsendpoints.externaldns.k8s.io`.
- **console: power a node from outside, off by default.** With `power` in
  `components.console.actions`, a node's panel offers power on (when it's
  down) and power cycle, by whatever the node has: its switch port's PoE
  (found from the network, or `components.console.power.nodes.<node>.poe`),
  an outlet with an HTTP API (a smart plug, PDU or BMC: `on`, `off`,
  `cycle` URLs), or Wake-on-LAN (a short, unprivileged Job of the console's
  image on another node's host network). See the component README.
- Console image 0.8.0.

## v0.23.3

- **The console reads the cluster only while someone is looking** (console
  0.7.1). It listed every pod, service, event and Argo CD Application every 4
  seconds around the clock: ~0.3 cores on a Raspberry Pi with nobody
  watching, plus the API servers' share. It now stops after 2 minutes without
  a page asking (`--idle`; `0` restores the old behaviour), and the first
  request after that reads before it answers.

## v0.23.2

Resource defaults that match what the software uses, measured on a 9-node
Raspberry Pi cluster over 7 days: memory requests cover the p95 working set,
memory limits ~1.5x the peak, CPU requests the p95 of 30-minute averages, and
no CPU limits. A cluster's own values still override any of them.

- **Requests and memory limits where there were none** (BestEffort pods,
  first evicted under memory pressure): Argo CD (controller 1Gi, repo-server
  384Mi, server 192Mi, redis, ApplicationSet and notifications controllers),
  cert-manager (controller, webhook, cainjector), External Secrets
  (controller, webhook, cert-controller), the CloudNativePG operator, the
  Barman Cloud plugin (new defaults file), external-dns, MetalLB (controller,
  speaker 75m/112Mi), Traefik's structured `values`, Grafana's sidecars and
  the Prometheus/Alertmanager config-reloader.
- **Raised:** Prometheus 1Gi/2Gi -> 1.5Gi/3Gi (OOM-killed at 2Gi on a
  five-server cluster; raise it further for bigger ones), Grafana 128Mi ->
  576Mi (limit 768Mi; it peaked at the old 512Mi limit), kube-state-metrics
  64 -> 96Mi, Vault 128Mi/50m -> 320Mi/100m, zot 128 -> 320Mi (CPU 50 ->
  25m), blocky CPU 20 -> 50m.
- **Memory requests raised to cover real use:** kured 32 -> 80Mi (uses
  50-55Mi), kube-vip 32 -> 80Mi (~64Mi), ext-postgres-operator 32 -> 96Mi
  (65-75Mi), Alertmanager 32 -> 64Mi (~48Mi).
- **ntfy:** requests 10m/80Mi, memory limit 128Mi, no CPU limit. It set only
  limits, so the requests equalled them: 500m reserved for ~5m of use, and
  the CPU limit throttled 13% of periods.
- **Vault: new `bankVaultsResources`** for the Bank-Vaults unsealer sidecar
  and configurer (requests 10m/96Mi, memory limit 192Mi, no CPU limit). They
  ran with the operator's defaults (100m/64Mi, 200m CPU limit): too much CPU,
  too little memory, and the configurer throttled 26% of periods.
- **vault-operator:** requests 10m/96Mi, memory limit 256Mi, no CPU limit
  (the chart's 100m limit throttled it 9% of periods).
- **CPU requests lowered** where use is under 10m: pocket-id 100m -> 10m
  (memory 128 -> 80Mi), ACK controllers 50m -> 10m.

## v0.23.1

- **`pg_role_connection_limits` is kept on a schedule.** v0.23.0 set the
  limits only from `postgres_ha`, which `host_pull` runs in `check` mode, so
  a changed limit was reported and not fixed. `db-base.yml` (safe to
  `apply`) now sets them too, through the role's new
  `tasks/connection-limits.yml`. `datastore.yml` still sets them as before.

## v0.23.0

The k3s-patroni module looks after the db hosts' OS too, and keeps
per-role connection limits.

- **New role and playbook: `db_base` / `db-base.yml`.** The db hosts' OS
  settings, safe to run on a schedule (`host_pull`, mode `apply`):
  - **sshd hardening** (`db_ssh_hardening`, on): the same drop-in as
    `node_base`'s;
  - **an exact `authorized_keys`** (`db_authorized_keys`; empty, the default,
    leaves it alone);
  - **a journal cap** (`db_journal_max_use`; empty leaves journald's default);
  - **etcd, Patroni and PostgreSQL held back from unattended-upgrades**
    (`db_hold_datastore_packages`, on), so an Ubuntu update can't restart
    them on all three hosts in the same window;
  - **leftovers that stay gone** (`db_absent_users`, `db_absent_paths`,
    `db_absent_snaps`).

  `datastore.yml` and `site.yml` don't run it: add `db-base.yml` yourself.
- **`postgres_ha`: `pg_role_connection_limits`.** A CONNECTION LIMIT per
  login role, kept by whichever host is primary: what the ext-postgres-operator
  can't set, since it isn't a superuser. Missing roles are skipped. Empty by
  default.
- **README:** checking k3s nodes' config for drift with `host_pull`
  (`k3s.yml` in `check`).

## v0.22.1

Small resilience fixes left over from v0.20.0.

- **ntfy: liveness and readiness probes** on `/v1/health`, so a hung ntfy
  (which delivers the alerts) is restarted instead of failing silently.
  Rolls the ntfy pod once.
- **Requests for the last BestEffort pods balsa ships:** the
  system-upgrade-controller (10m/64Mi, 192Mi limit; only its Deployment, no
  Plan changes) and vault's nightly snapshot job (50m/64Mi, 256Mi limit).

## v0.22.0

A daily scan for objects that nothing in git accounts for.

- **New component: `gitops-drift`** (off by default). A CronJob lists every
  object's metadata (never Secret data) and reports what no Argo CD app
  tracks, no controller owns and no allowlist rule covers: things made by
  hand that a rebuild from git would lose. With monitoring, `GitOpsDrift`
  fires when the scan hasn't succeeded for a day.
- **Allowlist:** balsa's defaults cover Kubernetes, k3s and balsa's own
  components' runtime state. Your rules go in `allowlist.extra`, and every
  rule must give a `reason`. `skipResources.extra` adds types to skip.
- Nothing changes unless you enable it.

## v0.21.0

A read-only Vault role, for checking Vault's configuration against git.

- **vault: `auditRole`** (off by default). It reads auth methods and their
  roles, secret engines, policies and audit devices, but **no secret values**
  (no KV paths). It's how you list what Vault holds before turning on
  `purgeUnmanagedConfig`, without the root token.
  - Its policy, Kubernetes auth role and ServiceAccount are named
    `auditRole.name` (default `audit`). Its tokens last 10 minutes, at most
    30.
  - Log in like the ops role: `tools/vault-token --role audit`.
- Nothing changes unless you enable it.

## v0.20.0

k3s's CoreDNS no longer runs as a single pod.

- **New component: `coredns`** (off by default;
  `components.coredns.enabled: true`). A HorizontalPodAutoscaler keeps k3s's
  bundled CoreDNS at 2 to 3 replicas, and a PodDisruptionBudget keeps a
  drain from taking more than one. With one replica, losing or draining its
  node stopped in-cluster DNS. It doesn't replace k3s's CoreDNS: k3s's
  manifest never sets `replicas`, and k3s re-applying it at start leaves the
  count alone, so the autoscaler owns it. k3s's manifest already spreads the
  pods one per node.
- Nothing changes unless you enable it.

## v0.19.0

The platform's pods outrank tenant apps when memory or nodes run short.

- **New PriorityClass `balsa-platform`** (value 100000000), created by the
  root Application: above tenant apps (0), below `longhorn-critical` and
  Kubernetes' `system-*` classes. Under memory pressure the kubelet evicts
  lower-priority pods first, and a pending platform pod can preempt a tenant
  pod to get onto a node. Cluster config `priorityClass` (`enabled`, `name`,
  `value`).
- **Set on the pods everything else depends on:** Argo CD, blocky,
  cert-manager, External Secrets, MetalLB, the CloudNativePG operator,
  vault (through the Vault resource's `vaultPodSpec`), pocket-id,
  oauth2-proxy, k3s-patroni's postgres-gateway and ntfy. Each rolls its pods
  once. Your values for a component can still set another class.
- **ntfy: pinned to v2.38.3.** The image had no tag, so it was `latest`.

Upgrading: nothing to do. `priorityClass.enabled: false` keeps every
component at priority 0 and creates no PriorityClass.

## v0.18.0

Losing or draining a node no longer needs someone to step in, and drains
respect PodDisruptionBudgets instead of timing out into a forced reboot.

- **longhorn: pods on a dead node start elsewhere.** `longhorn-config` sets
  `node-down-pod-deletion-policy: delete-both-statefulset-and-deployment-pod`:
  once Longhorn sees a node is down, it deletes the pods there that use its
  volumes. Before, StatefulSet pods stayed Terminating until someone
  force-deleted them.
- **longhorn: drains move a volume's last replica.** `node-drain-policy:
  block-for-eviction-if-contains-last-replica`: a drain on a node holding a
  volume's only healthy replica (every `longhorn-single` volume) copies it to
  another node and then finishes. Before, the drain blocked for good. Each
  drain now copies that data across disks.
  Your `settings` merge with these two; `null` keeps Longhorn's own default.
- **kured: no forced reboots.** `forceReboot: false`, `drainTimeout: 60m`.
  A drain that can't finish (a PodDisruptionBudget allowing no disruptions)
  now means kured uncordons the node and tries again later, instead of
  rebooting after 10 minutes anyway. CloudNativePG primaries and Longhorn's
  last replicas move off by themselves (above). Memory limit 64Mi to 128Mi.
- **Admission webhooks run 2 pods**, on different nodes:
  - cert-manager's webhook, with a PodDisruptionBudget;
  - External Secrets' webhook, with a PodDisruptionBudget
    (new `components/external-secrets/values/external-secrets.yaml`);
  - the CloudNativePG operator, which serves its webhooks (leader election
    keeps one reconciling).

  Each refuses its resources while unreachable, so with one pod, losing a
  node stopped certificate renewals or failed Argo CD syncs of apps with an
  ExternalSecret.
- **vault: a PodDisruptionBudget** (`podDisruptionBudget.maxUnavailable: 1`),
  so a drain never takes two Raft members.

Upgrading: nothing to do. Clusters that want the old behaviour set kured's
`configuration.forceReboot: true` and `drainTimeout: 10m`, `null` for the
two Longhorn settings, and `replicaCount: 1` for the webhooks.

## v0.17.0

OpenTofu stacks, reconciled from git: for systems with no Kubernetes
operator, a change made by hand is put back instead of only reported.

- **New component: `tofu-controller`** (off by default). tofu-controller
  0.17.0 plans each stack in your repository on an interval (15 minutes) and
  applies any change: a new commit, or drift. It includes Flux's
  source-controller 1.10.2 on its own, from upstream's manifests, to fetch
  the repository.
- **Stacks are values** of the `tofu-stacks` app: a path, Secrets for
  credentials (`envFrom`), and `ownBackend` to keep a stack's own backend so
  it can still be run by hand. `spec` passes any other tofu-controller
  setting through.
- **Safe by default:**
  - removing a stack never destroys anything;
  - runners run only in `tofu-system` and may only touch Secrets there;
  - with monitoring, `TofuStackFailing` and `TofuStackStuck` alert.
- Nothing changes unless you enable it.

## v0.16.0

The console draws what the cluster's controllers talk to outside it.

- **console: outside the cluster, on the grid.** Beside the backup bucket,
  a station per provider (AWS, Cloudflare, Let's Encrypt, ...) with a link
  from each controller that talks to it: external-dns (its DNS provider),
  cert-manager (each ACME CA, and the DNS its DNS-01 solvers write to), AWS
  Controllers for Kubernetes, Crossplane providers, and External Secrets
  stores outside the cluster. A failing link is red and under Needs
  attention. Click a station for the list; an app's inspector says what it
  talks to. Anything else can say so with a
  `balsa.imaustink.github.io/provider` annotation on its pods.
- **console: needs read access** to cert-manager's issuers and cluster
  issuers, External Secrets' stores and Crossplane's providers; the console
  component's ClusterRole grants it.
- **console: fixes.** Station labels sit above-left of their station, clear
  of the next one. One bucket written with two spellings of its endpoint is
  one bucket.
- Console image 0.7.0.

## v0.15.0

Backups in the console: where they go, who copies them, and how the last run
went; and backups for an app's volumes.

- **console: backups on the grid.** The backup bucket stands out past the
  ring, named after its provider, with links from each backed-up pod to its
  controller (Longhorn, CloudNativePG, or a CronJob) and from the controller
  to the bucket, colored by the last run. Click it for every backup: its
  schedule, what it keeps, where in the bucket, its last success and its
  error. An app's inspector lists its own, and a failing or late backup is
  under Needs attention.
- **console: a Backup in the forge.** It goes on a Postgres database
  (schedule and retention, `database.backup`) or a volume (the Longhorn job
  group it joins). New databases start backed up, as before.
- **app interface: `volumes.<name>.backup`.** `true` puts the volume in
  Longhorn's group `backup` (longhorn-config's `nightly-backups`); a string
  names another group. Off by default.
- **vault: the snapshot CronJob** carries `balsa.imaustink.github.io/backup`
  annotations, so the console shows it. Any CronJob can, to be drawn as a
  backup.
- **console: needs read access** to CronJobs and Jobs, Longhorn's backup
  targets, recurring jobs, volumes and backups, and CloudNativePG's
  clusters, scheduled backups, backups and object stores; the console
  component's ClusterRole grants it. It gets the bucket from `backups.s3`
  (`BALSA_BACKUP_BUCKET`, `BALSA_BACKUP_ENDPOINT`).
- **console: fixes.** "Expose a port" (and now "Configure backups") from the
  inspector no longer reopens its prompt after the change is staged.
- Console image 0.6.0.

## v0.14.2

Vault: audit devices and purging unmanaged config.

- **vault: `audit`.** Audit devices in Bank-Vaults `externalConfig` form, for
  example a `file` device with `file_path: stdout` to log every request to
  the pods' own logs. None by default.
- **vault: `purgeUnmanagedConfig`.** Passed to the Bank-Vaults configurer, so
  auth methods, policies and engines that aren't in `externalConfig` are
  removed and Vault's configuration matches git. Off by default; before
  turning it on, list what your Vault has, since anything made by hand goes.

## v0.14.1

Console fixes found by a new test suite.

- **console: edits change only what you changed.** Editing an app no
  longer writes `port: 8080` or `database.size: 5Gi` into a file that left
  them to the chart's defaults. Turning a firewall policy on or off, and
  editing DNS, no longer restyle the file's `[a]` lists: the pull request
  shows one changed line.
- **console: the forge.** A component dropped on a card that can't take it
  is refused, instead of landing on another card. The highlight no longer
  flickers while you drag across a card. An app file that isn't valid YAML
  opens as a blank app instead of breaking the page. The App prompt shows
  the memory warning its badge counts, and the Resources prompt says why it
  won't save a bad CPU value.
- **console: names.** A new port forward is named after the target you
  picked, not the one before it, and object names can be typed with dashes
  and spaces.
- **console: the API.** An unknown `/api/` path, or the wrong method on a
  real one, is a JSON 404 instead of the app's page.
- Console image 0.5.1.

## v0.14.0

The forge is a grid.

- **console: build an app from components.** The forge is now a grid: drag
  an App onto it, then drag components from the palette onto what they
  belong to (a sign-in on a website, a port on the load balancer, a router
  forward on a load-balanced port). Only the components that can take it
  light up. **+** on a component lists what it can take, and each new
  component asks for its settings before it's added. Click a component to
  change or remove it. The blueprint, YAML and diff open beside the grid.
  The app file it writes is the same as before, and editing an existing app
  still changes only what you change. Console image 0.5.0.

## v0.13.0

DNS and the firewall, from the console.

- **console: a DNS page** (with the blocky component). Local records, split
  horizon and conditional forwarding, edited in Blocky's values file
  (`<config.path>/blocky/values.yaml`) by pull request, comments kept. Each
  record shows what Blocky answers right now and what the internet does.
  Every hostname the cluster serves is listed with its LAN and public
  answers: one click answers it on the LAN with the ingress's LAN address,
  and LAN-only names that public DNS still publishes are flagged. balsa
  points the console at Blocky (`BALSA_DNS_SERVER`) and the file
  (`BALSA_DNS_FILE`) when blocky is enabled; the file is edited only when the
  console's repo is the config repo, the default.
- **console: a Firewall page**, for a router whose zone-based firewall an
  operator keeps in the cluster (unifi-operator's `FirewallPolicy`,
  `FirewallZone`, `Network`). Off until you point the console at them:
  `BALSA_ROUTER_POLICIES`, and optionally `BALSA_ROUTER_ZONES` and
  `BALSA_ROUTER_NETWORKS`, plus read access to those resources. A matrix of
  which zone reaches which, the policies behind each cell, and a check for one
  connection (from a zone or address, to an address and port). With
  `BALSA_ROUTER_FORWARDS_PATH`, it adds, changes, turns off and removes its
  own policies, `firewall-<name>.yaml` next to the port forwards.
- Console image 0.4.0.

## v0.12.1

Labels on data volumes.

- **ntfy, pocket-id: `persistence.labels`.** Labels for the PVC, empty by
  default. Use them to select the volume for a storage provider's backups
  from git, for example Longhorn's
  `recurring-job.longhorn.io/source: enabled` plus
  `recurring-job-group.longhorn.io/<group>: enabled`. Nothing changes unless
  you set them.

## v0.12.0

DNS for the LAN.

- **blocky: a new component** (off by default). [Blocky](https://0xerr0r.github.io/blocky/)
  answers the LAN's DNS on a fixed MetalLB address, port 53. Its whole
  config is `config:` in values, so DNS changes go through git like
  everything else. Two replicas, spread across nodes, with nothing on disk
  and a PodDisruptionBudget. Upstreams are DNS-over-TLS (Cloudflare, Quad9) by
  IP. There is no query log by default. With oauth2-proxy enabled, its HTTP
  API is at `https://blocky.<domain>`: LAN-only, behind the Pocket ID sign-in,
  with a tile on the apps page. With monitoring enabled, it adds a
  ServiceMonitor, alerts (`BlockyDown` and others) and a Grafana dashboard.
  Image `ghcr.io/0xerr0r/blocky:v0.37.0`.

## v0.11.0

The console signs you in itself.

- **console: Pocket ID sign-in.** The console does the OpenID Connect sign-in
  itself (`sso: oidc`) instead of trusting oauth2-proxy's headers, which any
  pod that could reach it could have sent. It checks every request, keeps a
  session in an encrypted cookie for 8 hours, and has a real Pocket ID
  client, "balsa console", so it's on the apps page without a separate tile.
  It reads your groups: `BALSA_WRITE_GROUPS` lets only some of them stage
  changes, and everyone else sees it read-only. Your initials, top right,
  sign you out. Console image 0.3.0. It now requires pocket-id instead of
  oauth2-proxy. On upgrade the `balsa-console-tile` client is removed and
  everyone signs in once more.
- **app interface: `oidc.name` and `oidc.skipConsent`** for the Pocket ID
  client of an `sso: oidc` app, and its token lifetimes are set (60 minutes,
  30 days) rather than left to the operator's zero.

## v0.10.4

On the apps page.

- **app interface: a Pocket ID tile for `sso: proxy` apps.** Pocket ID's apps
  page lists clients, and apps behind oauth2-proxy share its one client, so
  they weren't there (the console included). Each now gets a client of its
  own, `<name>-tile`, that is only a link: no secret, its callback the app's
  own. `proxy.tile` names it, says who sees it (default `homelab-admins`), or
  turns it off. The console's is "balsa console".

## v0.10.3

Requests you can count.

- **console: a pulse per request.** A quiet beam fires one pulse per
  request; as they come faster the pulses run together into a stream of
  dots that speeds up with the traffic. Console image 0.2.3.

## v0.10.2

Every address in one place.

- **console: one row of gates.** Every LoadBalancer address, ingress or not,
  is a gate on the hub's back edges, lined up toward the router, with its
  label beside it; the hub grows with the number of addresses. Ingress gates
  are wired to Traefik in the middle; the others go straight to their app's
  pods. Console image 0.2.2.

## v0.10.1

The grid draws addresses as gates.

- **console: ingress gates.** Each ingress address is a gate on the hub, and
  beams start at the gate the traffic comes in by: the router's forwards land
  on the internet's gate, which feeds the public sites; the LAN gate feeds
  the LAN-only ones. Other LoadBalancers are gates too. Console image 0.2.1.

## v0.10.0

The console opens router port forwards.

- **console: port forwards.** With `BALSA_ROUTER_FORWARDS_PATH`, the console
  opens and removes router port forwards through pull requests: from the
  router on the grid, or with an app in the forge (each LoadBalancer port can
  be forwarded from the internet). One object per file, its settings copied
  from an existing forward. Console image 0.2.0.

## v0.9.0

The console: see the cluster live, and provision apps through pull requests.

- **console** (new, off by default): a live isometric view of the cluster
  that provisions and reconfigures tenant apps (ports, MetalLB
  LoadBalancers, ingress, sign-in, databases, volumes) by opening pull
  requests against the tenant repo, as a GitHub App or with a token.
  Deployed through the app interface; read-only RBAC without Secrets. The
  grid shows each pod's containers, memory and CPU against their limits,
  live request rates through the ingress, and the router's port forwards
  when an operator keeps them in the cluster. See `components/console/`.
- **app chart: `ports` and `loadBalancer`**: more container ports on the
  Service, and a MetalLB LoadBalancer Service for non-HTTP traffic, with a
  fixed address and pool if you like.
- **app chart: `serviceAccount`**: run the pods as a ServiceAccount the chart
  creates in the app's namespace.
- **bootstrap: Applications carry `balsa/component`**, the catalog component
  they belong to.

## v0.8.3

Agents get the same managed k3s settings as servers.

- **modules/k3s-patroni: `k3s_agent_config`, the agents' counterpart of
  `k3s_server_config`.** It's written to
  `/etc/rancher/k3s/config.yaml.d/50-balsa.yaml` (`k3s_agent_config_file`) on
  every agent, new ones included. When it changes, the role restarts
  k3s-agent on one agent at a time and waits for the node to be Ready. Empty
  (the default), the file is removed. Settings every node should share, such
  as kubelet image garbage collection, go in both:
  `kubelet-arg: [image-gc-high-threshold=70, image-gc-low-threshold=60]`
  starts deleting unused images at 70% disk instead of 85%. (This entry first
  suggested `image-maximum-gc-age=168h`, which isn't a kubelet flag: k3s
  won't start with it. Only real kubelet flags go in `kubelet-arg`.)

## v0.8.2

k3s servers come back by themselves after their datastore was down.

- **k3s-patroni: k3s servers wait for the datastore, and a hung start is
  restarted.** A server that starts while its datastore is down retries for
  about 7 minutes, then logs "Shutdown request received" and hangs without
  exiting. The stock unit (`TimeoutStartSec=0`) waits on it forever, so after
  a power cut most servers needed a manual `systemctl restart k3s`. The `k3s`
  role now adds a drop-in, `/etc/systemd/system/k3s.service.d/balsa.conf`,
  with two settings:
  - `ExecStartPre=/usr/local/bin/k3s-wait-datastore`, which waits until a db
    host accepts connections. It waits for at most
    `k3s_datastore_wait_seconds` (300), then starts k3s anyway.
  - `TimeoutStartSec=15min` (`k3s_start_timeout`). A start that never
    finishes is killed and started again (`Restart=always`); running
    containers survive (`KillMode=process`).

  The hosts come from `db_group` (`patroni_address`, `pg_port`), or from
  `k3s_datastore_wait_targets`. Applying it only reloads systemd. To roll it
  out on its own: `--tags k3s_start_guards`.

## v0.8.1

Settings that reach running k3s servers, and repo credentials every Argo CD
project can use.

- **modules/k3s-patroni: `k3s_server_config`, a k3s config drop-in the role
  keeps on every server.** The server flags are fixed at install, and the
  unit that holds them also holds the token and the datastore endpoint, so
  the role only checks them. `k3s_server_config` is written to
  `/etc/rancher/k3s/config.yaml.d/50-balsa.yaml` (`k3s_server_config_file`)
  on every server, new ones included. When it changes, the role restarts k3s
  on one server at a time and waits for the node to be Ready. List settings
  add to the unit's flags, for example another API VIP in the certificate
  (`tls-san`) while servers move to a new subnet. Empty (the default), the
  file is removed.
- **external-secrets: `global: true` on an `argocdRepositories` entry.** A
  credential belongs to one Argo CD project (balsa's by default), so an
  Application in another project couldn't read that repo ("failed to get git
  client"). With `global: true` the credential has no project, and each
  project's `sourceRepos` still decides which repos it may use.

## v0.8.0

kube-vip can serve two API VIPs at once, for moving the servers to another
subnet.

- **kube-vip: a second VIP and node affinity, for moving the servers to
  another subnet.** An ARP VIP only works from a server in its own subnet.
  `affinity` limits the VIP's pods to some of the servers, and each
  `extraInstances` entry serves another VIP from the same release, with its
  own DaemonSet and Lease. Together they serve the old and the new VIP while
  the servers move one at a time (see the component README). With neither
  set, the output is unchanged.

## v0.7.3

Prometheus stops keeping histogram buckets nothing reads.

- **monitoring: the apiserver job drops the buckets of 12 unused
  histograms.** `apiserver_request_duration_seconds`, kine's
  `etcd_request_duration_seconds`, the watch, list, cache, size and admission
  histograms, and `kine_sql_time_seconds`. No rule or dashboard in the chart
  reads their buckets. On a 5-server k3s cluster they were about 180k of the
  job's 224k samples per scrape, with steady series churn, and kept a 2 GiB
  Prometheus at its memory limit. `_sum` and `_count` stay, and so do the
  histograms the rules use (`apiserver_request_sli_duration_seconds`,
  `apiserver_request_total`). The chart's default rules for this job are kept.

## v0.7.2

The datastore comes back by itself after a power cut.

- **k3s-patroni: etcd waits for the network at boot, and retries.** When
  every db host boots at once, etcd could start before its host had an
  address, fail to bind its peer port ("cannot assign requested address") and
  stay down: the stock unit only restarts after a crash. With no etcd, Patroni
  never started PostgreSQL, and the k3s servers sat without a datastore until
  someone started etcd by hand. `postgres_ha` now adds a drop-in,
  `/etc/systemd/system/etcd.service.d/balsa.conf`:
  `After=network-online.target`, `Restart=on-failure`, `RestartSec=5s`, no
  start limit. Applying it reloads systemd; etcd isn't restarted.
- **k3s-patroni: openipmi is masked on hosts without a BMC.** Images that ship
  `ipmitool` pull in openipmi, whose init script fails at every boot on a
  Raspberry Pi or a VM, firing `NodeSystemdServiceFailed` after each reboot.
  `db_monitoring` masks it where the firmware lists no IPMI device (SMBIOS
  type 38) and clears its failed state.

## v0.7.1

Prometheus stops storing the k3s API server's metrics twice.

- **monitoring: the kubelet job drops `apiserver_*`, `etcd_*` and `kine_*`.**
  On a k3s server the kubelet's `/metrics` is the k3s process's, so it
  carried the embedded API server's and datastore's metrics a second time
  (the apiserver job has them). On a 5-server cluster that was about 45% of
  Prometheus's series and of its disk writes, and kept a 2 GiB Prometheus
  close to its memory limit. Dashboards and alerts read these from
  `job="apiserver"`, which keeps them.

## v0.7.0

Least privilege by default: Grafana, SSH on the k3s nodes, the Longhorn UI.

- **monitoring: Grafana can no longer read every Secret in the cluster.**
  The chart's ClusterRole gave its service account `get/list/watch` on all
  Secrets and ConfigMaps, because the dashboard and datasource sidecars can
  load from Secrets too; Grafana is usually internet-facing. The sidecars now
  watch ConfigMaps only (`sidecar.*.resource: configmap`), and the chart's
  RBAC is replaced by ClusterRole/ClusterRoleBinding
  `grafana-sidecar-configmaps` (ConfigMaps only). The chart's old role and
  binding are pruned. A dashboard or datasource shipped as a Secret stops
  loading: make it a ConfigMap.
- **modules/k3s-patroni: `node_base` hardens sshd on the k3s nodes**
  (`node_ssh_hardening`, default `true`): a drop-in
  `/etc/ssh/sshd_config.d/00-hardening.conf` with `PasswordAuthentication
  no`, `KbdInteractiveAuthentication no`, `PermitRootLogin no` and
  `X11Forwarding no`, validated with `sshd -t` and followed by a reload. It
  sorts before cloud-init's `50-cloud-init.conf`, which turns password logins
  on in many cloud and Pi images. Make sure your admin user logs in by key
  first.
- **longhorn: only the ingress controller can reach the Longhorn UI pods.**
  The UI has no login and can delete volumes; the sign-in and `lan-only`
  only guard the Ingress, so any pod in the cluster could call the UI's API
  directly. NetworkPolicy `longhorn-ui-ingress-only` (`ui.networkPolicy`,
  default on) admits only k3s's Traefik on 8000; set `ui.networkPolicy.from`
  for another ingress controller. Longhorn's chart adds a similar policy
  only when its own Ingress is enabled, which balsa's isn't.

## v0.6.0

Hosts can apply their own config from git, and the k3s + Patroni roles report drift accurately.

- **modules/k3s-patroni: the k3s and operator role tasks report a change only
  when they make one.** They compare the role's attributes and test the
  password with a login over TCP to localhost before running `ALTER ROLE`,
  and they now run under `--check` too (reporting drift without changing
  anything). A clean `datastore.yml` run reports `changed=0`.
- **modules/k3s-patroni: `k3s_datastore_password` is optional.** Without it
  the k3s role task is skipped, so a host never needs that password once the
  role exists.
- **modules/k3s-patroni: hosts can apply their own config from git**
  (`host-pull.yml`, role `host_pull`). A timer on each host fetches the
  config repo and balsa at the pinned version, and runs the listed playbooks
  against that host in `check` or `apply` mode, with no Kubernetes involved.
  Results go to node_exporter (`balsa_pull_*`). `balsa-pull status` and
  `balsa-pull apply <playbook>` work by hand.
- **monitoring: `BalsaPullDrift`, `BalsaPullFailing`, `BalsaPullStale`** in
  the k3s datastore rules, for hosts running `host_pull`.

## v0.5.0

Lighter standbys and backups for app databases, in the k3s + Patroni module.

- **modules/k3s-patroni: pg_hba allows replication logins from localhost.**
  On a standby, Patroni reads the timeline for every REST API status request
  over a replication connection to `localhost`, which pg_hba refused. With
  a load balancer health-checking each member once a second, the standbys
  logged a traceback and two PostgreSQL FATALs several times a second (about
  10 MB a minute of journal and syslog writes on each SD card). Apply with
  the `datastore.yml` playbook, then `patronictl reload <scope>`; no restart.
- **modules/k3s-patroni: the nightly backup dumps the app databases too**
  (`backup_app_databases`, default `true`): every database except
  `postgres`, the templates and the k3s one, each as
  `<db>-<timestamp>.pgdump` under `backup_prefix`, kept `backup_keep` deep.
  Pruning now matches whole file names. A new gauge,
  `k3s_datastore_backup_database_size_bytes{database}`, has each dump's size.
  Apply with the `datastore.yml` playbook.

## v0.4.0

`lan-only` is now treated as a second layer, never the only protection.

- **vault: the UI and API get the oauth2-proxy sign-in** when the
  oauth2-proxy component is on (`ui.forwardAuth`, default `auto`; `true` or
  `false` to force it). `lan-only` trusts the source address Traefik sees,
  and a router that source-NATs forwarded connections makes every internet
  client look like its own LAN address, which the allowlist admits. The
  vault CLI can't pass the sign-in; the README shows the port-forward.
- **oauth2-proxy: `vault.<domain>` is in the default `/oauth2` hosts**, and
  those routes carry `lan-only`, like the UIs they serve.
- **app chart: `exposure: lan` with `sso: proxy`** puts `lan-only` on the
  app's `/oauth2` route too.
- **traefik README:** why `lan-only` alone isn't enough, and how to tell
  whether your router is rewriting source addresses.
- **modules/k3s-patroni:** the rolling etcd restart (v0.3.0) waited on
  `etcdctl endpoint health`, which reports every member unhealthy once etcd
  auth is on ("user name is empty"), so each host's wait timed out and the run
  failed. It waits on etcd's `/health` endpoint instead, which needs no
  credentials and is true only with a leader and no alarm.

## v0.3.0

Defaults for small nodes, and fixes to the k3s + Patroni module.

- **longhorn: StorageClass `longhorn-single`** (1 replica, `dataLocality:
  best-effort`), which the monitoring and vault components already used but
  balsa never created. On by default (`singleReplicaClass`); to adopt an
  existing class its spec must match, since StorageClasses can't change in
  place.
- **longhorn: `diskProfile: flash`** applies the SD-card/USB settings the
  README listed (`engine-replica-timeout` 30 s, rebuilds and engine upgrades
  one at a time per node, orphaned replica data cleaned up). `settings`
  overrides them.
- **kured: the `K3sDatastore*` alerts are in the default filter**, so no node
  reboots while the k3s datastore is degraded. They never fire without the
  datastore, so there's nothing to add by hand any more.
- **modules/k3s-patroni:**
  - `postgres_ha` sets `start.conf` to `manual`. `systemctl disable` alone
    didn't hold: Debian's generator re-enabled the stock
    `postgresql@<version>-main` unit at every boot, which would start
    PostgreSQL outside Patroni after a reboot. It also clears the unit's
    failed state left by a takeover.
  - `postgres_ha` restarts etcd for a configuration change one host at a
    time, waiting for each to be healthy. Before, all members restarted at
    once.
  - `db_monitoring` turns smartd off on hosts with no SMART devices (SD
    cards), where it sat failed and fired `NodeSystemdServiceFailed`.
  - `k3s`: the server flag check no longer expects `server` among the
    unit's quoted arguments. The install script writes it unquoted, so the
    check failed on every server, including ones the role installed.
- **tools/vault-token and tools/vault-put:** a short-lived token for the
  vault component's `ops` role, and writing secrets without the values
  touching shell history, the screen or a command line.
- **docs/small-nodes.md:** running on Raspberry Pis and flash storage, in one
  place.

## v0.2.3

- **monitoring: alerts to ntfy list at most 5 alerts per message**
  (`max_alerts: 5` on both ntfy receivers). ntfy rejects a templated message
  over 4096 bytes (HTTP 400, error 40041, "message or title is too large
  after replacing template"), which is about nine alerts. Alertmanager then
  retried that group every `group_interval` and never delivered it
  (`AlertmanagerFailedToSendAlerts`). The whole group is still in the
  Alertmanager UI.

## v0.2.2

- **`tools/render compare` no longer skips the Application diff when a
  source can't be rendered** (for example a private repo with no `--repo`
  mapping). It compares the spec and the sources directly instead: identical
  on both sides reports `UNRENDERED` (exit 0), anything different `DIFFERS`
  (exit 1). Before, it printed `ERROR` and checked nothing for that app.
  `tests/compare` covers both cases.
- The tenants `templatePatch`'s comment no longer has the tenant repo's URL
  substituted into it.

## v0.2.1

- **App files can set `annotations` and `labels`** on their Application (for
  example `argocd.argoproj.io/sync-wave`). Labels are merged with the
  ApplicationSet's own.
- **`namespace: null`** for an app with no destination namespace (only
  cluster-wide objects), and **`null` in `syncPolicy`** removes one of the
  defaults (`retry: null`, `syncOptions: null` for client-side apply). Both
  worked in v0.2.0 through Argo CD's merge; now they're documented and tested.
- **`tools/to-app-file`**: turns a plain Application into an app file that
  generates the same Application, for moving existing apps onto app files.
  `docs/adding-an-app.md` has the procedure (proven on a live cluster: the
  ApplicationSet adopts the Application in place).
- `tests/tenants` checks annotations, labels and null removal, and round-trips
  every bring-your-own example through `tools/to-app-file`.

## v0.2.0

- **Apps that bring their own chart or manifests.** An app file in a tenant
  repo can now point at what it deploys instead of using the app interface:
  - `chart`: a Helm chart from a chart repository or OCI registry, with
    `values` inline and/or `valueFiles` from the tenant repo;
  - `manifests`: a directory in the tenant repo (plain YAML, a kustomization
    or a local chart);
  - `source` / `sources`: Argo CD sources as is.

  Any app file may also set `namespace`, `ignoreDifferences` and `syncPolicy`.
  The app interface stays as it was, for new and simple apps. Docs:
  `docs/adding-an-app.md`.
- `tenants`: `project.extraSourceRepos` for the restricted project.
- `tests/tenants`: renders every example app file the way Argo CD's
  ApplicationSet controller does (Go template + Sprig, `missingkey=error`,
  the patch merged over the template) and then renders the result.

Upgrading from v0.1.x: existing app files are interface apps and render as
before. The tenants ApplicationSets gain a `templatePatch`.

## v0.1.1

- **The root's settings no longer reach balsa charts.** `root` and
  `renderRoot` are dropped from the `.Values.balsa` that every balsa chart
  receives, along with `components`. Before, changing the root (for example
  adding `root.extraSources`) changed the values of every balsa-chart
  Application, even though no chart reads those keys.

  Upgrading from v0.1.0 changes each balsa-chart Application's
  `valuesObject` (the `balsa.root` and `balsa.renderRoot` keys go away), but
  not one object they deploy. `tools/render compare` reports `SAME`.

## v0.1.0

The first release: the bootstrap chart, 20 components, the tenant app
interface, the k3s + Patroni module, `bootstrap.sh` and `tools/render`. See the
[release notes](https://github.com/imaustink/balsa/releases/tag/v0.1.0).
