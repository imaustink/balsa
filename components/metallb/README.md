# metallb

[MetalLB](https://metallb.io) gives `LoadBalancer` Services real IPs on bare
metal, from address pools you choose, announced by L2 (ARP), BGP, or both.

| App | What | Settings |
| --- | --- | --- |
| `metallb` | The MetalLB chart (controller, speakers, CRDs) | [`values/metallb.yaml`](values/metallb.yaml); yours in `<config.path>/metallb/values.yaml` |
| `metallb-config` | Pools and advertisements | [`config/values.yaml`](config/values.yaml); yours in `<config.path>/metallb-config/values.yaml` |

## Setup

Set at least one pool, outside your router's DHCP range:

```yaml
# <config.path>/metallb-config/values.yaml
pools:
  - name: default-pool
    addresses: [192.0.2.200-192.0.2.249]
    autoAssign: true
    avoidBuggyIPs: false
```

**L2** (the default) needs nothing else: a speaker answers ARP for each IP.
The pool must be inside the LAN's subnet.

**BGP** lets the pool live outside the LAN subnet: every speaker peers with
your router and advertises a /32 per IP it can serve. Configure the router's
side yourself (FRR on many routers), and keep the ASNs and hold time in step:

```yaml
bgp:
  enabled: true
  peers:
    - name: router
      myASN: 64513
      peerASN: 64512
      peerAddress: 192.0.2.1
      holdTime: 30s
```

L2 and BGP can run side by side while you move from one to the other.

With `externalTrafficPolicy: Local` (balsa's Traefik), only nodes running an
endpoint announce the IP, and clients' source addresses are kept.

## Operating it

- The speakers use MetalLB's native BGP, not FRR (`speaker.frr.enabled:
  false`, `frrk8s.enabled: false`). It's lighter, but has no BFD: the hold time
  is how long the router keeps routing to a node that died without
  withdrawing its routes.
- The `metallb` app has `prune: false` because the chart owns the CRDs.
