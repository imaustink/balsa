# Changelog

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
