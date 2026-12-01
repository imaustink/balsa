# coredns

k3s ships [CoreDNS](https://coredns.io) as the cluster's DNS, with one
replica: when that pod's node goes down or is drained, in-cluster name
resolution stops until it's rescheduled (at least 5 minutes for a node that
died). balsa keeps k3s's CoreDNS and adds what it lacks, rather than
replacing it. Off by default: `components.coredns.enabled: true`.

| App | What | Settings |
| --- | --- | --- |
| `coredns-config` | A HorizontalPodAutoscaler and a PodDisruptionBudget for k3s's CoreDNS | [`config/values.yaml`](config/values.yaml); yours in `<config.path>/coredns-config/values.yaml` |

## What it sets

- **2 to 3 replicas** (`autoscaling`), through a HorizontalPodAutoscaler on
  CPU. k3s's manifest never sets `replicas`, and k3s re-applying it at start
  leaves the count alone (checked by restarting a k3s server with CoreDNS
  scaled to 2), so the autoscaler owns it without a tug-of-war. If a k3s
  version ever reset it, the autoscaler would scale it back within seconds.
  It needs metrics-server, which k3s also ships.
- **A PodDisruptionBudget** (`maxUnavailable: 1`), so a drain never takes
  both.
- k3s's manifest already spreads the pods one per node
  (`topologySpreadConstraints`) and runs them at `system-cluster-critical`.

CoreDNS's configuration stays k3s's: for your own zones and forwarders, use
k3s's `coredns-custom` ConfigMap in `kube-system` (or `extraObjects` here).

## If you disabled k3s's CoreDNS

With `--disable coredns` there's no Deployment to scale: leave this off, or
point `deployment.name` and `deployment.selector` at your own.
