# Getting started

From a running k3s cluster to balsa managing it. Plan on an hour, most of it
waiting for certificates and DNS.

## What you need

- A k3s cluster and `kubectl` access to it. Nodes may be arm64 (Raspberry Pi
  4 and up) or amd64. If you want k3s on a highly available external Postgres
  datastore, set that up first with [modules/k3s-patroni](../modules/k3s-patroni/).
- `helm` 3.x on the machine you bootstrap from.
- A domain with DNS in Route 53 (for external-dns and wildcard certificates).
- An S3-compatible bucket for backups (Cloudflare R2, AWS S3, MinIO, ...).
- A git repo of your own for the config. Private is fine.

## 1. Write the cluster config

Copy [cluster.example.yaml](../cluster.example.yaml) to `balsa/cluster.yaml`
in your config repo. Fill in `config.repoURL`, `domain`, `acme.email`,
`network.lanCIDRs`, `backups.s3`, and the address pool under
`components.metallb`. Switch off what you don't want:

```yaml
components:
  longhorn: { enabled: false }   # e.g. you already have storage
```

As it grows, split it: list more files under `config.files` (for example
`cluster.d/monitoring.yaml`, holding just that component's `components:`
entry) and they're merged over `cluster.yaml` in order. Values you set there
override everything balsa derives.

Every key, with its default, is in
[charts/bootstrap/values.yaml](../charts/bootstrap/values.yaml); each
component's settings are in its README under [components/](../components/).

Check it renders:

```sh
pip install -r tools/requirements.txt
tools/render bootstrap -f ../homelab/balsa/cluster.yaml
```

Commit and push the config repo. Argo CD reads it from git, not from your
disk.

## 2. Bootstrap

```sh
./bootstrap.sh --config ../homelab/balsa/cluster.yaml --context my-cluster
```

For a private config repo, add `--repo-token-file` with a file holding a
GitHub token that can read it. The script installs Argo CD and applies the
root Application; Argo CD then installs every enabled component. Components
that depend on others' CRDs retry until those exist, so expect a few minutes of
red before everything is green:

```sh
kubectl -n argocd get applications
```

## 3. Vault and secrets

The vault component runs Vault with the Bank-Vaults operator, which
initializes and unseals it. Then write the secrets your components read
(each component's README lists its own):

| Secret store key (default) | Used by |
|---|---|
| `backups/s3` | CNPG, Longhorn and Vault backups to S3 ([external-secrets](../components/external-secrets/)) |
| `aws/cert-manager-route53` | cert-manager DNS-01 for wildcard certificates (`access-key-id`, `secret-access-key`) |
| `aws/external-dns` | external-dns (Route 53) |
| `grafana/admin` | Grafana's admin user ([monitoring](../components/monitoring/)) |
| `argocd/github-webhook` | Argo CD push webhooks (optional) |
| `ntfy/alertmanager` | Alertmanager's ntfy token, with ntfy on |
| `k3s/join-token` | system-upgrade-controller Plans, when on |
| `postgres/operator` | k3s-patroni's database operator, when on |

The keys are settings: every component's README says where to change them.

See [components/vault](../components/vault/) for initialization, unseal keys
and how to get a token.

## 4. DNS and sign-in

Point your domain's records at the ingress controller's LoadBalancer address
(the first address in the MetalLB pool unless you pinned another) with
DNSEndpoint resources (see [components/external-dns](../components/external-dns/)).
Then open `https://pocket-id.<domain>`, register the first user with a
passkey, and add yourself to the admin groups for Argo CD and Grafana.

## Upgrading

Change `balsa.targetRevision` in your cluster config to a newer tag and push.
Read the release notes first: a component's chart upgrade can need steps of
its own.
