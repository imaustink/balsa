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
| `console` | [chart/](chart/) | `balsa-console` |

Requires argocd, external-secrets and oauth2-proxy.

## Enable it

1. A GitHub token that may push branches and open pull requests on the config
   repo. A fine-grained token, on that repo only, with **Contents** and **Pull
   requests** set to read and write. Store it:

   ```sh
   vault kv put secret/console/github token=github_pat_...
   ```

   Without it the console still works, read-only.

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

## Values

| Key | Default | |
|---|---|---|
| `host` | `console.<domain>` | |
| `repo.url` | `config.repoURL` | the tenant repo it reads and opens pull requests on |
| `repo.branch` | `config.targetRevision` | the base branch |
| `repo.appsPath` | `apps` | the folder of app files |
| `repo.apiURL` | | GitHub Enterprise Server's API |
| `github.enabled` | `true` | read the token from the secret store |
| `github.remoteKey` | `console/github` | its key (property `token`) |
| `ingress.lanOnly` | `true` | only `network.lanCIDRs` can reach it |
| `ingress.sso` | `true` | the SSO proxy in front |
| `image.tag` | the chart's `appVersion` | |

## Notes

- GitHub only for now: the config repo must be on github.com or GitHub
  Enterprise Server.
- Its branches are named `balsa-console/...`; that's how it knows which open
  pull requests are its own.
- The source is in [console/](../../console/). `go run . --demo` there runs it
  against a pretend cluster and repo.
