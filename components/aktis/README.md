# aktis

[Aktis](https://github.com/imaustink/aktis) is a Kubernetes-native agent
platform: an orchestrator, the core-controller operator (`Tool`, `Skill`,
`Agent`, `ToolRun`, `AgentRun` ... CRDs), a Temporal-workflow agent engine,
and optionally Open WebUI, integration-gateway and SearXNG. Its catalog is a
second chart of `Tool`, `Skill` and `Agent` objects that the operator
reconciles. Optional (`enabled: false` by default).

| App | What | Source | Sync |
|---|---|---|---|
| `aktis-crds` (wave -1) | the core-controller CRDs | aktis repo, `orchestrator/controllers/core-controller/config/crd/bases` (plain manifests) | never pruned |
| `aktis-platform` | the system chart, release `agent-controller` | aktis repo, `orchestrator/charts/aktis` | prune |
| `aktis-catalog` (wave 1) | the catalog chart, release `community-components` | aktis repo, `orchestrator/charts/community-components` | prune |

All three render aktis's git repo at the same revision, by default its
**`production`** branch. aktis's CI moves `production` forward only after it
has tagged every platform image (`ghcr.io/imaustink/agent-controller/*`) with
that commit, and `aktis-platform` runs them at `:$ARGOCD_APP_REVISION`. So
the cluster follows aktis's releases, and the images always match the chart.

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

What the charts expect to exist first is yours to provide, usually as a
tenant app in the same namespace: the Secrets your values name (API keys,
OIDC client secrets), a Temporal server the engine can reach, and a Postgres
for Open WebUI if you turn it on. The values reference is in the aktis repo's
`orchestrator/charts/*/values.yaml`.

## Bend it

- **Pin a revision.** Set the same commit on all three apps, so the CRDs, the
  platform and the catalog stay in step:

  ```yaml
  components:
    aktis:
      enabled: true
      apps:
        aktis-crds:     { targetRevision: <sha> }
        aktis-platform: { targetRevision: <sha> }
        aktis-catalog:  { targetRevision: <sha> }
  ```

  The images follow (they run at the rendered commit), so any commit
  `production` has been at works.
- **Images from your own registry or a fixed tag:** the image tags are Helm
  `parameters` (they need Argo CD's `$ARGOCD_APP_REVISION`), which beat value
  files. Override them with
  `components.aktis.apps.aktis-platform.parameters`, e.g.
  `[{ name: core-controller.image.tag, value: v1.2.3 }]`; later parameters
  win.
- **Without the catalog:** `components.aktis.apps.aktis-catalog.enabled: false`.
- Anything else in the Applications (sync policy, ignoreDifferences):
  `components.aktis.apps.<app>.application`.

## Notes

- `aktis-crds` never prunes: deleting a CRD deletes every object of its
  kind, and with it the catalog and every run.
- The release names (`agent-controller`, `community-components`) are aktis's
  own; its object and PVC names are built from them, so don't change them on
  a running install.
- Secret changes reach the pods only if something restarts them: the charts'
  workloads carry `reloader.stakater.com/auto`, so turn on the
  [reloader](../reloader/) component (and leave the chart's bundled
  `reloader.enabled` off).
