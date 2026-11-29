# console

balsa console: a live, isometric view of the cluster, and a way to change it
that stays GitOps. Optional (`enabled: false` by default).

![The grid](screenshots/grid.png)

- **Grid**: every node is a platform, every pod a tower (its height is its
  memory), colored by app. Beams run from the ingress and the LoadBalancer
  addresses to the apps they serve. Failing pods flash red; open pull requests
  float above the cluster as holograms.
- **Apps**: every namespace, with its Argo CD sync and health, endpoints,
  pods and usage. Click one for details: Applications, hostnames, LAN
  addresses and the router port forwards they need, pods, volumes, its app
  file.
- **Forge**: provision or reconfigure a tenant app (image, replicas, host,
  LAN-only, sign-in, extra ports, a MetalLB LoadBalancer with a free address
  picked from the pool, Postgres, volumes, environment, secrets, resources),
  with a live blueprint of what it will create and the YAML diff.
- **Staged**: the pull requests it opened.

It never changes the cluster itself: its RBAC is read-only and excludes
Secrets. Every change is a pull request against your tenant repo's `apps/`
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

Requires argocd, external-secrets and oauth2-proxy.

## Enable it

1. A GitHub token that may push branches and open pull requests on the tenant
   repo. A fine-grained token, on that repo only, with **Contents** and **Pull
   requests** set to read and write. Store it:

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

It serves `https://console.<domain>`, LAN-only and behind the SSO proxy (only
members of oauth2-proxy's allowed group). The signed-in user is named in each
pull request.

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
          secretEnv: []            # read-only: no token, no pull requests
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
| `GITHUB_TOKEN` | from `console/github` | without it, read-only |
| `GITHUB_API_URL` | from the repo URL | GitHub Enterprise Server's API |

## Notes

- GitHub only for now: the config repo must be on github.com or GitHub
  Enterprise Server.
- Its branches are named `balsa-console/...`; that's how it knows which open
  pull requests are its own.
- The source is in [console/](../../console/). `go run . --demo` there runs it
  against a pretend cluster and repo.
