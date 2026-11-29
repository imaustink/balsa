# ntfy

[ntfy](https://ntfy.sh), a push notification server: publish with an HTTP
`POST`, subscribe from the phone app. Optional (`enabled: false` by default).
With it enabled, the monitoring component sends alerts to its
`homelab-alerts` topic.

One app, `ntfy`, in namespace `ntfy-system`, from the chart in
[`chart/`](chart/).

## Enable it

```yaml
# cluster config
components:
  ntfy:
    enabled: true
```

It serves `https://ntfy.<domain>` (certificate from the cluster config's
`ingress.clusterIssuer`). In-cluster clients use
`http://ntfy-service.ntfy-system.svc.cluster.local`.

## Accounts

Access is deny-all by default: every topic needs an account. Manage them in
the pod; the user database is on the volume.

```sh
kubectl -n ntfy-system exec -it deploy/service -- ntfy user add --role=admin you
kubectl -n ntfy-system exec deploy/service -- ntfy access you 'alerts*' read-only
```

For Alertmanager's account, see the monitoring component's README.

## Values

| Key | Default | |
|---|---|---|
| `host` | `ntfy.<domain>` | |
| `image` | `binwiederhier/ntfy` | |
| `config.upstreamBaseUrl` | `https://ntfy.sh` | relays iOS push notifications |
| `config.authDefaultAccess` | `deny-all` | |
| `persistence.size` | `256Mi` | user database and message cache |
| `persistence.storageClassName` | cluster default | |
| `service.type` | `ClusterIP` | `LoadBalancer` with `service.loadBalancerIP` to reach it outside the ingress |
| `ingress.annotations` | `{}` | added to the ingress |
| `extraObjects` | `[]` | objects of your own, deployed as is |

The volume carries `Prune=false,Delete=false`: removing the app doesn't delete
the user database.
