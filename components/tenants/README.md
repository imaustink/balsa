# tenants

Your own apps, one file each, deployed through balsa's app interface
([charts/app](../../charts/app/values.yaml)). How to write one:
[docs/adding-an-app.md](../../docs/adding-an-app.md).

| App | What | Source |
|---|---|---|
| `tenants` | One ApplicationSet per tenant repo (`tenant-<name>`), and optionally a restricted AppProject | [chart/](chart/) |

Each ApplicationSet uses Argo CD's git files generator on `<path>/*.yaml` in
its repo. Every file becomes an Application named after the file's `name`,
deploying `charts/app` into a namespace of the same name, with the file as its
values and the cluster config as `.Values.balsa`.

## Settings

| Key | Default | |
|---|---|---|
| `repos` | `[{name: apps, repoURL: <config.repoURL>, path: apps}]` | tenant repos; derived, so set the whole list to change it |
| `project.name` | `default` | the Argo CD project apps belong to |
| `project.create` | `false` | create a restricted project: apps may only use namespaces outside `project.deniedNamespaces`, only namespaced objects (plus their Namespace), only from balsa and the tenant repos |
| `syncPolicy` | automated, prune, self-heal, CreateNamespace, ServerSideApply | every app's |

## Notes

- Deleting an app file deletes its Application but not the app's objects (no
  resources-finalizer). Databases and volumes carry
  `Prune=false,Delete=false` anyway.
- Argo CD's ApplicationSet controller must be allowed to delete Applications
  for removals to happen (`applicationsetcontroller.policy: sync`, balsa's
  argocd default).
- In a restricted project, apps can't use `sso: proxy`: it adds an Ingress to
  the oauth2-proxy namespace, which the project denies. Use `sso: oidc`.
- An app file must not have a top-level `path` key: the git files generator
  uses `path` for the file's location.
