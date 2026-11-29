# zot

A private container registry: [zot](https://zotregistry.dev), a single
binary OCI registry with a web UI, per-repository access rules and OIDC
sign-in. It uses far less memory than Harbor.

Optional: off by default. Enable with `components.zot.enabled: true`. Requires
cert-manager; sign-in uses the pocket-id component.

| App | What | Source |
|---|---|---|
| `zot` | zot StatefulSet with a volume for the image store, Service, Ingress (namespace `zot`) | chart `zot` from `https://zotregistry.dev/helm-charts`, defaults in [`values/zot.yaml`](values/zot.yaml) |

## Setup

1. Write `<config.path>/zot/values.yaml` in your config repo, starting from
   [`example-values.yaml`](example-values.yaml): hostnames, TLS, and
   `config.json` (external URL, Pocket ID issuer, access rules).
2. In `pocket-id-config`'s values, enable the `zot` client and the
   `registry-admins` and `registry-users` groups, and add people to them.
3. Create the ExternalSecret `zot-auth` (namespace `zot`) with three files,
   for example from one secret-store entry holding `ciPassword`,
   `clusterPassword`, `oidcClientSecret`, `sessionHashKey` and
   `sessionEncryptKey`:

   ```yaml
   target:
     template:
       engineVersion: v2
       data:
         htpasswd: |
           {{ htpasswd "ci" .ciPassword "bcrypt" }}
           {{ htpasswd "cluster" .clusterPassword "bcrypt" }}
         oidc-credentials.json: '{"clientid":"zot","clientsecret":{{ .oidcClientSecret | toJson }}}'
         # encryptKey must be 16, 24 or 32 bytes (AES).
         session-keys.json: '{"hashKey":{{ .sessionHashKey | toJson }},"encryptKey":{{ .sessionEncryptKey | trunc 32 | toJson }}}'
   ```

4. Enable the component.

## Using it

- People sign in to the web UI with Pocket ID. Their zot username is their
  Pocket ID username and their groups are their Pocket ID groups, refreshed at
  each UI sign-in.
- On the command line (docker, podman, helm, oras), create an API key in the
  UI (user menu, API Keys): `docker login registry.example.com -u <username>
  -p <api key>`. A key acts with the groups you had at your last UI sign-in.
- Machines use the local htpasswd accounts: `ci` pushes, `cluster` pulls.

zot's default per-request timeout is 60 seconds, which cuts off large layers;
the example config raises it to 2 hours.
