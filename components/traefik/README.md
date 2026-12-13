# traefik

k3s ships [Traefik](https://traefik.io) as its ingress controller. balsa
keeps it and configures it, rather than installing another one.

| App | What | Settings |
| --- | --- | --- |
| `traefik-config` | A `HelmChartConfig` for k3s's Traefik, and the shared middlewares | [`config/values.yaml`](config/values.yaml); yours in `<config.path>/traefik-config/values.yaml` |

## What it sets

- **Two replicas on different nodes**, with a PodDisruptionBudget, so a node
  restart doesn't take every site down.
- **`externalTrafficPolicy: Local`**, which keeps clients' real source
  addresses. The `lan-only` middleware depends on it: with `Cluster`, every
  request appears to come from a node address inside the LAN.
- `helmChartConfig.loadBalancerIP` pins Traefik's IP (MetalLB), for example
  the address your router forwards 80/443 to.
- `helmChartConfig.valuesContent` replaces the generated values entirely, if
  you need your own.

## Middlewares

| Reference | What |
| --- | --- |
| `default-redirect-https@kubernetescrd` | HTTP to HTTPS, permanent |
| `kube-system-lan-only@kubernetescrd` | Allows only `network.lanCIDRs`, `network.podCIDR` and `lanOnly.extraSourceRanges`, or exactly `lanOnly.sourceRanges` when that is set |

**A LAN-only name needs `lan-only`.** Traefik routes by Host header, so if
your router forwards 80/443 to Traefik, a name that only resolves on the LAN
is still reachable from the internet by anyone who sends that Host header.
Attach the middleware to every private Ingress:

```yaml
traefik.ingress.kubernetes.io/router.middlewares: default-redirect-https@kubernetescrd,kube-system-lan-only@kubernetescrd
```

Requests from inside the LAN to your public address (hairpin NAT) arrive from
the router's LAN address, so they're allowed. That includes anything that can
reach the internet from a network the router hairpins for, pods with an egress
policy that admits only public addresses among them: through your public
address they reach the LAN-only names. If a LAN-only name's DNS record points
straight at Traefik's LAN address, nothing needs the hairpin path to reach
it, and you can leave the router's addresses out with `lanOnly.sourceRanges`:
Traefik can't exclude an address from a range, so list the networks without
it, e.g. `192.0.2.0/24` minus a router at `192.0.2.1`:

```yaml
lanOnly:
  sourceRanges:
    - 192.0.2.0/32
    - 192.0.2.2/31
    - 192.0.2.4/30
    - 192.0.2.8/29
    - 192.0.2.16/28
    - 192.0.2.32/27
    - 192.0.2.64/26
    - 192.0.2.128/25
    - 10.42.0.0/16   # the pod network, which the default list includes
```

**`lan-only` is a second layer, never the only one.** It trusts the source
address Traefik sees, and the router's own LAN address is usually inside the
allowlist. A router that source-NATs forwarded connections (some do when the
forward target is outside every network they're configured with, such as a
MetalLB address announced over BGP) makes every internet client look like
the router, and the allowlist then admits everyone. So every LAN-only name
also needs a login: the app's own strong one, or the oauth2-proxy sign-in
(`oauth2-proxy-forward-auth@kubernetescrd`, or `sso: proxy` for an app).
balsa's own LAN-only UIs (Longhorn, Prometheus, Alertmanager, Vault) get the
sign-in whenever the oauth2-proxy component is on.

To see what Traefik sees, look at the client addresses an app logs for
requests you know came from the internet (a GitHub webhook, a phone off
WiFi). If they're all the router's LAN address, `lan-only` isn't protecting
anything; fix the router's NAT.
