# monitoring

Prometheus, Alertmanager and Grafana from
[kube-prometheus-stack](https://github.com/prometheus-community/helm-charts/tree/main/charts/kube-prometheus-stack),
tuned for k3s on small nodes with slow disks, plus scrape targets and alert
rules for the other balsa components.

| App | What | Config |
|---|---|---|
| `kube-prometheus-stack` | The chart (release `kps`, namespace `monitoring`) | [`values/kube-prometheus-stack.yaml`](values/kube-prometheus-stack.yaml) |
| `monitoring-config` | Scrape targets, alert rules, the Grafana admin and ntfy secrets | [`config/`](config/) |

## What you get

- **Prometheus** at `https://prometheus.<domain>` and **Alertmanager** at
  `https://alertmanager.<domain>`: LAN only (the traefik component's
  `lan-only` middleware), behind an oauth2-proxy sign-in when that component
  is enabled. Certificates come over DNS-01 (`letsencrypt-dns01`), since a
  LAN-only name can't answer HTTP-01 from the internet.
- **Grafana** at `https://grafana.<domain>`, stateless: dashboards and
  datasources are provisioned. With the pocket-id component enabled, sign-in
  is Pocket ID only; members of `grafana-admins` are Admins, members of
  `grafana-viewers` are Viewers, everyone else is refused. The OIDC client
  `grafana` and its secret (`monitoring/grafana-oidc`) come from the
  pocket-id component. Its service account reads ConfigMaps only (ClusterRole
  `grafana-sidecar-configmaps`), not Secrets: dashboards and datasources for
  the sidecars must be ConfigMaps labelled `grafana_dashboard` /
  `grafana_datasource`.
- 15 days of metrics at a 60 s scrape interval (half the default write rate),
  capped at 8 GB, on Longhorn's single-replica `longhorn-single` class when
  the longhorn component is enabled (metrics are disposable; three replicas
  would triple the writes).
- k3s's embedded control plane components (controller-manager, scheduler,
  proxy, etcd) aren't scraped: their metrics are bound to localhost, so they'd
  only produce permanent `TargetDown` alerts.

Every ServiceMonitor, PodMonitor, PrometheusRule, Probe and ScrapeConfig in
the cluster is picked up, whatever its labels.

## Alerts

Alertmanager drops everything until a receiver is set. With the **ntfy**
component enabled, alerts go to its `homelab-alerts` topic: `critical` as
high priority, `warning` as normal, `info` nowhere (and the always-firing
`Watchdog` nowhere). A message lists at most 5 alerts of its group
(`max_alerts`): ntfy rejects a templated message over 4096 bytes, about nine
alerts, and Alertmanager would retry that group forever without delivering
it. Alertmanager authenticates with a token for an ntfy user
that may write to that topic:

```sh
kubectl -n ntfy-system exec deploy/service -- ntfy user add alertmanager
kubectl -n ntfy-system exec deploy/service -- ntfy access alertmanager homelab-alerts write-only
kubectl -n ntfy-system exec deploy/service -- ntfy token add alertmanager
```

Store the token in your secret store at `ntfy/alertmanager` (property
`token`). For another receiver, set `alertmanager.config.route` and
`receivers` in `<config.path>/kube-prometheus-stack/values.yaml`.

balsa's alert rules, each group switched on with its component:

| Group | Needs | Alerts |
|---|---|---|
| `apiserver` | nothing | an API server's watch cache behind its storage for 15 min (stale reads; controllers time out on their caches) |
| `argocd` | argocd | a failed sync, an app Degraded/Missing for 15 min |
| `longhorn` | longhorn | a degraded (10 min) or faulted (2 min) volume |
| `cloudnative-pg` | cloudnative-pg | instance down, standby not streaming, lag, WAL archiving failing, no backup in 30 h, volume filling |
| `k3s-datastore` | `datastore.enabled` | the k3s + Patroni datastore: member or Postgres down, no primary, standbys not streaming or lagging, paused, failsafe, etcd down or slow, read-only root, no backup |
| `k3s-etcd` | `embeddedEtcd.enabled` | k3s's embedded etcd: a member down, no leader, slow disk, database near its limit, no snapshot, or none uploaded to S3, in 26 h |

The chart's own Kubernetes rules (node, kubelet, workloads) are on as well.
kured checks the Longhorn, CNPG and node alerts before rebooting a node.

## monitoring-config values

| Key | Default | |
|---|---|---|
| `grafana.adminSecret.remoteKey` | `grafana/admin` | secret store entry with `admin-user` and `admin-password` |
| `argocd.excludeApps` | `""` | regex of Application names the Argo CD alerts ignore |
| `<group>.rules` | `true` | `false` keeps the scrape targets but drops balsa's rules for that group |
| `traefik.metrics` | `true` | scrape the k3s-bundled Traefik (needs the traefik component's metrics port) |
| `ntfy.remoteKey` | `ntfy/alertmanager` | Alertmanager's ntfy token |
| `datastore.enabled` | `false` | scrape and alert on the k3s + Patroni datastore hosts |
| `datastore.hosts` | `[]` | `- { name: pg1, address: 192.0.2.11 }` per host; `name` becomes the `instance` label |
| `datastore.ports` | `8008` / `2379` / `9100` | Patroni REST API, etcd, node_exporter |
| `datastore.scope` | `k3s-datastore` | the Patroni cluster name, used in alert text |
| `embeddedEtcd.enabled` | `false` | scrape and alert on k3s's embedded etcd; needs `etcd-expose-metrics: true` on the servers |
| `embeddedEtcd.hosts` | `[]` | `- { name: node-a, address: 192.0.2.21 }` per server; `name` becomes the `instance` label |
| `embeddedEtcd.snapshotMaxAgeHours` | `26` | alert when no server has taken a snapshot for this long |
| `extraObjects` | `[]` | objects of your own, deployed as is |

## Operating it

- Without Traefik:
  `kubectl -n monitoring port-forward svc/kps-kube-prometheus-stack-prometheus 9090`
  (or `...-alertmanager 9093`, `kps-grafana 3000:80`).
- Grafana's admin password, when Pocket ID is down:
  `kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d`.
  It works on the API, not the UI login form.
- Dashboards edited in the UI are lost on restart: export the JSON and
  provision it instead (`grafana.dashboards` in your overrides).
