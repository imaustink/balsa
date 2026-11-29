# external-dns

[external-dns](https://kubernetes-sigs.github.io/external-dns/) writes DNS
records to Route 53. One app, `external-dns`: the upstream chart in namespace
`external-dns`, with balsa's defaults in
[`values/external-dns.yaml`](values/external-dns.yaml).

## How records are declared

Only from **`DNSEndpoint`** resources (source `crd`). Records are not inferred
from Ingresses or Services, and `external-dns.alpha.kubernetes.io/*`
annotations do nothing. Declaring each record keeps cert-manager's HTTP-01
solver Ingress from producing an A record that fights a CNAME you want.

```yaml
apiVersion: externaldns.k8s.io/v1alpha1
kind: DNSEndpoint
metadata:
  name: example-com
  namespace: external-dns
spec:
  endpoints:
    - dnsName: grafana.example.com
      recordType: CNAME
      targets: [home.example.com]
```

Keep your records in your config repo, deployed by an Application of your own.

## Ownership and deletes

The policy is `sync`: the zone follows the DNSEndpoints, **including
deletes**. A record you remove from them is deleted from Route 53. external-dns
only touches records it owns, marked by a TXT record
`_externaldns.<type>-<name>` containing its `txtOwnerId`; everything else in
the zone is left alone.

- To take over a record made by hand, create its ownership TXT first, then
  add the DNSEndpoint.
- Don't change `txtOwnerId` on a running cluster: every record it owns becomes
  someone else's, and is never updated or deleted again.

## Settings

From the cluster config: `dns.provider` (`aws`), `dns.zones` (the zones it
may touch; defaults to `[domain]`) and `dns.aws.region`.

Credentials: a shared credentials file in Secret
`external-dns/external-dns-aws-credentials`, key `credentials`, for an IAM user
allowed `route53:ChangeResourceRecordSets` and `ListResourceRecordSets` on the
zone and `ListHostedZones`. Create it with an ExternalSecret, for example:

```yaml
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: external-dns-aws-credentials
  namespace: external-dns
spec:
  secretStoreRef: { kind: ClusterSecretStore, name: vault }
  target:
    template:
      data:
        credentials: |
          [default]
          aws_access_key_id = {{ .id }}
          aws_secret_access_key = {{ .secret }}
  data:
    - secretKey: id
      remoteRef: { key: aws/external-dns, property: access-key-id }
    - secretKey: secret
      remoteRef: { key: aws/external-dns, property: secret-access-key }
```

## Operating it

- What it would change: `kubectl -n external-dns logs deploy/external-dns`
  (every minute, and on each DNSEndpoint change).
- A record that won't update usually belongs to another owner, or has no
  ownership TXT.
