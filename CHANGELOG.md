# Changelog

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
