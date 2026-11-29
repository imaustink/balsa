# Adding an app

Your own apps go in a tenant repo, one file per app. By default that's the
`apps/` folder of your config repo. Commit a file there and Argo CD deploys the
app: there's no Application to write, no DNS record to add, no secret to wire
by hand.

## 1. Write the file

```yaml
# apps/whoami.yaml
name: whoami
image: traefik/whoami:v1.11.0
port: 80
host: whoami
```

That's a Deployment and a Service in namespace `whoami`, an Ingress at
`https://whoami.<domain>` with a Let's Encrypt certificate and an HTTPS
redirect, and its DNS record. Every option, with its default:
[charts/app/values.yaml](../charts/app/values.yaml). More examples:
[examples/apps/](../examples/apps/).

| You want | Set |
|---|---|
| a public website | `host: www` |
| a LAN-only page | `exposure: lan`: only `network.lanCIDRs` can reach it; TLS through DNS-01 |
| sign-in in front of an app that has none | `sso: proxy` (see [Sign-in](#sign-in)) |
| the app to sign users in itself | `sso: oidc`: a Pocket ID client, its settings in the app's environment |
| more ports than `port` (game servers, MQTT, ...) | `ports: [{ name: game, port: 25565, protocol: TCP }]`: on the Service, reachable in-cluster |
| a LAN address for them (MetalLB) | `loadBalancer: { enabled: true, address: 192.0.2.210 }`: forward the ports on your router to reach it from the internet |
| a Postgres database | `database: { enabled: true }`: CloudNativePG, `DATABASE_URL` and `PG*` in the environment, nightly backups and WAL archiving to `backups.s3` |
| files that survive restarts | `volumes: { data: { size: 1Gi, mountPath: /data } }` |
| secrets | `secretEnv: [myapp/config]`: every property of that secret store key becomes an environment variable |
| plain settings | `env: { LOG_LEVEL: info }` |
| a Kubernetes identity | `serviceAccount: myapp`: the pods run as that ServiceAccount, created in the app's namespace (with no permissions; grant namespaced ones with a Role in `extraObjects`) |
| something the interface doesn't cover | `extraObjects: [...]`: any manifests, in the app's namespace |

`name` is the Application name and the namespace, so it must be unique and a
DNS label. Don't use a top-level `path` key: Argo CD's file generator uses that
name itself.

Or let the [console](../components/console/) write it: it opens a pull
request with the file.

## 2. Add its secrets

If the app has `secretEnv`, write those keys to the secret store before you
push, or the pod waits for them:

```sh
vault kv put secret/myapp/config API_TOKEN=...
```

A database's backup credentials come from `backups/s3`, the same key as the
platform's backups.

## 3. Push

Commit the file and push. Argo CD picks it up within three minutes, or
immediately with a GitHub webhook. Watch it:

```sh
kubectl -n argocd get application whoami
```

## Sign-in

- **`sso: oidc`** creates a Pocket ID client named after the app. Its issuer
  URL, client ID and secret land in the app's environment as `OIDC_ISSUER`,
  `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` (rename them with `oidc.env`).
  Callbacks are `https://<host><path>` for each of `oidc.callbackPaths`.
  `oidc.groups` limits who may sign in to members of those Pocket ID groups.
- **`sso: proxy`** puts oauth2-proxy in front of the app: only users in
  oauth2-proxy's allowed group get through. Nothing else to set up:
  - the app brings its own `/oauth2` route to oauth2-proxy (an Ingress in the
    oauth2-proxy namespace, for its host only);
  - Pocket ID accepts the sign-in through the oauth2-proxy client's wildcard
    callback, `https://*.<domain>/oauth2/callback`.

  Sessions are per host: signing in to one app doesn't hand a cookie to every
  other name under your domain. The wildcard matches one level only, so the
  app's host must be `<host>.<domain>` (balsa checks). Apps in a restricted
  tenant project (`project.create`) can't add routes to the oauth2-proxy
  namespace, so they need `sso: oidc` instead.

## Removing an app

Delete its file. Argo CD deletes the Application but leaves the app's objects
running. Databases and volumes are never deleted by Argo CD. Delete the
namespace yourself when you're sure (this deletes its data):

```sh
kubectl delete namespace whoami
```

## More tenant repos

Other people's apps can live in their own repos. List them in the cluster
config; each gets its own ApplicationSet:

```yaml
components:
  tenants:
    apps:
      tenants:
        values:
          repos:
            - { name: apps, repoURL: https://github.com/you/homelab, targetRevision: main, path: apps }
            - { name: friends, repoURL: https://github.com/friend/apps, targetRevision: main, path: apps }
          project:
            name: tenants
            create: true    # apps can't touch platform namespaces or cluster-wide objects
```

A private tenant repo needs an Argo CD repository credential, like the config
repo (`bootstrap.sh --repo-token-file`).
