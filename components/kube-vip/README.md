# kube-vip

[kube-vip](https://kube-vip.io) serves a floating IP for the Kubernetes API,
so clients (kubectl, agents joining the cluster) don't depend on one k3s
server. The IP moves by ARP to whichever server holds the leader-election
Lease. Control plane only: LoadBalancer Services stay with MetalLB.

**Off by default.** Turn it on for a cluster with several k3s servers:

```yaml
# cluster config
components:
  kube-vip:
    enabled: true
```

| App | What | Settings |
| --- | --- | --- |
| `kube-vip` | A DaemonSet on the control-plane nodes, plus its RBAC | [`chart/values.yaml`](chart/values.yaml); yours in `<config.path>/kube-vip/values.yaml` |

## Setup

1. Pick a free address in the servers' LAN subnet, outside the DHCP range.
   An ARP VIP can't live in a range that's routed rather than on the LAN.
2. Add it to every server's API certificate: `--tls-san <address>` (k3s
   config), then restart k3s on each server in turn.
3. Set it:

   ```yaml
   # <config.path>/kube-vip/values.yaml
   address: 192.0.2.5
   interface: eth0
   ```

4. Point kubeconfigs and agents at `https://<address>:6443`.

The leader-election timings (15/10/2 s) are slower than kube-vip's defaults,
so a renewal that's a moment late on a slow node doesn't move the VIP.

## Moving the servers to another subnet

An ARP VIP only works from a server in its subnet. While servers move to a
new subnet one at a time, serve both VIPs: the old one from the servers not
yet moved, and the new one from those already moved. Mark the moved servers
with a node label:

```yaml
# <config.path>/kube-vip/values.yaml
address: 192.0.2.5                    # the old VIP
affinity:
  nodeAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      nodeSelectorTerms:
        - matchExpressions: [{ key: example.com/subnet, operator: NotIn, values: [new] }]
extraInstances:
  - instance: api-new
    address: 198.51.100.5             # the new VIP, in every server's --tls-san
    leaseName: plndr-cp-lock-new
    metricsAddress: ":2113"
    affinity:
      nodeAffinity:
        requiredDuringSchedulingIgnoredDuringExecution:
          nodeSelectorTerms:
            - matchExpressions: [{ key: example.com/subnet, operator: In, values: [new] }]
```

Each entry gets its own DaemonSet `kube-vip-<instance>` and Lease. It
inherits the top-level values except `affinity`, and needs its own
`instance`, `leaseName` and `metricsAddress` (the pods use the host
network). Once the last server has moved, make the new VIP the top-level one
and drop the entry.
