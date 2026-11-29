# oauth2-proxy

[oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/) puts a Pocket ID
sign-in in front of web UIs that have no login of their own (Longhorn,
Prometheus, Alertmanager, ...). Requires the pocket-id component.

| App | Source | Namespace |
|---|---|---|
| `oauth2-proxy` | chart `oauth2-proxy` | `oauth2-proxy` |

Defaults: [`values/oauth2-proxy.yaml`](values/oauth2-proxy.yaml); your
overrides go in `<config.path>/oauth2-proxy/values.yaml`. The config file
(issuer, allowed domain) is built from the cluster config in the catalog
entry; to replace it, set `config.configFile` in the app's inline values.

## How it works

It never proxies traffic. A Traefik ForwardAuth middleware,
`oauth2-proxy-forward-auth@kubernetescrd`, asks it about every request to a
protected host:

- signed in: 202, and Traefik passes the request to the app, with
  `X-Auth-Request-User`, `-Email`, `-Preferred-Username` and `-Groups`;
- not signed in: a redirect to Pocket ID, which comes back to
  `https://<app host>/oauth2/callback`. oauth2-proxy's own Ingress routes
  `/oauth2` on every protected host to it, and it sets its session cookie on
  that host.

Only members of the Pocket ID group `homelab-admins` get in: Pocket ID refuses
everyone else (the client's allowed groups), and oauth2-proxy checks the
groups claim again. Sessions are re-checked with Pocket ID every 24 hours.

The cookie is per host on purpose. A cookie on the whole domain would also be
sent to any app running untrusted code (PR previews and the like), which could
replay it against a protected app.

## Protecting another app

A tenant app: `sso: proxy` in its app file does all of it
([adding an app](../../docs/adding-an-app.md#sign-in)).

Anything else, by hand:

1. On the app's Ingress:
   `traefik.ingress.kubernetes.io/router.middlewares: oauth2-proxy-forward-auth@kubernetescrd`
   (comma-separated with any others).
2. Route `/oauth2` on its host to oauth2-proxy: add the host to `ingress.hosts`
   here, or add an Ingress of your own in this namespace (host, path `/oauth2`,
   service `oauth2-proxy` port 80, `traefik.ingress.kubernetes.io/router.tls:
   "true"`, no certificate: Traefik serves the app's).

The callback needs nothing: the `oauth2-proxy` client in the pocket-id
component accepts `https://*.<domain>/oauth2/callback`, any host directly
under the domain (Pocket ID wildcards match one host label).

## Gotchas

- **If oauth2-proxy is down, every protected app returns 500.** Reach the app
  with `kubectl port-forward` meanwhile.
- **The pod won't start until pocket-id-operator has written
  `oauth2-proxy-oidc`.** On a fresh cluster it sits in
  `CreateContainerConfigError` until then and recovers on its own.
- **After rotating the client secret**, restart it:
  `kubectl -n oauth2-proxy rollout restart deploy/oauth2-proxy`.
- **Removing someone from `homelab-admins`** takes effect at their next
  sign-in, up to 24 hours later. To cut them off now, replace the cookie key,
  which signs everyone out. It's generated only once
  (`refreshPolicy: CreatedOnce`), so delete the ExternalSecret, let Argo CD
  recreate it, then restart:
  ```sh
  kubectl -n oauth2-proxy delete externalsecret oauth2-proxy-cookie
  # once the new Secret exists:
  kubectl -n oauth2-proxy rollout restart deploy/oauth2-proxy
  ```
