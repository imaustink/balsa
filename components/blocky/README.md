# blocky

[Blocky](https://0xerr0r.github.io/blocky/), a DNS server for the LAN:
caching, DNS-over-TLS upstreams, optional allow/deny lists and per-client
groups, custom records and conditional forwarding. Optional (`enabled: false`
by default).

Everything Blocky does is in its config file, and the config file is `config:`
in this component's values, so DNS changes are pull requests like any other.
Blocky has no web UI and nothing to back up.

One app, `blocky`, in namespace `blocky-system`, from the chart in
[`chart/`](chart/).

## Enable it

```yaml
# cluster config
components:
  blocky:
    enabled: true
    apps:
      blocky:
        values:
          loadBalancer:
            address: 192.0.2.53     # a free address in a MetalLB pool
```

Then point clients at that address: usually the DNS server your router's DHCP
hands out. Keep the nodes themselves on another resolver (the router): if they
resolve through Blocky, an outage of the cluster also takes away the DNS the
nodes need to recover it.

## How it runs

- **Two replicas** (`replicas`), spread across nodes, rolled one at a time
  with a PodDisruptionBudget. They keep nothing on disk and share nothing:
  each answers on its own, from the same config. A config change rolls them.
- **On the LAN**: Service `blocky-lb`, a LoadBalancer on port 53 (UDP and
  TCP) with `externalTrafficPolicy: Local`, so Blocky sees each client's real
  address (client groups and the per-client metrics need it). MetalLB then
  announces the address only from nodes running a replica.
- **In the cluster**: Service `blocky` has DNS on 53 and the HTTP API and
  metrics on 4000. A NetworkPolicy lets anyone reach DNS, but only Traefik and
  Prometheus reach port 4000: the API has no authentication.
- **Upstreams**: Cloudflare and Quad9 over DNS-over-TLS, by IP, so Blocky
  needs no other resolver to reach them. `upstreams.init.strategy: fast`: it
  answers at once and checks them in the background.
- **No query log** (`queryLog.type: none`): nothing is written per query. The
  metrics count queries per type, response and client.

## The API and sign-in

With the oauth2-proxy component enabled, Blocky's HTTP API is at
`https://blocky.<domain>`, LAN-only, behind the Pocket ID sign-in (members of
`homelab-admins`), with a "Blocky" tile on Pocket ID's apps page. `/` lists
the endpoints. For example:

| | |
|---|---|
| `GET /api/blocking/status` | is blocking on |
| `POST /api/blocking/disable?duration=10m` | pause blocking |
| `POST /api/lists/refresh` | download the lists again |
| `POST /api/cache/flush` | empty the cache |

Each request goes to one replica. A pause or flush only applies to that one
(Blocky can share them through Redis, `config.redis`; not set up here).
Lasting changes belong in the config anyway.

Without oauth2-proxy there's no Ingress. You can turn it on
(`ingress.enabled`), but the API is then open to the LAN.

You also need a DNS record for `blocky.<domain>` pointing at the ingress
controller's LAN address (the same as the other LAN-only names).

## Monitoring

With the monitoring component enabled:

- a ServiceMonitor for `/metrics`;
- alerts: `BlockyDown` (critical, no replica answering for 3 minutes),
  `BlockyReplicaDown`, `BlockyUpstreamErrors` (over 5% of queries failing),
  `BlockyListDownloadsFailing`;
- a Grafana dashboard, "Blocky" (queries, blocked share, cache, response
  times, top clients).

## Configuring Blocky

`config:` is [Blocky's config](https://0xerr0r.github.io/blocky/latest/configuration/),
merged over the chart's defaults ([`chart/values.yaml`](chart/values.yaml)):
maps merge, lists replace, and a key set to `null` is removed. `ports` is the
chart's. Some examples:

```yaml
config:
  # Names on the LAN answered by your router (hostnames from DHCP).
  conditional:
    mapping:
      lan: 192.0.2.1
  # Names for clients in the metrics, by reverse lookup on the router.
  clientLookup:
    upstream: 192.0.2.1
  # Your own records (a name and all its subdomains).
  customDNS:
    mapping:
      printer.lan: 192.0.2.20
  # Blocking: lists by group, then which clients use which groups.
  blocking:
    denylists:
      ads:
        - https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts
    clientGroupsBlock:
      default: [ads]
    loading:
      strategy: fast
```

Large lists are held in memory: raise `resources.limits.memory` with them.

With the [console](../console/) enabled, its DNS page edits the local
records, split horizon and conditional forwarding in this values file, by pull
request, and shows what Blocky answers for each name.

To log queries, set `config.queryLog` (for example `type: postgresql` with a
`target`). Every query is then a row, so keep it off slow or wear-sensitive
disks and set `logRetentionDays`.

## Values

| Key | Default | |
|---|---|---|
| `image` | `ghcr.io/0xerr0r/blocky:v0.37.0` | |
| `replicas` | `2` | |
| `config` | see `values.yaml` | Blocky's config.yml |
| `loadBalancer.address` | (MetalLB picks) | set it: clients are given this address |
| `loadBalancer.pool` | any auto-assign pool | |
| `loadBalancer.preserveSourceIP` | `true` | `externalTrafficPolicy: Local` |
| `ingress.enabled` | derived: on with oauth2-proxy | the API's Ingress |
| `ingress.host` | `blocky.<domain>` | |
| `ingress.middlewares` | HTTPS redirect, LAN-only | the sign-in is added with `sso.enabled` |
| `sso.enabled` | derived: on with oauth2-proxy | |
| `sso.tile` | on, "Blocky", `homelab-admins` | the Pocket ID apps page tile |
| `networkPolicy.enabled` | `true` | |
| `networkPolicy.httpFrom` | k3s's Traefik | who else may reach the API |
| `monitoring.enabled` | derived: on with monitoring | |
| `monitoring.rules`, `monitoring.dashboard` | `true` | |
| `resources` | 20m / 64Mi, limit 512Mi | |
| `nodeSelector`, `tolerations` | | |
| `extraObjects` | `[]` | objects of your own, deployed as is |

The derived values come from the cluster config, so set them in
`components.blocky.apps.blocky.values` to override them.
