# ack

[AWS Controllers for Kubernetes](https://aws-controllers-k8s.github.io/community/)
for S3 and IAM: S3 buckets and IAM users and policies are declared as
Kubernetes resources, in git next to the app that uses them. The
cert-manager component uses it for its Route 53 DNS-01 user
(`dns01.route53.iam.create`).

Optional: off by default. Enable with `components.ack.enabled: true`.

| App | What | Source |
|---|---|---|
| `ack-s3-controller` | S3 controller (`s3.services.k8s.aws`: `Bucket`, ...), namespace `ack-system` | chart `s3-chart` (OCI, `public.ecr.aws/aws-controllers-k8s`), defaults in [`values/ack-s3-controller.yaml`](values/ack-s3-controller.yaml) |
| `ack-iam-controller` | IAM controller (`iam.services.k8s.aws`: `User`, `Policy`, `Role`, ...), namespace `ack-system` | chart `iam-chart`, defaults in [`values/ack-iam-controller.yaml`](values/ack-iam-controller.yaml) |

## Setup

Both controllers read static credentials from the Secret
`ack-system/ack-aws-credentials`, key `credentials`, an AWS shared-credentials
file:

```ini
[default]
aws_access_key_id = AKIA...
aws_secret_access_key = ...
```

Create an IAM user allowed to manage S3 and IAM, store that file in your
secret store, and sync it with an ExternalSecret:

```yaml
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: ack-aws-credentials
  namespace: ack-system
spec:
  refreshInterval: 1h
  secretStoreRef: { kind: ClusterSecretStore, name: vault }
  target:
    name: ack-aws-credentials
    creationPolicy: Owner
  dataFrom:
    - extract: { key: aws/ack }    # a `credentials` property holding the file
```

## Notes

- ACK never creates IAM access keys. A `User` gets its policies attached;
  mint the key by hand (`aws iam create-access-key --user-name ...`) and store
  it in the secret store.
- The controllers watch every namespace (`watchNamespace: ""`).
- Region: `aws.region` in each app's values (default `us-east-1`).
- **How fast drift is put back.** ACK re-reads each resource from AWS every
  `reconcile.defaultResyncPeriod` seconds, 10 hours by the charts' default:
  a policy edited by hand in the console stays wrong that long. For a few
  dozen resources, 15 minutes costs a handful of API calls:

  ```yaml
  components:
    ack:
      apps:
        ack-iam-controller: { values: { reconcile: { defaultResyncPeriod: 900 } } }
        ack-s3-controller: { values: { reconcile: { defaultResyncPeriod: 900 } } }
  ```

- **Keep the guard rails out of ACK.** The identity ACK runs as, and
  anything that guards against a compromised controller (an audit trail, a
  bucket policy that blocks deletes), shouldn't be ACK resources: to manage
  them, ACK's credentials would need the power to switch them off. Apply
  those by hand (OpenTofu, say) and watch them for drift (the
  `tofu-controller` component's `planOnly` stacks).
