# Adding an app

Your own apps go in a tenant repo, one file per app. By default that's the
`apps/` folder of your config repo. Commit a file there and Argo CD deploys it:
there's no Application to write.

An app file comes in one of two shapes:

| Your app | Use |
|---|---|
| has a Helm chart, or manifests, or a kustomization (most existing apps) | **[bring your own](#bring-your-own-chart-or-manifests)**: point balsa at them |
| is new, or a single container you'd otherwise write manifests for | **[the app interface](#the-app-interface)**: describe it in a dozen lines and balsa writes the Deployment, Ingress, DNS, secrets, database and sign-in |

Both kinds can live side by side in the same `apps/` folder. Examples of each:
[examples/apps/](../examples/apps/).

Every app file has a `name`. It's the Application's name and, unless the file
sets `namespace`, the namespace the app runs in. It must be unique and a DNS
label. Don't use a top-level `path` key: Argo CD's file generator uses that
name itself.

## Bring your own chart or manifests

balsa only adds the Application: what gets deployed is entirely yours. Pick one
of these keys.

**`chart`**: a Helm chart from a chart repository (or an OCI registry), with
values inline and/or from files in the tenant repo:

```yaml
# apps/podinfo.yaml
name: podinfo
chart:
  repoURL: https://stefanprodan.github.io/podinfo
  name: podinfo
  version: 6.9.2
  releaseName: podinfo        # optional; defaults to name
  valueFiles:                 # optional; paths in the tenant repo
    - values/podinfo.yaml
  values:                     # optional; applied after valueFiles
    replicaCount: 2
```

**`manifests`**: a directory in the tenant repo, relative to its root. Argo CD
deploys it as it finds it: plain YAML, a `kustomization.yaml`, or a local chart
(`Chart.yaml`, with its own `values.yaml`).

```yaml
# apps/notes.yaml
name: notes
manifests: deploy/notes
directory: { recurse: true }  # optional, for plain YAML in subfolders
```

**`source`** or **`sources`**: Argo CD Application sources as is, for anything
else: a chart in another repository, a multi-source app, a pinned revision.

```yaml
# apps/guestbook.yaml
name: guestbook
source:
  repoURL: https://github.com/argoproj/argocd-example-apps
  targetRevision: master
  path: helm-guestbook
```

Whatever the platform offers is yours to use from your own manifests: the
`letsencrypt-prod` (HTTP-01) and `letsencrypt-dns01` issuers, the Traefik
middlewares `default-redirect-https@kubernetescrd`,
`kube-system-lan-only@kubernetescrd` and
`oauth2-proxy-forward-auth@kubernetescrd`, the `vault` ClusterSecretStore for
ExternalSecrets, CloudNativePG for databases, DNSEndpoints for DNS records, and
PocketIDOIDCClients for sign-in.

## The app interface

For a new app, or a single container you'd otherwise write five manifests for:

```yaml
# apps/whoami.yaml
name: whoami
image: traefik/whoami:v1.11.0
port: 80
host: whoami
```

That's a Deployment and a Service, an Ingress at `https://whoami.<domain>` with
a Let's Encrypt certificate and an HTTPS redirect, and its DNS record. Every
option, with its default: [charts/app/values.yaml](../charts/app/values.yaml).

| You want | Set |
|---|---|
| a public website | `host: www` |
| a LAN-only page | `exposure: lan`: only `network.lanCIDRs` can reach it; TLS through DNS-01 |
| sign-in in front of an app that has none | `sso: proxy` (see [Sign-in](#sign-in)) |
| the app to sign users in itself | `sso: oidc`: a Pocket ID client, its settings in the app's environment |
| more ports than `port` (game servers, MQTT, ...) | `ports: [{ name: game, port: 25565, protocol: TCP }]`: on the Service, reachable in-cluster |
| a LAN address for them (MetalLB) | `loadBalancer: { enabled: true, address: 192.0.2.210 }`: forward the ports on your router to reach it from the internet |
| a Postgres database | `database: { enabled: true }`: CloudNativePG, `DATABASE_URL` and `PG*` in the environment, nightly backups and WAL archiving to `backups.s3` |
| files that survive restarts | `volumes: { data: { size: 1Gi, mountPath: /data } }`; `backup: true` on a volume for Longhorn's nightly backups to `backups.s3` |
| secrets | `secretEnv: [myapp/config]`: every property of that secret store key becomes an environment variable |
| a restart when a secret changes in the secret store | `reload: true`, with the [reloader](../components/reloader/) component on; `deploymentAnnotations` for Reloader's finer annotations |
| plain settings | `env: { LOG_LEVEL: info }` |
| a Kubernetes identity | `serviceAccount: myapp`: the pods run as that ServiceAccount, created in the app's namespace (with no permissions; grant namespaced ones with a Role in `extraObjects`) |
| something the interface doesn't cover | `extraObjects: [...]`: any manifests, in the app's namespace |

Or let the [console](../components/console/) write it: it opens a pull
request with the file.

When an app outgrows the interface, move it to its own manifests or chart.
Keep the same `name` (and namespace) so the Application is updated in place,
and keep the object names (the interface names everything after the app:
`<name>`, `<name>-postgres`, `<name>-<volume>`) so nothing holding data is
replaced.

### Sign-in

- **`sso: oidc`** creates a Pocket ID client named after the app. Its issuer
  URL, client ID and secret land in the app's environment as `OIDC_ISSUER`,
  `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` (rename them with `oidc.env`).
  Callbacks are `https://<host><path>` for each of `oidc.callbackPaths`.
  `oidc.groups` limits who may sign in to members of those Pocket ID groups.
  `oidc.name` is how Pocket ID shows it (its apps page, the consent screen),
  and `oidc.skipConsent: true` skips the "allow this app?" screen.
- **`sso: proxy`** puts oauth2-proxy in front of the app: only users in
  oauth2-proxy's allowed group get through. Nothing else to set up:
  - the app brings its own `/oauth2` route to oauth2-proxy (an Ingress in the
    oauth2-proxy namespace, for its host only);
  - Pocket ID accepts the sign-in through the oauth2-proxy client's wildcard
    callback, `https://*.<domain>/oauth2/callback`;
  - the app gets a tile on Pocket ID's apps page: a client of its own,
    `<name>-tile`, with no secret, only a link. `proxy.tile.name` names it,
    `proxy.tile.groups` says who sees it (default `homelab-admins`, the group
    oauth2-proxy lets through), `proxy.tile.enabled: false` leaves it out.

  Sessions are per host: signing in to one app doesn't hand a cookie to every
  other name under your domain. The wildcard matches one level only, so the
  app's host must be `<host>.<domain>` (balsa checks). Apps in a restricted
  tenant project (`project.create`) can't add routes to the oauth2-proxy
  namespace, so they need `sso: oidc` instead.

## Settings for every app file

| Key | |
|---|---|
| `namespace` | where the app runs; default: `name`; `null` for none (an app of only cluster-wide objects) |
| `annotations`, `labels` | on the Application, e.g. `argocd.argoproj.io/sync-wave` |
| `ignoreDifferences` | Argo CD `ignoreDifferences`, as is |
| `syncPolicy` | merged into the default (automated, prune, self-heal, `retry`, `CreateNamespace`, `ServerSideApply`); a list such as `syncOptions` replaces the default's, and a key set to `null` removes it (`retry: null`, `syncOptions: null` for client-side apply) |

## Moving an existing Application onto an app file

If you already run apps as plain Applications (in a folder the root renders,
say), each can move to an app file without anything it deploys being touched.
The tenants ApplicationSet adopts the existing Application in place (same
UID) and drops the old owner's tracking annotation.

1. Generate the app file, which matches the Application exactly (sync policy
   included):

   ```sh
   tools/to-app-file path/to/app.yaml https://github.com/you/homelab > apps/<name>.yaml
   ```

   Check it: `tools/render compare` the old Application against the one the
   ApplicationSet generates (see `tests/tenants` for how to expand a file).
2. Turn off pruning on whatever renders the old Application (the root), so it
   can't delete it in the moment it stops rendering it.
3. In one commit, add `apps/<name>.yaml` and remove the old Application file.
4. Once Argo CD has caught up (the Application has an `ApplicationSet` owner
   and no `argocd.argoproj.io/tracking-id` annotation from the old owner),
   turn pruning back on.

## Secrets

Write the secret store keys an app reads before you push, or its pods wait for
them:

```sh
vault kv put secret/myapp/config API_TOKEN=...
```

A database's backup credentials (app interface) come from `backups/s3`, the
same key as the platform's backups.

## Push

Commit the file and push. Argo CD picks it up within three minutes, or
immediately with a GitHub webhook:

```sh
kubectl -n argocd get application whoami
```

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
            extraSourceRepos:          # repositories that apps bringing their own chart or sources use
              - https://stefanprodan.github.io/podinfo
```

A private tenant repo needs an Argo CD repository credential, like the config
repo (`bootstrap.sh --repo-token-file`).

## Plain Applications

If you'd rather write Argo CD Applications yourself (an ApplicationSet of your
own, an app that deploys into several namespaces, anything an app file doesn't
express), keep them in a folder of your config repo and add it to the root:

```yaml
# cluster.yaml
root:
  extraSources:
    - repoURL: https://github.com/you/homelab
      targetRevision: main
      path: apps-argocd
```
