# argocd

[Argo CD](https://argo-cd.readthedocs.io), managing itself and everything
else balsa deploys. People sign in with Pocket ID; there is no local admin.

| App | Source | Namespace |
|---|---|---|
| `argocd` | chart `argo-cd` ([argo-helm](https://argoproj.github.io/argo-helm)) | `argocd` |

Defaults: [`values/argocd.yaml`](values/argocd.yaml). Your overrides go in
`<config.path>/argocd/values.yaml` in your config repo.

## What balsa sets

From the cluster config (the catalog's `values`, applied after your files):

- the hostname `argocd.<domain>` (`global.domain`, `configs.cm.url`);
- OIDC sign-in with Pocket ID at `sso.issuer` (default
  `https://pocket-id.<domain>`), client `argocd` (and `argocd-cli` for the
  CLI). The pocket-id component creates both clients and writes the client
  secret to `argocd/argocd-oidc`;
- the ingress class and ClusterIssuer (`ingress.className`,
  `ingress.clusterIssuer`).

To change one of these, set it in the app's inline values
(`components.argocd.apps.argocd.values`), which apply last.

From the defaults:

- RBAC from the Pocket ID `groups` claim: `argocd-admins` are admins,
  `argocd-viewers` read-only, and anyone else who gets in is read-only.
- `admin.enabled: false`, no Dex, no exec, no status badges.
- TLS ends at the ingress controller (`server.insecure: true`); a Traefik
  middleware adds `X-Forwarded-Proto: https` and HSTS.
- Resource tracking by annotation, ApplicationSet policy `sync`.
- Controller metrics with a ServiceMonitor (needs the monitoring component).
- NetworkPolicies off (the chart's default since 10.0) until they've been
  checked against k3s's network policy controller.

## Operating it

**Break-glass when Pocket ID is down:** everything is in git and Argo CD's
objects are plain Kubernetes resources, so `kubectl` works. Or set
`configs.cm.admin.enabled: true` for the duration and read the initial
password from `argocd-initial-admin-secret`.

**GitHub webhooks** make apps sync on merge instead of on the next 3-minute
poll. Enable `argocdWebhook` in the external-secrets component and set
`configs.secret.githubSecret: "$argocd-github-webhook:secret"` here; point the
GitHub webhook at `https://argocd.<domain>/api/webhook`.

**Private repos:** list them in the external-secrets component's
`argocdRepositories` (GitHub App credentials from the secret store).

**Apps adopted from `helm install`:** Argo CD applies server-side, and
server-side apply only removes fields its own manager owns. Fields owned by an
old `helm` manager stay on live objects after you drop them from values, while
the app still shows Synced. Give such apps the annotation
`argocd.argoproj.io/client-side-apply-migration-manager: helm` (in the app's
`application.metadata.annotations`) and sync once; check with

```sh
kubectl get <kind> <name> -o json --show-managed-fields | jq '.metadata.managedFields[].manager'
```

There's no resources finalizer on the Application: deleting it never
uninstalls Argo CD.
