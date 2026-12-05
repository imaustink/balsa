# tenants

Your own apps, one file each in a tenant repo. A file either brings its own
Helm chart, manifests or Argo CD sources, or describes a simple app through
balsa's app interface ([charts/app](../../charts/app/values.yaml)). How to
write one: [docs/adding-an-app.md](../../docs/adding-an-app.md).

| App | What | Source |
|---|---|---|
| `tenants` | One ApplicationSet per tenant repo (`tenant-<name>`), and optionally a restricted AppProject | [chart/](chart/) |

Each ApplicationSet uses Argo CD's git files generator on `<path>/*.yaml` in
its repo. Every file becomes an Application named after the file's `name`, in
a namespace of the same name (or the file's `namespace`):

- a file with `chart`, `manifests`, `source` or `sources` deploys exactly that;
- any other file deploys `charts/app` with the file as its values and the
  cluster config as `.Values.balsa`.

The choice is made per file by the ApplicationSet's `templatePatch`
([chart/files/template-patch.yaml](chart/files/template-patch.yaml)), a Go
template Argo CD renders for each file. `tests/tenants` renders it the same way
for every example in [examples/apps/](../../examples/apps/).

## Settings

| Key | Default | |
|---|---|---|
| `repos` | `[{name: apps, repoURL: <config.repoURL>, path: apps}]` | tenant repos; derived, so set the whole list to change it |
| `project.name` | `default` | the Argo CD project apps belong to |
| `project.create` | `false` | create a restricted project: apps may only use namespaces outside `project.deniedNamespaces`, only namespaced objects (plus their Namespace), only from balsa, the tenant repos and `project.extraSourceRepos` |
| `project.extraSourceRepos` | `[]` | chart and source repositories that apps bringing their own may use, in a restricted project |
| `syncPolicy` | automated, prune, self-heal, CreateNamespace, ServerSideApply | every app's; an app file's `syncPolicy` is merged into it |

## Notes

- Deleting an app file deletes its Application but not the app's objects: the
  ApplicationSet sets `preserveResourcesOnDeletion`, so its Applications have
  no resources-finalizer (Argo CD adds one to every generated Application
  otherwise). Databases and volumes carry `Prune=false,Delete=false` anyway.
- Argo CD's ApplicationSet controller must be allowed to delete Applications
  for removals to happen (`applicationsetcontroller.policy: sync`, balsa's
  argocd default).
- In a restricted project, apps can't use `sso: proxy`: it adds an Ingress to
  the oauth2-proxy namespace, which the project denies. Use `sso: oidc`.
- An app file can set `annotations` and `labels` on its Application (labels
  merge with `balsa/tenant`). `tools/to-app-file` turns a plain Application
  into an app file that generates the same one.
- An app file must not have a top-level `path` key: the git files generator
  uses `path` for the file's location. (`manifests` is the key for a
  directory.)
- A mistake in an app file (say, `chart` without `version`) shows up as an
  error condition on the ApplicationSet (`kubectl -n argocd get
  applicationset tenant-<name> -o yaml`), and the ApplicationSet may stop
  updating its other apps until it's fixed. Existing apps keep running either
  way. Run `tests/tenants`-style checks before pushing a new kind of file.
