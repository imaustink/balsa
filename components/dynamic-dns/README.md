# dynamic-dns

[dynamic-dns-operator](https://github.com/imaustink/dynamic-dns-operator)
keeps DNS records on the cluster's public IPv4 address, for a cluster behind
a home connection whose address the ISP can change. Optional
(`enabled: false` by default).

A `DynamicDNSRecord` names a record. The operator learns the public address
over DNS: it asks Google, OpenDNS and Cloudflare at their own servers
(`o-o.myaddr.l.google.com`, `myip.opendns.com`, `whoami.cloudflare`) and
takes the answer a majority agrees on. It writes that address into an
external-dns `DNSEndpoint` of the same name, so the
[external-dns](../external-dns/) component publishes it like every other
record, and stays the only writer to the zone. A failed check (no quorum, an
address that isn't public) never takes the record down: it keeps its last
address and says why in its `Ready` condition.

One app, `dynamic-dns-operator`, in namespace `dynamic-dns`, from the chart
the operator publishes, with balsa's defaults in
[`values/dynamic-dns-operator.yaml`](values/dynamic-dns-operator.yaml).

## Enable it

```yaml
# cluster config
components:
  dynamic-dns:
    enabled: true
```

Then add records. Either in the app's values (applied with the CRD, in one
sync):

```yaml
# <config.path>/dynamic-dns-operator/values.yaml
records:
  - name: home
    namespace: external-dns
    dnsName: home.example.com
```

or as `DynamicDNSRecord` objects anywhere in your config repo, next to your
other records:

```yaml
apiVersion: dns.imaustink.github.io/v1alpha1
kind: DynamicDNSRecord
metadata:
  name: home
  namespace: external-dns
spec:
  dnsName: home.example.com
```

An app that holds such an object syncs only once the CRD exists: enable the
component first, then add the record.

Other names follow the address as CNAMEs to the dynamic one; a CNAME is an
ordinary `DNSEndpoint`.

```console
$ kubectl get ddns -A
NAMESPACE      NAME   DNS NAME           ADDRESS        READY   CHANGED   AGE
external-dns   home   home.example.com   203.0.113.10   True    3d        40d
```

## Moving a static record over

If a `DNSEndpoint` already publishes the name with a fixed address, don't
swap them in one change: between the old endpoint's prune and the new one's
creation, external-dns (`policy: sync`) may delete the record.

1. Add the `DynamicDNSRecord` under a different name than the old
   `DNSEndpoint`, and wait for `Ready=True` with the same address. Both
   endpoints now ask for the same record; external-dns changes nothing.
2. Remove the old `DNSEndpoint`.

## What's derived

From the cluster config ([catalog](../../charts/bootstrap/catalog/dynamic-dns.yaml)):

- `priorityClassName`, when the cluster sets one;
- with [monitoring](../monitoring/): `metrics.enabled`, a ServiceMonitor, and
  the `DynamicDNSRecordNotReady` alert (a record couldn't follow the address
  for 30 minutes).

## Bend it

- **Other resolvers, or a different quorum:** per record, `spec.resolvers`
  (`name`, `server`, `query`, `type` `A`/`TXT`, `class` `IN`/`CH`) and
  `spec.quorum`. Ask authoritative servers, not a recursive resolver: a
  recursive resolver answers with its own address.
- **How often:** `spec.interval` (default `5m`). A check is three small UDP
  queries.
- **An external-dns label filter, or provider settings:**
  `spec.endpoint.labels`, `.annotations` and `.providerSpecific` go onto the
  `DNSEndpoint` as is (e.g. `external-dns.alpha.kubernetes.io/cloudflare-proxied`).
- **A private address on purpose** (a lab whose "public" side is another
  private network): `spec.allowPrivateAddresses: true`.
- **Anything else in the chart:** your values file, or
  `components.dynamic-dns.apps.dynamic-dns-operator.values`. Chart values:
  [values.yaml](https://github.com/imaustink/dynamic-dns-operator/blob/main/charts/dynamic-dns-operator/values.yaml).
- **Newer operator releases:** `apps.dynamic-dns-operator.targetRevision`, a
  version or a semver range such as `"0.*"`.

## Requirements

- external-dns reading `DNSEndpoint`s (balsa's does: `sources: [crd]`).
- Outbound DNS, UDP and TCP 53, from the operator's pod to
  `ns1.google.com`, `resolver1.opendns.com` and `1.1.1.1`. A router that
  redirects all port-53 traffic to a local resolver breaks the check; the
  record then reports `NoQuorum` and keeps its address.
- IPv4 only (`A` records). Behind CGNAT there's no public address to
  publish; the record reports `NotPublic`.

## Operate it

```sh
kubectl get ddns -A                                  # address, Ready, last change
kubectl -n <ns> describe ddns <name>                 # what each resolver answered, why not Ready
kubectl -n <ns> get events --field-selector reason=AddressChanged
```
