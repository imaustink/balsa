# pocket-id

Single sign-on for the platform. [Pocket ID](https://pocket-id.org) is a
small OIDC provider with passkey sign-in, a single pod on SQLite (it uses about
128 MiB, where Keycloak would need gigabytes).
[pocket-id-operator](https://github.com/aclerici38/pocket-id-operator) manages
what's configured inside it (OIDC clients, user groups, APIs) from git.

Enabled by default. Requires cert-manager.

| App | What | Source |
|---|---|---|
| `pocket-id-operator` | The operator and its CRDs (namespace `pocket-id-operator`) | chart `pocket-id-operator` (OCI, `ghcr.io/aclerici38/charts`), defaults in [`values/pocket-id-operator.yaml`](values/pocket-id-operator.yaml) |
| `pocket-id` | Pocket ID: Deployment, PVC, Service, Ingress at `pocket-id.<domain>` | [`server/`](server/) |
| `pocket-id-config` | `PocketIDInstance` (pointing at the Pocket ID above), user groups, OIDC clients, APIs | [`config/`](config/) |

## Setup

1. Generate the two keys once and store them in the secret store at
   `pocket-id` (properties `ENCRYPTION_KEY` and `STATIC_API_KEY`), e.g. each
   `openssl rand -hex 32`. `ENCRYPTION_KEY` encrypts data in the database:
   never change it.
2. Once it's running, open `https://pocket-id.<domain>/setup` and register the
   admin's passkey. Then add people in the admin UI; they register their own
   passkeys.
3. Put people in groups (below), which decide who may sign in to what.

## Groups and clients

`pocket-id-config` creates a client for each balsa component that signs in
with Pocket ID, and the groups those clients allow:

| Client | Namespace (where its Secret is written) | Groups |
|---|---|---|
| `argocd`, `argocd-cli` | `argocd` (`argocd-oidc`), `pocket-id` | `argocd-admins`, `argocd-viewers` |
| `grafana` | `monitoring` (`grafana-oidc`) | `grafana-admins`, `grafana-viewers` |
| `vault` | `vault` (`vault-oidc`) | `vault-admins` |
| `oauth2-proxy` (every host behind oauth2-proxy: one wildcard callback, `https://*.<domain>/oauth2/callback`) | `oauth2-proxy` (`oauth2-proxy-oidc`) | `homelab-admins` |
| `zot` (off unless you enable it) | `pocket-id` | `registry-admins`, `registry-users` |

Members, and your own apps' groups, clients and APIs, go in your values for
`pocket-id-config` (`<config.path>/pocket-id-config/values.yaml`):

```yaml
groups:
  argocd-admins:
    users: [alice]            # Pocket ID usernames
  myapp-users:
    friendlyName: My App users
    users: [alice, bob]
clients:
  myapp:
    namespace: myapp          # the operator writes the client Secret here
    spec:
      clientID: myapp
      name: My App
      isPublic: false
      skipConsent: true
      launchUrl: https://myapp.example.com
      callbackUrls: [https://myapp.example.com/auth/callback]
      allowedUserGroups:
        - { name: myapp-users, namespace: pocket-id }
      accessTokenDurationMinutes: 60
      refreshTokenDurationMinutes: 43200
      secret:
        name: myapp-oidc
        keys:
          clientSecret: OIDC_CLIENT_SECRET
```

- Set the token lifetimes explicitly: the operator sends 0 for an unset field.
- A group without `users` leaves membership to Pocket ID's admin UI. The
  operator only removes members it added.
- Members are usernames, never `PocketIDUser` resources: a `PocketIDUser`
  writes a one-time sign-in link into its status, which anyone who can read it
  could use.
- Clients adopted from an existing Pocket ID keep their current secret with
  `secret: { enabled: false, storeClientSecret: false }`. Otherwise the
  operator mints a new one and the app breaks until it picks it up.
- Client specs are rendered as templates, so `{{ .Values.balsa.domain }}`
  works in them.
- Disable a balsa client or group you don't need with `enabled: false`.

Once a client or group is managed here, the operator reverts edits made in
Pocket ID's UI.

## Settings

`pocket-id` ([`server/values.yaml`](server/values.yaml)): `image.tag` (pinned:
raise it to upgrade, never lower it, as Pocket ID refuses to run against a
database a newer version migrated), `host`, `persistence`, `resources`,
`ingress.annotations`, `aliases.hosts` (other hostnames that redirect to the
real one; passkeys only work on the real hostname), `secret.externalSecret`.

`pocket-id-config` ([`config/values.yaml`](config/values.yaml)): `url`
(default `sso.issuer`, else `https://pocket-id.<domain>`), `groups`,
`clients`, `apis`, `extraObjects`.

## Operating

```sh
kubectl -n pocket-id get pocketidinstance,pocketidapi,pocketidusergroup,pocketidoidcclient
kubectl -n pocket-id-operator logs deploy/pocket-id-operator
```

The hostname is the issuer every client checks and the WebAuthn relying party
passkeys are bound to: changing it means everyone re-registers. Back up the
`pocket-id-data` volume (users and passkeys live there).
