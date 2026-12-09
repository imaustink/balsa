# console

balsa console: a live, isometric view of the cluster, and a way to change it
that stays GitOps. Optional (`enabled: false` by default).

![The grid](screenshots/grid.png)

- **Grid**: a floor plan. The network the nodes are on is one plate, the
  router on its back corner, its name, VLAN and zone along its front edge
  (when the router's firewall is in the cluster; see
  [the firewall](#the-firewall)). Nodes stand on it in a grid, one to a
  cell, each a 2U server: its name and hardware, drive bays, a power light
  (amber when cordoned, red when not ready) and its update light on the
  front, its OS and CPU and memory meters on its side. Every pod on top
  of a node is a tower, colored by app. A tower's height is its
  memory, banded by container; a dashed cage above it reaches its memory
  limit, and a strip on its side fills up to its CPU limit (or requests).
  Per-node agents (DaemonSets) are low gray tiles, so a drained node reads
  as empty. The cells nearest the router are the yard: each site (an
  Ingress host) and the Service it sends to stand there in rows, and the
  yard grows a row of cells at a time to hold them. Every address traffic
  comes in by (each LoadBalancer IP) is a gate in the plate's back walls,
  beside the router: the internet's ingress first, then the LAN's, then
  the other LoadBalancers. Wires run along the floor, square to the plan,
  from each gate to its sites, on to their Services, then under the nodes
  to the pods, the way a request goes; public sites from the internet's
  gate and LAN-only ones from the LAN's. They're faint until you hover or
  pick something, which lights its whole way in. Requests run along them
  (Traefik's metrics): a pulse per request when they're few, a stream of
  dots that speeds up with the traffic when they're many. The router lists
  only its port forwards that are off, failing or leave the cluster, if an
  operator keeps them in the cluster (see [the router](#the-router)); hover
  it for all of them. The DNS
  records the cluster keeps (external-dns's `DNSEndpoint`s, with the
  [external-dns](../external-dns/) component) stand where they lead: the
  ones the internet uses (the home's address, the CNAMEs to it, names
  somewhere else) above the router, each CNAME wired to the A record it
  points at; the ones for a LoadBalancer's LAN address on that gate, inside
  the network, marked LAN only, since only the LAN can follow them. Hover
  one for its whole way in. The k3s datastore's hosts stand on the plate as
  servers when they're on the nodes' network (see [the datastore](#the-datastore)).
  What's outside the network (the services controllers talk to, backup
  buckets) stands in a row along the plate's left wall; open pull requests
  float beside its right wall as holograms. Failing pods flash red.
- **Apps**: every namespace, with its Argo CD sync and health, endpoints,
  pods and usage. Click one for details: Applications, hostnames, LAN
  addresses and the router port forwards they need, pods, volumes, its app
  file.
- **Forge**: provision or reconfigure a tenant app by putting it together on
  a grid. Drag an App onto it (or start from a preset), then drag
  components from the palette onto what they belong to: a website, and a
  sign-in on the website; ports, and a MetalLB load balancer that ports go
  on (a free address picked from the pool); a router forward on a
  load-balanced port; Postgres, volumes, variables, secrets, a health check,
  resources. While you drag, only the components that can take it light up.
  The **+** on each component lists what it can take, and clicking a palette
  item adds it where it fits. Each new component asks for its settings;
  click one to change or remove it. A blueprint, the YAML and the diff are
  a click away. See [the forge](#the-forge).
- **DNS** (with the [blocky](../blocky/) component): the LAN's DNS. Local
  records, each with what Blocky answers right now and what the internet
  does; split horizon for every hostname the cluster serves (answer the LAN
  with the ingress's own address, spot LAN-only names that public DNS still
  publishes); and conditional forwarding. See [DNS](#dns).
- **Firewall** (if an operator keeps the router's firewall in the cluster):
  zones and their networks, a matrix of which zone reaches which, the
  policies behind each cell, a check for one connection ("can this laptop
  reach the bastion on 22?"), and policies of the console's own. See
  [the firewall](#the-firewall).
- **Network** (if an operator keeps the LAN's devices in the cluster):
  the internet link, each switch, access point and gateway with its
  firmware, ports, PoE draw and clients, and which client is which node.
  See [the network](#the-network).
- **Staged**: the pull requests it opened.

It reads the cluster every 4 seconds while someone has it open, and not at
all once nobody has asked for 2 minutes (`--idle`): each read lists every
pod, service, event and Argo CD Application, which on small nodes costs the
console and the API servers a steady few hundred millicores. The first page
load after a quiet spell reads before it answers, so it's never stale.

Every site (Ingress host) is fetched now and then, and its window on the
grid says whether it answered and how fast. See [site checks](#site-checks).

It doesn't change the cluster itself unless you let it act on nodes (see
[nodes](#nodes)): its RBAC is read-only and excludes Secrets. Every change
is a pull request against your tenant repo's `apps/`
folder (one file per app, [adding an app](../../docs/adding-an-app.md)).
Merge it and Argo CD deploys it. Editing an existing app changes only what you
changed: comments and keys the form doesn't know about are kept.

| App | Source | Namespace |
|---|---|---|
| `console` | [charts/app](../../charts/app/), balsa's app interface | `balsa-console` |

It's deployed like a tenant app: the catalog entry
([console.yaml](../../charts/bootstrap/catalog/console.yaml)) is an app file.
The one thing a tenant app couldn't do is its read-only ClusterRole, in
`extraObjects`.

Requires argocd, external-secrets and pocket-id.

## Enable it

1. Credentials that may push branches and open pull requests on the tenant
   repo. Either:

   - **A GitHub App** (better: nothing tied to a person, and short-lived
     tokens). Create one (Settings → Developer settings → GitHub Apps → New;
     no webhook, no callback URL) with these repository permissions:
     **Contents** read and write, **Pull requests** read and write. Install
     it on the tenant repo only, generate a private key, and store both:

     ```sh
     vault kv put secret/console/github GITHUB_APP_ID=123456 \
       GITHUB_APP_PRIVATE_KEY=@my-console.private-key.pem
     ```

     The console asks for an installation token every hour, for the tenant
     repo alone with only those two permissions, whatever else the
     installation can reach. Its pull requests come from `<app name>[bot]`.

   - **A token**: a fine-grained personal access token, on that repo only,
     with **Contents** and **Pull requests** read and write.

     ```sh
     vault kv put secret/console/github GITHUB_TOKEN=github_pat_...
     ```

2. Turn it on:

   ```yaml
   # cluster config
   components:
     console:
       enabled: true
   ```

It serves `https://console.<domain>`, LAN-only. It signs people in itself,
with Pocket ID: only members of `homelab-admins` (set `oidc.groups` to
change it), and it's on Pocket ID's apps page as "balsa console". The
signed-in user is named in each pull request; their initials, top right,
sign them out.

## Sign-in

The console checks every request itself, so it doesn't matter how a request
reached it. A session is an encrypted cookie, good for 8 hours; its key comes
from the client secret, so a new client secret signs everyone out. Groups
come from Pocket ID at sign-in: someone added to or removed from a group gets
it at their next sign-in.

To let everyone in `homelab-admins` look but only some stage changes, put
those in a group of their own and name it:

```yaml
          env:
            BALSA_WRITE_GROUPS: console-writers   # comma separated
```

The rest see it read-only, and the API refuses them too.

| Variable | Default | |
|---|---|---|
| `BALSA_AUTH` | `oidc` if `OIDC_ISSUER` is set, else `none` | `oidc`; `proxy` to trust oauth2-proxy's `X-Auth-Request-*` headers (only when nothing can reach the console but through the proxy); `none` for nobody signed in |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | from the Pocket ID client (`sso: oidc`) | |
| `BALSA_URL` | `https://console.<domain>` | the console's own URL, for the callback (`<url>/auth/callback`) |
| `BALSA_SESSION_KEY` | derived from the client secret | the session cookie's key |
| `BALSA_WRITE_GROUPS` | none: everyone signed in | groups that may stage changes |

## Settings

The console's values are an [app file](../../docs/adding-an-app.md); change
any of it under `components.console.apps.console.values`:

```yaml
components:
  console:
    enabled: true
    apps:
      console:
        values:
          image: ghcr.io/imaustink/balsa-console:edge
          host: cluster            # https://cluster.<domain>
          secretEnv: []            # read-only: no credentials, no pull requests
          env:
            GITHUB_API_URL: https://github.example.com/api/v3   # GitHub Enterprise Server
```

By default it opens pull requests on the tenants component's first repo
(`apps/` in the config repo unless you set `repos` there). Its environment:

| Variable | Default | |
|---|---|---|
| `BALSA_REPO_URL` | the first tenant repo's `repoURL` | the repo it reads and opens pull requests on |
| `BALSA_REPO_BRANCH` | its `targetRevision` | the base branch |
| `BALSA_APPS_PATH` | its `path` | the folder of app files |
| `BALSA_DOMAIN` | `domain` | |
| `BALSA_ARGOCD_NAMESPACE` | `argocd.namespace` | where it reads Applications from |
| `BALSA_ARGOCD_URL` | `https://argocd.<domain>` | for links |
| `BALSA_LAN_CIDRS` | `network.lanCIDRs` | |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | from `console/github` | a GitHub App: its App ID (or Client ID) and private key (PEM) |
| `GITHUB_APP_INSTALLATION_ID` | found from the repo | |
| `GITHUB_TOKEN` | from `console/github` | a token instead of an App. Neither: read-only |
| `GITHUB_API_URL` | from the repo URL | GitHub Enterprise Server's API |
| `BALSA_ROUTER_FORWARDS` | none | the router's port forwards, as `group/version/resource` (see [the router](#the-router)) |
| `BALSA_ROUTER` | none | the router itself, the same way |
| `BALSA_ROUTER_FORWARDS_PATH` | none | a folder in the config repo for the port forwards the console writes (see [the router](#the-router)) |
| `BALSA_ROUTER_POLICIES` | none | the router's firewall policies, as `group/version/resource` (see [the firewall](#the-firewall)) |
| `BALSA_ROUTER_ZONES`, `BALSA_ROUTER_NETWORKS` | none | its zones and networks, the same way |
| `BALSA_DNS_SERVER` | Blocky's Service, with the blocky component | the LAN's DNS server, `host:port`, for live answers (see [DNS](#dns)) |
| `BALSA_DNS_PUBLIC` | `1.1.1.1` | a public resolver, for what the internet sees; `none` not to ask |
| `BALSA_DNS_FILE` | `<config.path>/blocky/values.yaml`, with the blocky component | Blocky's values file in the config repo, which the DNS page edits |
| `BALSA_BACKUP_BUCKET`, `BALSA_BACKUP_ENDPOINT` | `backups.s3` | the backup bucket and its endpoint, for drawing where backups go (see [backups](#backups)) |
| `BALSA_TRAEFIK_METRICS` | each Traefik pod's `metrics` port | Traefik's Prometheus endpoints, comma separated (for running it outside the cluster) |
| `BALSA_KURED_METRICS` | each kured pod's `metrics` port | kured's, the same way: which nodes wait for a reboot |
| `BALSA_UPGRADES_FILE` | `<config.path>/k3s-config/values.yaml`, with the system-upgrade-controller component | k3s-config's values file, whose `nodesOs.run` a rolling OS upgrade bumps (see [nodes](#nodes)) |
| `BALSA_ACTIONS` | `components.console.actions` | what it may do to the cluster straight away: `nodes`, `power`, `network`. Empty: nothing |
| `BALSA_HOST_NAMESPACE`, `BALSA_HOST_IMAGE` | `kube-system`, `ubuntu:24.04` | where a reboot, shutdown or Wake-on-LAN Job runs, and the reboot's image (needs `nsenter`) |
| `BALSA_NETWORK_DEVICES` | `components.console.network.devices` | the LAN's devices, as `group/version/resource` (see [the network](#the-network)) |
| `BALSA_NETWORK_DEVICES_PATH` | `components.console.network.devicesPath` | a folder in the config repo holding those device objects, for firmware updates by pull request (see [firmware updates through git](#firmware-updates-through-git)) |
| `BALSA_POWER` | `components.console.power`, as JSON | how nodes are powered, when the network can't tell (see [power](#power)) |
| `BALSA_SELF_IMAGE` | the console's image, with `power` actions | the image a Wake-on-LAN Job runs. Empty: no Wake-on-LAN |
| `BALSA_DATASTORE` | `postgres/postgres-gateway`, with the k3s-patroni component | the ConfigMap, `namespace/name`, of the k3s-patroni gateway, whose HAProxy config lists the datastore's hosts (see [the datastore](#the-datastore)) |
| `BALSA_SITE_CHECKS`, `BALSA_SITE_CHECK_INTERVAL` | `on`, `60s` | fetch each site (`off` not to), and how often (see [site checks](#site-checks)) |

## The forge

![The forge](screenshots/forge.png)

An app file is one app, so the grid holds one App, and everything else
hangs off it or off a component that makes sense to carry it:

| Component | Goes on | How many | In the app file |
|---|---|---|---|
| App | the empty grid | one | `name`, `image`, `port`, `replicas` |
| Website | App | one | `host` or `hostname`, `exposure` |
| Sign-in | Website | one | `sso`, `oidc` |
| Port | App, or Load balancer (then it's on it) | any | `ports` (`loadBalancer.ports`) |
| Load balancer | App | one | `loadBalancer` |
| Internet forward | a Port on the load balancer | one each | a router port forward file (see [the router](#port-forwards-from-the-console)) |
| Postgres | App | one | `database` |
| Volume | App | any | `volumes` |
| Backup | Postgres, or a Volume | one each | `database.backup`; `volumes.<name>.backup` |
| Variables | App | one, holding them all | `env` |
| Secret | App | any | `secretEnv` |
| Health check | App | one | `health.path` |
| Resources | App | one | `resources` |

Ways to add one: drag it from the palette onto a component that lights
up; click **+** on a component and pick from what it takes (the rest are
listed, greyed, with why not); or click it in the palette, which adds it
where it fits, or lights up the places it could go if there are several.
Every new component opens a prompt for its settings, and is added only when
you confirm it. Click a component to change it, or remove it and what
hangs off it. A badge on a component counts what's wrong with it.

The tree is drawn from the file, so editing an existing app shows what it
has, and changes only what you change: comments and keys the forge doesn't
know about are kept. "Edit raw YAML", in the YAML view, is there for the
rest.

## The router

If an operator manages your router through the cluster, the grid shows the
router's port forwards and beams each to where it lands: an ingress gate, a
LoadBalancer's gate, a node. Point the console at the resource and let it read it
(get and list; the console's ClusterRole doesn't cover it):

```yaml
components:
  console:
    apps:
      console:
        values:
          env:
            BALSA_ROUTER_FORWARDS: example.com/v1alpha1/portforwards
            BALSA_ROUTER: example.com/v1alpha1/routers    # optional
```

Each forward should have `spec.name`, `spec.protocol`, `spec.wanPort`,
`spec.forwardIP`, `spec.forwardPort` (if it differs) and `spec.enabled`, and a
`Ready` condition. The router's `spec.url` and `status.version` are shown when
it has them.

### Port forwards from the console

Give the console a folder for forwards in the config repo, one the operator's
objects are synced from, and it can open them too:

```yaml
            BALSA_ROUTER_FORWARDS_PATH: router/forwards
```

- Click the router on the grid: its forwards, a form for a new one (to a
  LoadBalancer, a node, or any LAN address), and a remove button on the ones
  the console wrote.
- In the forge, each port on an app's LoadBalancer can be forwarded from the
  internet, in the same pull request as the app. Decommissioning an app
  removes its forwards.

Each forward is a file, `<folder>/portforward-<name>.yaml`, holding one
object. Settings other than the port and target (which router, which WAN
interface, ...) are copied from an existing forward, so there must be one. If
the objects have a `deletionPolicy`, the console's are `Delete`: removing
the file closes the port. The console can't write anything else in that
folder, and it never touches forwards kept in other files.

### The firewall

![The firewall](screenshots/firewall.png)

If the same operator keeps the router's zone-based firewall in the cluster
(unifi-operator's `FirewallPolicy`, `FirewallZone` and `Network`, say), point
the console at them and let it read them:

```yaml
            BALSA_ROUTER_POLICIES: example.com/v1alpha1/firewallpolicies
            BALSA_ROUTER_ZONES: example.com/v1alpha1/firewallzones        # optional
            BALSA_ROUTER_NETWORKS: example.com/v1alpha1/networks          # optional
```

A policy should have `spec.action` (`ALLOW`, `BLOCK`, `REJECT`),
`spec.protocol`, `spec.enabled`, `spec.source` and `spec.destination` (each a
`zone`, and optionally `ips`, `port`, `invertIPs`, `invertPorts`), and a
`Ready` condition. A zone has `spec.name` and `spec.networks` (network names);
a network has `spec.name`, `spec.subnet` and `spec.vlan`. Networks place an
address in its zone, for the connection check.

The Firewall page shows a matrix of zones, from each row to each column: the
policies there (allow in green, block in red), or, where there are none,
UniFi's built-in rule as far as it's well known (custom zones are cut off from
the other internal zones, the internet can't start connections inward,
internal zones reach the internet). Those defaults aren't objects the operator
reads, so they're marked `≈`.

With `BALSA_ROUTER_FORWARDS_PATH` set, it adds policies too, by pull request,
in the same folder as the forwards: `<folder>/firewall-<name>.yaml`, one
object each. As with forwards, the settings other than the rule itself (the
controller, the mode) are copied from an existing policy, so there must be
one, and the console's are `deletionPolicy: Delete`. It turns its own
policies on and off, changes and removes them; policies kept in other files
are shown, never touched. UniFi numbers custom policies in the order they're
created and its API can't reorder them, so when an ALLOW and a BLOCK both
match a connection, the check says so rather than guessing.

## The network

If an operator keeps the LAN's devices in the cluster
([unifi-operator](https://github.com/imaustink/unifi-operator)'s `Device`,
say), name the resource and the console reads it (the catalog grants get,
list and watch on it):

```yaml
components:
  console:
    network:
      devices: unifi.imaustink.github.io/v1alpha1/devices
```

The console reads each device's `status.observed`: `state`, `model` (or
`modelName`), `type`, `version`, `upgradable`, `upgradeTo`, `ip`, `uptime`,
`ports` (each with `idx`, `name`, `up`, `speed`, `poe: {mode, powerW}` and
wired `clients`) and, on an access point, wireless `clients` (`mac`, `ip`,
`name`, `essid`, `signal`, `rxBytes`, `txBytes`). With `BALSA_ROUTER` set
(see [the router](#the-router)), the router object's `status.site` gives the
internet link (`wan: {up, ip, isp, latencyMs, downloadBps, uploadBps,
uptime, availability}`), client counts, and the ways in from away
(`remoteAccess`, see [from away](#from-away)). Only devices with an object are
shown: unifi-operator's `unifi-export` writes one for every adopted device.

A client whose address is a node's is that node: its row says so, and the
node's panel says which switch port it's on.

With `network` in `components.console.actions`, people who may stage
changes can restart a device, upgrade its firmware (when there's an upgrade
waiting) and power cycle a PoE port. Each is a request, not a change: the
console sets an annotation on the device object (`<group>/restart`,
`<group>/upgrade`, `<group>/power-cycle-port.<port>`, with the time asked as
its value), and the operator carries it out once and reports how it went in
`status.actions`, which the console shows. The catalog adds `patch` on the
devices to the console's ClusterRole for that.

### Firmware updates through git

The annotation is a one-off: nothing in git says which firmware a device
should run. The GitOps way is a field the operator reconciles
(unifi-operator 0.9.0's `spec.firmware.version`, a version or `latest`), set
in the config repo like any other change. Tell the console which folder the
device objects are synced from:

```yaml
components:
  console:
    network:
      devices: unifi.imaustink.github.io/v1alpha1/devices
      devicesPath: unifi/devices     # BALSA_NETWORK_DEVICES_PATH
```

It reads the YAML files directly in that folder (any number of objects to a
file: unifi-export's multi-document `050-devices.yaml` works as it is). It
can be the folder the console writes [router objects](#the-router) to
(`BALSA_ROUTER_FORWARDS_PATH`): then only the files with a `Device` in them
are device files, and the forwards and policies keep their own rules. On
the Network page a device with a firmware upgrade waiting gets an
**Update** button; **Update all** covers every such device at once.

- **What a pull request changes.** One line pair per device:
  `spec.firmware.version: "<the offered version>"` on its `Device` document
  (matched by `metadata.name`, and `metadata.namespace` when the document
  has one). Comments, order, the other documents and the rest of the file
  stay as they were. Several devices in one file make one change to it.
- **What happens then.** Once it's merged and Argo CD syncs it, the
  operator installs that version, once, and only if the controller offers
  it (it never downgrades). The device shows the pull request as staged
  while it's open, then `Firmware in git: <version>` with the operator's
  `Firmware` condition (upgrading, up to date, or why not: a version the
  controller doesn't offer, an upgrade that failed).
- **What the console may write there.** The server checks every proposal
  that touches the folder against the file as it is: the same documents,
  in the same order, equal but for `spec.firmware` on `Device` documents,
  and that a `{version}` (a version or `latest`). Anything else is refused,
  as are new and deleted files there. The console never holds a UniFi
  credential.
- **The fallback.** A device whose object isn't in the folder (or with no
  folder set) keeps the direct annotation, **Upgrade now**, with `network`
  in `components.console.actions`. A device that is in git doesn't offer
  it: git is where its firmware is decided.

Unset, nothing changes: no folder is read and no Update button shows.

## Site checks

Every minute, the console fetches each Ingress host (`https://` when the
Ingress has TLS) from inside the cluster, the way a browser would: anything
below 500 is up, a redirect to a sign-in and a 401 included; a certificate
that doesn't verify, a timeout or a 5xx is down, and says why. The grid's
site windows and the trace show a light, with the response time on hover.

An Ingress bends it with annotations: `balsa.dev/check-path: /healthz` to
fetch a path other than `/`, `balsa.dev/check: "false"` not to fetch it.
`BALSA_SITE_CHECKS: "off"` turns the checks off; a NetworkPolicy that keeps
the console from reaching the ingress has the same effect, with every site
down.

## DNS

![DNS](screenshots/dns.png)

With the [blocky](../blocky/) component enabled, the console gets a DNS page.
It asks Blocky (its Service, `BALSA_DNS_SERVER`) how each name resolves, and
a public resolver (`BALSA_DNS_PUBLIC`) how the internet sees it.

When the console's repo is the config repo (the default), it also edits
Blocky's values file there, `<config.path>/blocky/values.yaml` (or the first
of `components.blocky.apps.blocky.valueFiles`), by pull request, keeping
comments and anything it doesn't know:

- **Local records**, `config.customDNS.mapping`: a name (and its
  subdomains) to addresses or `CNAME(name)`. Each shows whether Blocky
  answers with it yet.
- **Split horizon**: every hostname the cluster serves, with what the LAN
  and the internet get. One click answers a name on the LAN with the
  ingress's LAN address, so LAN traffic stays inside rather than going out
  to the router and back, and a LAN-only name needn't be in public DNS. A
  LAN-only name that public DNS still publishes with a private address is
  flagged.
- **Conditional forwarding**, `config.conditional.mapping`: domains (and
  reverse zones) answered by another resolver, usually the router.

Edits collect into one pull request. Records set elsewhere (inline in the
cluster config) aren't seen; keep them in the values file. Upstreams,
blocklists and client groups are shown, and edited in the file itself.

## Backups

The grid draws the backup bucket outside the plate, named after its
provider (Cloudflare R2, AWS S3, Backblaze B2, MinIO, ... from
`backups.s3.endpoint`). Links run from each backed-up pod to the controller
that copies it out, and from the controller to the bucket, colored by how
the last run went: green, amber when late or not yet run, red when failing.
Hover the bucket for what goes there; click it for every backup, with its
schedule, what it keeps, where in the bucket, its last success and its
error. Focusing an app lights its own; its inspector lists them too.

It finds them in the cluster, read only:

- **Longhorn**: each `backup` RecurringJob, and the volumes in its groups
  (their last backup, failed Backups, the BackupTarget's reachability).
- **CloudNativePG**: each Cluster that archives to object storage (the
  Barman Cloud plugin's ObjectStore, or `barmanObjectStore`), its
  ScheduledBackup, its Backups, and WAL archiving's condition.
- **CronJobs** annotated `balsa.imaustink.github.io/backup: <path in the
  bucket>` (or `s3://bucket/path`), with `.../backup-retention` and
  `.../backup-source` (a label selector for the pods whose data it is).
  Vault's snapshots carry them.

A failing backup, or one more than twice its interval late, is listed under
**Needs attention**. In the forge, a **Backup** goes on a Postgres database
(schedule, how long to keep them) or a volume (the Longhorn job group it
joins; `backup`, balsa's `nightly-backups`, by default).

## Outside the cluster

Beside the backup bucket, the grid draws the services outside the cluster
that its controllers talk to, one station per provider (AWS, Cloudflare,
Let's Encrypt, ...), with a link from each controller, in the provider's
color, red when it's failing. Hover a station for who talks to it and what
for; click it for the list; an app's inspector says what it talks to. A
failing link is under **Needs attention**, on the controller.

It recognizes, read only:

- **external-dns**: its `--provider` (Route 53, Cloudflare, Cloud DNS, ...)
  and `--domain-filter`.
- **cert-manager**: each ACME Issuer and ClusterIssuer's CA (Let's Encrypt,
  ZeroSSL, ...) and its DNS-01 solvers' DNS, with their Ready condition.
- **AWS Controllers for Kubernetes**: each controller's service, from its
  image.
- **Crossplane**: provider packages for clouds, with their Healthy
  condition.
- **External Secrets**: stores whose secrets live outside the cluster (AWS,
  Google, Azure, 1Password, a Vault elsewhere, ...).

For anything else, annotate the controller's pods (its pod template):
`balsa.imaustink.github.io/provider: Cloudflare`, and optionally
`.../provider-service: Tunnel` and `.../provider-what: the public hostnames`.
A link is healthy while the controller's pods are ready and what it reads
from says so.

### The datastore

With the k3s-patroni component, k3s keeps the cluster in PostgreSQL on hosts
outside it (through kine), and the grid draws that database, with a link
from each k3s server (control-plane node) to the primary. When every
host's address is on the nodes' network (known from the router's
firewall), each host stands on the plate in a cell of its own, a server
like a node: its name and address on the front, its role (primary,
replica, sync replica), state and lag on its side, and the database on
top. The primary is signed **PRIMARY** and its database stands on a lit
square. WAL streams from it to each replica as dots along a line: steady
when the replica is in sync, slower and amber when it's behind, a dashed
red line with no dots when it isn't streaming. **DATASTORE** is written on
the floor in front of the first host. Otherwise it's **K3S DATASTORE**,
first in the row outside the plate: a pad with a cylinder per host, all
the same height (height means memory elsewhere in the grid), the same
streaming lines between them, and each host's line saying its role and
anything wrong: stopped, not answering, or how far it's behind the
primary. Hover it for every host's address, state and lag. Blue is
fine; amber, a replica down or starting; red, no primary (a failover under
way) or no host answering.

The console reads the hosts from the gateway's ConfigMap (`postgres-gateway`
in `postgres`: one Role, `get` on that object only) and asks each host's
Patroni REST API for `GET /cluster`, the same port HAProxy checks (8008).
That's a read-only call Patroni answers without a password; it needs the
console's pods to reach the hosts on that port, as the gateway's do. Turn it
off with `components.console.datastore: false`, or point it at another
ConfigMap with `BALSA_DATASTORE` (`env`).

## Nodes

Each node on the grid shows its OS and an update light, from what's in the
cluster already, nothing installed on the nodes:

- **system-upgrade-controller's Plans** (the
  [system-upgrade-controller](../system-upgrade-controller/) component): a
  node that carries a Plan's label at its latest hash has had its latest
  run. Green: every Plan that selects it has; amber: one waits its turn;
  cyan: one runs now. A Plan with the k3s upgrade image counts as k3s, any
  other as the OS.
- **kured's `kured_reboot_required`** (the [kured](../kured/) component),
  read from each kured pod: magenta while a node waits for a reboot.
- **Kernels**: amber too when a node's kernel is older than other nodes'
  with the same OS and architecture.

Click a node, or find it with ⌘K, for its panel. **Roll an OS upgrade across
all nodes** stages a pull request that bumps `nodesOs.run` in k3s-config's
values (balsa's `nodes-os` Plan); once merged, every node runs it again, one
at a time. It's offered when that file is in the repo the console opens
pull requests on, and not while a run is going (changing a Plan mid-run
kills its Job).

The grid's **rack** and **trace** buttons show the same cluster as lists:
a rack unit per node with its pods slotted in, or each app from its way in
to the nodes its pods run on.

### From away

The ways into the lab from away, and who is on them now, stand on a plate
of their own off the network's right edge, **FROM AWAY**: a lane for each
way in, headed along its side with what it is and how many are connected
(`WIREGUARD · :51820`, `1 connected`). A tunnel runs to each lane from the
router, along the outside of the right wall, with a padlock on it. Requests
travel along it while anyone is connected; it's faint and dashed while no
one is, amber while a node's tunnel is being set up, and dashed red with no
dots when one is down. In the lane stand the clients connected through it,
each a small device with its name, address and how long it's been on, and
the nodes that come in by it, as servers. Hover a tunnel for what it is,
where it gives addresses and everyone on it; hover a client for its
traffic.

The ways in come from the router object's `status.site.remoteAccess` (with
`BALSA_ROUTER`; unifi-operator 0.11.0 and later reports the router's VPN
servers and UniFi Teleport there):

```yaml
remoteAccess:
- type: teleport          # wireguard, openvpn, l2tp, teleport, ...
  name: Teleport
  subnet: 192.0.2.129/28
  clients: [{name: travel-router, ip: 192.0.2.134, uptime: 583, rxBytes: 55055532, txBytes: 264517032}]
- type: wireguard
  name: WireGuard
  subnet: 192.0.2.145/28
  port: 51820
```

The clients are whoever the router itself lists as connected. UniFi
Network 11.1 lists Teleport clients but not WireGuard peers (its VPN health
counts them as zero too), so there a WireGuard lane holds only the nodes
that come in by it, from the sources below.

A node is away when it comes in through a VPN, which the console learns
from either of these, the annotations first:

- **Annotations on the Node**: `balsa.imaustink.github.io/vpn` names the
  kind of VPN (`wireguard`, `tailscale`, ...) and
  `balsa.imaustink.github.io/vpn-address` the node's address in it. Use
  these for any VPN the console doesn't read, or to override what it does.
- **skiff's `MacWireGuard`** (`skiff.kurpuis.com/v1alpha1`): each node in
  its `status.nodes` comes in through that tunnel, with its addresses,
  peers' endpoint and allowed IPs, and its phase. Ones with `ensure:
  absent` or `Disabled` are skipped. The console's ClusterRole can read
  them (get, list, watch); without the CRD nothing changes.

An away node stands in the lane of the way in whose subnet holds its
tunnel address (or else the first of its kind), and isn't drawn again as a
client there. One the router doesn't report gets a lane of its own, named
for its tunnel. With no way in reported and no node away, the grid is as
before.

### At home, off the network

The console looks for each node in the router's client lists (each access
point's, and each switch port's), by the node's address or by one of its
hardware addresses. Where it finds one is the node's `lan` in the
snapshot: the access point and Wi-Fi network, or the switch and port.

A node the router sees on a network other than the cluster's (a laptop on
the Wi-Fi, say) stands on a plate of that network's own, in the column
right of the cluster's plate and in front of FROM AWAY. The plate is named
like the cluster's (`DEFAULT · INTERNAL ZONE`), with its subnet and a line
for each of its nodes saying where the router sees it.

A node in through a tunnel whose own address is the tunnel's is found by
its hardware addresses. When the router sees it at home it's at home, on
its network's plate, with `WireGuard up too`, and not away. The hardware
addresses come from the Node, the first of these that is set:

- `balsa.imaustink.github.io/macs`: `00:00:5e:00:53:01,...`. Set it, or
  have an agent on the node keep it current, for any node.
- `skiff.kurpuis.com/macs`, which skiff keeps current on each Mac (macOS
  gives each Wi-Fi network a private address, so it changes as the Mac
  moves).

Networks come from the router's firewall; without it, every node at home
stands on the cluster's plate as before.

### Node actions

Some things aren't a state to keep in git, just something to do now. They're
off until you name them:

```yaml
components:
  console:
    enabled: true
    actions: [nodes]
```

Then people who may stage changes (see [sign-in](#sign-in)) get, in a
node's panel:

| Action | What it does |
|---|---|
| Update now | removes the node's label for the OS Plan, so system-upgrade-controller runs it there again (in its turn) |
| Cordon, uncordon | `spec.unschedulable` |
| Drain | cordons, then evicts every pod but per-node ones; evictions respect PodDisruptionBudgets, so a pod one holds stays, and drain again retries it. It doesn't wait for the pods to go |
| Reboot, shut down | a Job pinned to the node (privileged, host PID, in `kube-system`) that runs `systemctl reboot` or `poweroff` through `nsenter`. It never retries, so a node can't reboot again when it's back. A node shut down stays off until its power button (or PoE port) brings it back |

Each asks first, and leaves an Event on the node: who did what. The console's
ServiceAccount gets `patch` on nodes, `create` on `pods/eviction`, `create`
on events in `default`, and `create` on Jobs in `kube-system`. That last one
runs privileged pods: anyone who can use the console's node actions can
restart any node.

### Power

A node that's shut down, or hung, can't be asked to do anything. With
`power` in `components.console.actions`, the console can power it from
outside, whichever way the node has:

| Way | How the console knows | Power on | Power cycle |
|---|---|---|---|
| Its switch port's PoE | the node's address is the only client on a PoE port (see [the network](#the-network)), or `power.nodes.<node>.poe` | cycles the port | cycles the port |
| An outlet: a smart plug, PDU or BMC with an HTTP API | `power.nodes.<node>.on`, `off`, `cycle` | `on` | `cycle`, or `off`, 5 seconds, `on` |
| Wake-on-LAN | the node's MAC address, from the network or `power.nodes.<node>.mac` | a magic packet | |

Power on is offered when a node isn't Ready, and tries an outlet, then
Wake-on-LAN, then PoE. Power cycle cuts the power without shutting the node
down (drain it first), and tries PoE, then an outlet.

```yaml
components:
  console:
    actions: [nodes, power]
    power:
      nodes:
        nuc-1:
          mac: 00:00:5e:00:53:ff          # if the network doesn't show it
          cycle:                          # a Shelly plug: off, back on after 5s
            url: http://plug-nuc-1.lan/rpc/Switch.Set?id=0&on=false&toggle_after=5
            method: GET
        pi-7:
          poe: { device: unifi/usw-lite-8, port: 5 }   # namespace/name of the device object
        printer-node:
          none: true                      # never offer power actions here
      wol: true                           # default; false: no Wake-on-LAN
```

An outlet takes `url`, `method` (default `POST`), `body` and `headers`;
`${VAR}` in them is an environment variable, for a token from a Secret
(`secretEnv` on the console). Outlet errors never repeat the URL.

Wake-on-LAN is sent by a short Job of the console's own image (`/console wol
<mac>`), unprivileged but on the host network of another node that's up, in
`kube-system`, to the LAN's broadcast addresses. The node's firmware has to
listen for it, and it can only power a node on.

## Notes

- GitHub only for now: the config repo must be on github.com or GitHub
  Enterprise Server.
- Its branches are named `balsa-console/...`; that's how it knows which open
  pull requests are its own.
- Request rates come from Traefik's Prometheus endpoint (`:9100/metrics`,
  on by default in k3s), read straight from the Traefik pods. A NetworkPolicy
  in front of Traefik must let the console in for traffic to show.
- The source is in [console/](../../console/). `go run . --demo` there runs it
  against a pretend cluster and repo.
