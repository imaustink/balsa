# aktis

[Aktis](https://github.com/imaustink/aktis) is a Kubernetes-native agent
platform: an orchestrator, the core-controller operator (`Tool`, `Skill`,
`Agent`, `ToolRun`, `AgentRun` ... CRDs), a Temporal-workflow agent engine,
and optionally Open WebUI, integration-gateway and SearXNG. Its catalog is a
second chart of `Tool`, `Skill` and `Agent` objects that the operator
reconciles. Optional (`enabled: false` by default).

| App | What | Chart | Sync |
|---|---|---|---|
| `aktis-platform` | the system chart and the core-controller CRDs, release `agent-controller` | `oci://ghcr.io/imaustink/charts/aktis` | prune (never the CRDs) |
| `aktis-catalog` (wave 1) | the catalog chart, release `community-components` | `oci://ghcr.io/imaustink/charts/community-components` | prune |

Both install the charts aktis publishes after every release. A published
`aktis` chart pins the platform images (`ghcr.io/imaustink/agent-controller/*`)
to that release's commit, so the images always match the chart. balsa pins a
version of each; to follow aktis's releases, give both apps a semver range
(below).

## Enable it

```yaml
# cluster config
components:
  aktis:
    enabled: true
```

The charts' defaults turn most things off. Put your values in your config
repo, one file per app (the usual place, see
[writing a component](../../docs/writing-a-component.md#values)):

```
<config.path>/aktis-platform/values.yaml   # hosts, OIDC, Temporal address, which parts run
<config.path>/aktis-catalog/values.yaml    # which Tools, Skills and Agents to install
```

Leave the platform images' `tag` out of your values: a tag there overrides
the one the chart pins.

What the charts expect to exist first is yours to provide, usually as a
tenant app in the same namespace: the Secrets your values name (API keys,
OIDC client secrets), a Temporal server the engine can reach, and a Postgres
for Open WebUI if you turn it on. The values reference is in the aktis repo's
`orchestrator/charts/*/values.yaml`.

## Bend it

- **Follow aktis's releases.** A semver range on both apps; Argo CD installs
  the newest published version that matches, within a few minutes of its
  release:

  ```yaml
  components:
    aktis:
      enabled: true
      apps:
        aktis-platform: { targetRevision: "0.*" }
        aktis-catalog:  { targetRevision: "0.*" }
  ```

  An exact version pins it instead.
- **Images from your own registry or a fixed tag:** set `image.repository` /
  `image.tag` per component in your values.
- **Without the catalog:** `components.aktis.apps.aktis-catalog.enabled: false`.
- Anything else in the Applications (sync policy, ignoreDifferences):
  `components.aktis.apps.<app>.application`.

## Notes

- The CRDs ship in the aktis chart, annotated
  `argocd.argoproj.io/sync-options: Prune=false,Delete=false`: deleting a CRD
  deletes every object of its kind, and with it the catalog and every run.
  Argo CD never removes them, even if a chart drops one or the app goes.
- The release names (`agent-controller`, `community-components`) are aktis's
  own; its object and PVC names are built from them, so don't change them on
  a running install.
- Secret changes reach the pods only if something restarts them: the charts'
  workloads carry `reloader.stakater.com/auto`, so turn on the
  [reloader](../reloader/) component (and leave the chart's bundled
  `reloader.enabled` off).

## History

- v0.29.0 added the component as three Applications rendered from aktis's
  git repo (`production` branch), with a separate `aktis-crds` app. v0.34.0
  moved it to the published charts; the CRDs moved into `aktis-platform`.
