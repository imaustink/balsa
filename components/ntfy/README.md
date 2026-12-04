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

Access is deny-all by default: every topic needs an account. Declare
accounts, topic access and tokens in values, with the password hashes and
tokens in the secret store, and ntfy provisions them every time it starts
([ntfy's declarative users](https://docs.ntfy.sh/config/#users-via-the-config)):

```yaml
# <config.path>/ntfy/values.yaml
auth:
  users:
    - name: you
      role: admin
      passwordHash: { remoteKey: ntfy/users, property: you }
    - name: alertmanager
      role: user
      passwordHash: { remoteKey: ntfy/users, property: alertmanager }
  access:
    - { user: alertmanager, topic: homelab-alerts, permission: write-only }
  tokens:
    - user: alertmanager
      label: alertmanager
      token: { remoteKey: ntfy/alertmanager, property: token }
```

```sh
# a password hash and a token for the secret store
kubectl -n ntfy-system exec -it deploy/service -- ntfy user hash
kubectl -n ntfy-system exec deploy/service -- ntfy token generate
```

How it behaves:

- Names, roles and topic access are in git. Hashes and tokens reach the pod
  through an ExternalSecret (`auth.secretName`, default `ntfy-auth`) as
  `NTFY_AUTH_USERS` / `NTFY_AUTH_TOKENS`.
- Each start makes the database match: a differing hash or role is reset, and
  a provisioned user, access entry or token that's no longer listed is
  deleted. Emptying the lists deletes everything they provisioned.
- Provisioned accounts can't be changed with `ntfy user` / `ntfy access` or
  in the web app (ntfy refuses).
- Accounts and tokens made by hand in the pod are left alone. Listing a
  hand-made user turns it into a provisioned one, keeping its hand-made
  tokens; to move one over without anyone noticing, put its current hash
  (from `user.db`) in the secret store.
- ntfy reads all this only when it starts. A values change rolls the pod (a
  checksum). A change in the secret store restarts it only with a Reloader
  running: the Deployment carries
  `secret.reloader.stakater.com/reload: <auth.secretName>` for the
  [reloader component](../reloader/). Without one, `kubectl -n ntfy-system
  rollout restart deploy/service`.
- The chart checks the entries (roles, permissions, that access and tokens
  name a listed user) so a mistake fails the render, not the pod.

Without `auth`, manage accounts in the pod; the user database is on the
volume:

```sh
kubectl -n ntfy-system exec -it deploy/service -- ntfy user add --role=admin you
kubectl -n ntfy-system exec deploy/service -- ntfy access you 'alerts*' read-only
```

For Alertmanager's account, see the monitoring component's README.

## Values

| Key | Default | |
|---|---|---|
| `host` | `ntfy.<domain>` | |
| `image` | `binwiederhier/ntfy:<pinned>` | |
| `config.upstreamBaseUrl` | `https://ntfy.sh` | relays iOS push notifications |
| `config.authDefaultAccess` | `deny-all` | |
| `auth.users` | `[]` | provisioned accounts: `name`, `role`, `passwordHash: {remoteKey, property}` |
| `auth.access` | `[]` | `user` (or `everyone`), `topic`, `permission` |
| `auth.tokens` | `[]` | `user`, `label`, `token: {remoteKey, property}` |
| `auth.secretName` | `ntfy-auth` | the Secret External Secrets writes hashes and tokens to |
| `auth.refreshInterval` | `1h` | |
| `persistence.size` | `256Mi` | user database and message cache |
| `persistence.storageClassName` | cluster default | |
| `service.type` | `ClusterIP` | `LoadBalancer` with `service.loadBalancerIP` to reach it outside the ingress |
| `ingress.annotations` | `{}` | added to the ingress |
| `extraObjects` | `[]` | objects of your own, deployed as is |

The volume carries `Prune=false,Delete=false`: removing the app doesn't delete
the user database.
