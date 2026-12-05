# reloader

[Reloader](https://github.com/stakater/Reloader) restarts a Deployment,
StatefulSet or DaemonSet when a Secret or ConfigMap it uses changes.
Optional (`enabled: false` by default).

Why a GitOps cluster needs it: Argo CD restarts nothing when a value changes
outside git. A secret rotated in the secret store reaches its Kubernetes
Secret through External Secrets, but pods keep the old value (env vars never
update; mounted files do, but many apps read them once). A chart can roll its
pods on a change to a ConfigMap it renders (a `checksum/config` annotation),
but it never sees the values of a Secret that External Secrets writes.
Reloader closes that gap.

One app, `reloader`, in namespace `reloader`, from the upstream chart with
balsa's defaults in [`values/reloader.yaml`](values/reloader.yaml).

## Enable it

```yaml
# cluster config
components:
  reloader:
    enabled: true
```

## What gets restarted

Only workloads that ask (`autoReloadAll: false`). Annotate the workload
(the Deployment's own metadata, not its pod template):

```yaml
metadata:
  annotations:
    # whatever it uses, Secrets and ConfigMaps alike
    reloader.stakater.com/auto: "true"
    # or only these
    secret.reloader.stakater.com/reload: "my-secret,other-secret"
    configmap.reloader.stakater.com/reload: "my-config"
```

A Secret or ConfigMap annotated `reloader.stakater.com/ignore: "true"` never
triggers a restart: use it on a ConfigMap the chart already rolls the pods for
with a checksum, so a change doesn't restart them twice.

balsa's own charts that read a Secret from the secret store carry these
annotations already (ntfy's `auth`); they're harmless without Reloader.

An app file asks with `reload: true`: its Deployment gets
`reloader.stakater.com/auto`, so it restarts when a `secretEnv` key, its
database credentials or its OIDC client change. `deploymentAnnotations` sets
any other annotation as is, e.g. to watch only one Secret. The console's
forge has a **Reloader** component for it.

Restarts bump a pod-template annotation (`reloadStrategy: annotations`)
rather than injecting an env var, so Argo CD's server-side diff doesn't see
them as drift. Jobs and CronJobs are never restarted.

## Settings

Everything in the [upstream chart](https://github.com/stakater/Reloader/tree/master/deployments/kubernetes/chart/reloader)
can be set in `<config.path>/reloader/values.yaml`. The ones that matter:

| Key | balsa default | |
|---|---|---|
| `reloader.autoReloadAll` | `false` | `true`: every workload in the watched namespaces, no annotation needed. For an app whose chart has no annotation hook. |
| `reloader.watchGlobally` | `true` | every namespace, with a ClusterRole that reads all Secrets |
| `reloader.namespaces` | `[]` | with `watchGlobally: false`: only these (and `reloader`), a Role in each, no ClusterRole |
| `reloader.ignoreNamespaces` | `""` | comma-separated namespaces to skip |
| `reloader.namespaceSelector` | `""` | namespaces by label |
| `reloader.ignoreJobs`, `ignoreCronJobs` | `true` | |
| `reloader.reloadStrategy` | `annotations` | |

Derived: `reloader.deployment.priorityClassName` from the cluster config's
`priorityClass`.

A cluster that would rather not grant read access to every Secret watches
only the namespaces that need it:

```yaml
# <config.path>/reloader/values.yaml
reloader:
  watchGlobally: false
  namespaces: [ntfy-system, myapp]
```

## Operating it

Reloader logs each restart:

```sh
kubectl -n reloader logs deploy/reloader-reloader
```

Its state is the ConfigMap `reloader-meta-info` in its namespace (gitops-drift
allowlists it).
