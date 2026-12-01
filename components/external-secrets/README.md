# external-secrets

[External Secrets Operator](https://external-secrets.io): every Secret on the
cluster comes from the secret store (Vault, by default) through an
`ExternalSecret`. No secret value is ever in git.

| App | Source | Namespace |
|---|---|---|
| `external-secrets` | chart `external-secrets` | `external-secrets` |
| `external-secrets-config` | [`config/`](config/) (balsa chart) | `external-secrets` |

The chart's webhook runs **2 pods** on different nodes with a
PodDisruptionBudget ([values/external-secrets.yaml](values/external-secrets.yaml)):
the API server refuses ExternalSecret and SecretStore changes while it's
unreachable, which fails the sync of every app that has one. Your overrides:
`<config.path>/external-secrets/values.yaml`.

## external-secrets-config

[`config/values.yaml`](config/values.yaml) documents every setting. Your
overrides: `<config.path>/external-secrets-config/values.yaml`.

- **The ClusterSecretStore** (named `secretStore.name` from the cluster
  config, `vault` by default): Vault's KV v2 engine at `secret/`, logged in to
  with Vault's Kubernetes auth method as External Secrets' own ServiceAccount
  (role `external-secrets`, read-only, created by the vault component).
  ExternalSecrets name paths without the mount:

  ```yaml
  remoteRef: { key: myapp/db, property: password }   # Vault: secret/myapp/db
  ```

- **`backups`**: the backup bucket's S3 credentials, copied into every
  namespace that backs up (Longhorn, Vault snapshots, each CloudNativePG
  cluster). One secret-store key (`backups.remoteKey`) with the properties
  `access_key_id`, `secret_access_key`, `endpoint` and `bucket`. Rotate by
  writing the new value there: every copy follows within the refresh interval.
- **`pocketId`**: Pocket ID's `ENCRYPTION_KEY` (must never change: a different
  key makes Pocket ID's data unreadable) and `STATIC_API_KEY` (for
  pocket-id-operator).
- **`argocdWebhook`**, **`argocdRepositories`**: Argo CD's GitHub webhook
  secret and private-repo credentials (GitHub Apps).
- **`extractSecrets`**: a whole secret-store key as a Secret, e.g. an AWS
  credentials file for external-dns or ACK.
- **`extraObjects`**: anything else.

These Secrets live in this one Application, whatever namespace they're for,
so a component can be moved or re-synced without its Secrets flickering.
There's no resources finalizer: deleting the Application never deletes the
Secrets apps use.

## Operating it

```sh
kubectl get clustersecretstore vault             # STATUS Valid, READY True
kubectl get externalsecrets -A                   # every one should be SecretSynced
kubectl -n <ns> describe externalsecret <name>   # why one isn't
# re-read everything from the store now:
kubectl annotate externalsecret -A --all force-sync=$(date +%s) --overwrite
```

An ExternalSecret whose key doesn't exist in the store yet reports
`SecretSyncedError` and leaves any existing Secret alone, so you can add the
ExternalSecret first and the value after.
