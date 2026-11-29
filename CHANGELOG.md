# Changelog

## v0.2.3

- **monitoring: alerts to ntfy list at most 5 alerts per message**
  (`max_alerts: 5` on both ntfy receivers). ntfy rejects a templated message
  over 4096 bytes (HTTP 400, error 40041, "message or title is too large
  after replacing template"), which is about nine alerts. Alertmanager then
  retried that group every `group_interval` and never delivered it
  (`AlertmanagerFailedToSendAlerts`). The whole group is still in the
  Alertmanager UI.

## v0.2.2

- **`tools/render compare` no longer skips the Application diff when a
  source can't be rendered** (for example a private repo with no `--repo`
  mapping). It compares the spec and the sources directly instead: identical
  on both sides reports `UNRENDERED` (exit 0), anything different `DIFFERS`
  (exit 1). Before, it printed `ERROR` and checked nothing for that app.
  `tests/compare` covers both cases.
- The tenants `templatePatch`'s comment no longer has the tenant repo's URL
  substituted into it.

## v0.2.1

- **App files can set `annotations` and `labels`** on their Application (for
  example `argocd.argoproj.io/sync-wave`). Labels are merged with the
  ApplicationSet's own.
- **`namespace: null`** for an app with no destination namespace (only
  cluster-wide objects), and **`null` in `syncPolicy`** removes one of the
  defaults (`retry: null`, `syncOptions: null` for client-side apply). Both
  worked in v0.2.0 through Argo CD's merge; now they're documented and tested.
- **`tools/to-app-file`**: turns a plain Application into an app file that
  generates the same Application, for moving existing apps onto app files.
  `docs/adding-an-app.md` has the procedure (proven on a live cluster: the
  ApplicationSet adopts the Application in place).
- `tests/tenants` checks annotations, labels and null removal, and round-trips
  every bring-your-own example through `tools/to-app-file`.

## v0.2.0

- **Apps that bring their own chart or manifests.** An app file in a tenant
  repo can now point at what it deploys instead of using the app interface:
  - `chart`: a Helm chart from a chart repository or OCI registry, with
    `values` inline and/or `valueFiles` from the tenant repo;
  - `manifests`: a directory in the tenant repo (plain YAML, a kustomization
    or a local chart);
  - `source` / `sources`: Argo CD sources as is.

  Any app file may also set `namespace`, `ignoreDifferences` and `syncPolicy`.
  The app interface stays as it was, for new and simple apps. Docs:
  `docs/adding-an-app.md`.
- `tenants`: `project.extraSourceRepos` for the restricted project.
- `tests/tenants`: renders every example app file the way Argo CD's
  ApplicationSet controller does (Go template + Sprig, `missingkey=error`,
  the patch merged over the template) and then renders the result.

Upgrading from v0.1.x: existing app files are interface apps and render as
before. The tenants ApplicationSets gain a `templatePatch`.

## v0.1.1

- **The root's settings no longer reach balsa charts.** `root` and
  `renderRoot` are dropped from the `.Values.balsa` that every balsa chart
  receives, along with `components`. Before, changing the root (for example
  adding `root.extraSources`) changed the values of every balsa-chart
  Application, even though no chart reads those keys.

  Upgrading from v0.1.0 changes each balsa-chart Application's
  `valuesObject` (the `balsa.root` and `balsa.renderRoot` keys go away), but
  not one object they deploy. `tools/render compare` reports `SAME`.

## v0.1.0

The first release: the bootstrap chart, 20 components, the tenant app
interface, the k3s + Patroni module, `bootstrap.sh` and `tools/render`. See the
[release notes](https://github.com/imaustink/balsa/releases/tag/v0.1.0).
