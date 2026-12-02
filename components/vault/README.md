# vault

[HashiCorp Vault](https://developer.hashicorp.com/vault), run by the
[Bank-Vaults](https://bank-vaults.dev) operator: the secret store External
Secrets reads from.

| App | Source | Namespace |
|---|---|---|
| `vault-operator` | chart `vault-operator` (OCI, `ghcr.io/bank-vaults/helm-charts`) | `vault` |
| `vault` | [`chart/`](chart/) (balsa chart) | `vault` |

`vault` needs `vault-operator`'s CRD first and retries until it exists.
Settings: [`chart/values.yaml`](chart/values.yaml); your overrides go in
`<config.path>/vault/values.yaml`.

## What you get

- **3 pods with integrated Raft storage**, one per node. Each Raft volume is a
  single-replica Longhorn volume (`longhorn-single`): Raft already keeps three
  copies. A PodDisruptionBudget (`podDisruptionBudget.maxUnavailable: 1`)
  keeps drains from taking down more than the one member Raft can lose.
  Vault's own container is sized by `resources`; the Bank-Vaults unsealer
  sidecar and the configurer by `bankVaultsResources`.
- **Auto-unseal** from the Secret `vault/vault-unseal-keys` (5 shares,
  threshold 3), written at init by the Bank-Vaults unsealer. **Anyone who can
  read Secrets in the `vault` namespace can read everything in Vault.**
- **TLS** with a CA the operator generates into `vault/vault-tls` (`ca.crt`
  is what clients trust).
- **Configuration as code:** the KV v2 engine, policies and auth roles under
  `externalConfig` are applied by the Bank-Vaults configurer and kept in sync.
  `purgeUnmanagedConfig` (off by default) also removes what isn't declared;
  `audit` adds audit devices (none by default).
  - `external-secrets`: read-only on the KV engine, for External Secrets.
  - `ops` (`ops.name`): read and write the KV engine, no deletes, nothing
    else. For people and scripts instead of the root token.
  - `vault-snapshot`: read the Raft snapshot endpoint, nothing else.
  - OIDC sign-in with Pocket ID: members of `oidc.adminGroup` (`vault-admins`)
    get the `ops` policy.
- **The UI and API** at `https://vault.<domain>`, LAN only (the
  `kube-system-lan-only` middleware) and, when the oauth2-proxy component is
  on, behind its Pocket ID sign-in too (`ui.forwardAuth`, default `auto`).
  Certificate over DNS-01.
- **Nightly Raft snapshots** to the backup bucket under `vault/`, newest 30
  kept.

## Using Vault

In the UI, sign in with method **OIDC**. From a terminal:

```sh
vault login -method=oidc          # with VAULT_ADDR=https://vault.<domain>
# The CLI can't pass the oauth2-proxy sign-in (ui.forwardAuth); with it on,
# go through a port-forward instead:
#   kubectl -n vault port-forward svc/vault 8200 &
#   export VAULT_ADDR=https://127.0.0.1:8200 VAULT_TLS_SERVER_NAME=vault.vault VAULT_SKIP_VERIFY=true
# or, with cluster access and no browser:
TOKEN=$(kubectl -n vault create token ops --audience vault)
vault write auth/kubernetes/login role=ops jwt="$TOKEN"
```

With cluster access, balsa's [`tools/vault-token`](../../tools/vault-token)
does the exchange and prints a short-lived `ops` token on stdout (`--role`
if you renamed `ops.name`), and [`tools/vault-put`](../../tools/vault-put)
writes a secret without its values touching your shell history, the screen
or a command line (prompted, `name=@FILE`, or `name=random`); it prints only
the field names and version afterwards:

```sh
tools/vault-put myapp/db username password
tools/vault-put --merge --copy secret argocd/github-webhook secret=random
```

Never paste secret values on a command line: `vault kv put secret/myapp/db
password=-` reads from stdin. Then reference it from an ExternalSecret (see
the external-secrets component).

**Checking what Vault holds against git** (before turning on
`purgeUnmanagedConfig`, say) needs no root token: `auditRole.enabled: true`
adds a read-only role (named `auditRole.name`, default `audit`) that reads
auth methods and their roles, secret engines, policies and audit devices,
and no secret values. `tools/vault-token --role audit` gets its token.

The OIDC client secret comes from the pocket-id component (Secret
`vault/vault-oidc`). It's optional for the configurer, so everything else is
applied before it exists. Once it does, restart the configurer:
`kubectl -n vault rollout restart deploy/vault-configurer`.

## Unsealing and disaster recovery

**Keep a copy of `vault-unseal-keys` outside the cluster** (a password
manager). The snapshots are encrypted with these keys and are useless without
them.

Restoring onto a fresh cluster:

1. Bootstrap Argo CD. It needs your config repo's credentials by hand at
   first, since the Vault that serves them isn't restored yet.
2. Before Vault starts, recreate `vault/vault-unseal-keys` from your copy, so
   the operator unseals with the old keys instead of initializing new ones.
3. Download the newest snapshot from `<bucket>/vault/` and run
   `vault operator raft snapshot restore -force <file>`.

## Gotchas

- The operator's default liveness probe treats "not initialized" and "sealed"
  as dead, with a 1 s timeout. On slow hardware it can kill Vault in the middle
  of `vault operator init`, after the keys were generated but before they were
  stored, and that Vault has to be wiped. The chart overrides the probe.
- A Raft join can stall with the joining pod showing "security barrier not
  initialized". Deleting that pod (not its volume) makes it rejoin.
- The snapshot upload uses rclone, not aws-cli: `amazon/aws-cli` images need
  ARMv8.2, and a Raspberry Pi 4 is ARMv8.0.
- The snapshot Secret's keys must match `snapshot.rcloneRemote`
  (`RCLONE_CONFIG_<REMOTE>_*`); the external-secrets component's default
  backup target for Vault already does.
- There's no resources finalizer on the Application: deleting it never
  deletes Vault or its Raft volumes.
