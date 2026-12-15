# system-upgrade-controller

Upgrades k3s and the nodes' operating system from Kubernetes resources:
[system-upgrade-controller](https://github.com/rancher/system-upgrade-controller)
runs each `Plan` as a Job on one node at a time.

k3s-specific: off by default. Enable with
`components.system-upgrade-controller.enabled: true`. The bootstrap Secret
needs the external-secrets component.

| App | What | Source |
|---|---|---|
| `system-upgrade-controller` | The controller, its `Plan` CRD and RBAC (namespace `system-upgrade`) | upstream release manifests, vendored unmodified in [`manifests/`](manifests/) |
| `k3s-config` | The Plans, and the `k3s-bootstrap` Secret new nodes join with | [`plans/`](plans/) |

## Plans

| Plan | Default | What |
|---|---|---|
| `nodes-os` | on | `apt-get dist-upgrade` on each node selected by `nodesOs.nodeSelector`, one at a time, not cordoned (`nodesOs.cordon`: a cordon makes CloudNativePG fail over any primary on the node). Never reboots: apt leaves `/run/reboot-required` and kured reboots the node in its window. Change `nodesOs.run` to roll an upgrade across the nodes. The default selects Linux nodes; a `nodesOs.nodeSelector` of your own replaces it, so keep `kubernetes.io/os In [linux]` in it. |
| `server-plan`, `agent-plan` | off | k3s upgrades to `k3sUpgrade.version`: control-plane nodes first, one at a time, then the others. Many people apply these by hand instead, as an upgrade is a deliberate act. `k3sUpgrade.agentTolerations` lets tainted nodes be upgraded too. Both select only Linux nodes, so virtual-kubelet nodes are left out. |

The `nodes-os` script finishes interrupted dpkg runs first
(`dpkg --configure -a`), waits up to 15 minutes for the dpkg lock
(unattended-upgrades), and the Job may run for
`nodesOs.jobActiveDeadlineSecs` (default 1 hour; the controller's own default
is 15 minutes, too short for a dist-upgrade on a slow node).

**Never change a Plan, or let Argo CD sync a change to one, while its Job is
running.** The controller re-renders the Job and kills the pod, possibly in
the middle of dpkg. Merge Plan changes between runs.

## The bootstrap Secret

`k3s-bootstrap` (namespace `kube-system`) holds what a new node needs to join,
synced from the secret store (`bootstrapSecret.data`): the join token from
`k3s/join-token`, and with an external datastore its endpoint. Node
provisioning reads it with kubectl.

## Upgrading the controller

Replace `manifests/crd.yaml` and `manifests/system-upgrade-controller.yaml`
with a newer release's files.
