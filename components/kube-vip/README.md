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
so a renewal that's a moment late on a slow node doesn't move the VIP. To run
a second VIP (for example while moving to a new address), deploy it with a
different `instance` and `leaseName`.
