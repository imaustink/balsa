# cert-manager

TLS certificates from Let's Encrypt, with [cert-manager](https://cert-manager.io).

| App | What | Source |
|---|---|---|
| `cert-manager` | The controller, webhook and CRDs | chart `cert-manager` (jetstack), defaults in [values/cert-manager.yaml](values/cert-manager.yaml) |
| `cert-manager-config` | The ClusterIssuers, and the Route 53 credentials for DNS-01 | [config/](config/) |

The webhook runs **2 pods** on different nodes with a PodDisruptionBudget:
the API server refuses every cert-manager request while the webhook is
unreachable, so one pod would make a single node's loss stop issuance and
renewals. `webhook.replicaCount: 1` in your values goes back to one.

## Issuers

- **`letsencrypt-prod`**: HTTP-01, solved through the ingress controller
  (`ingress.className`). What almost every Ingress uses:
  `cert-manager.io/cluster-issuer: letsencrypt-prod`.
- **`letsencrypt-dns01`**: DNS-01 through Route 53, for the zones in
  `dns.zones` (default: `[domain]`). Needed for wildcard certificates, and for
  names Let's Encrypt can't reach over HTTP (LAN-only names).

Both register with `acme.email`.

## Settings

From the cluster config: `acme.email` (required), `acme.server`,
`ingress.className`, `dns.zones`, `dns.aws.region`, `secretStore`.

`cert-manager-config` values ([config/values.yaml](config/values.yaml)):

| Key | Default | |
|---|---|---|
| `http01.enabled` | `true` | the HTTP-01 issuer |
| `dns01.enabled` | `true` | the DNS-01 issuer and its credentials |
| `dns01.route53.credentials.remoteKey` | `aws/cert-manager-route53` | secret store key with `access-key-id` and `secret-access-key` |
| `dns01.route53.iam.create` | `false` | create the IAM user and policy with the [ack](../ack/) component |
| `extraObjects` | `[]` | your own objects, in this Application |

## Credentials for DNS-01

An IAM user allowed `route53:GetChange`, `route53:ChangeResourceRecordSets`,
`route53:ListResourceRecordSets` and `route53:ListHostedZonesByName`. With
the ack component on and `dns01.route53.iam.create: true`, balsa creates the
user and policy; ACK doesn't create access keys, so create one by hand and
store it:

```sh
aws iam create-access-key --user-name cert-manager-route53
# then write access-key-id and secret-access-key to aws/cert-manager-route53
```

## Upgrading

cert-manager doesn't support skipping minor versions: move
`components.cert-manager.apps.cert-manager.targetRevision` one minor at a time,
and read each release's notes (1.18 rotates private keys on renewal by
default; 1.19 rejects HTTP-01 solvers that set more than one of
class/ingressClassName/name).

The CRDs are installed by the chart with `crds.keep: true`, and the app syncs
with `prune: false`: removing the component never deletes your certificates.
