# balsa

A lightweight homelab platform for k3s.

balsa turns a bare k3s cluster into a small, self-hosted cloud: TLS, DNS,
single sign-on, secrets, storage, Postgres, load balancing, monitoring and
safe node reboots, all deployed and kept in sync from git by Argo CD. It's
built for modest hardware (a shelf of Raspberry Pis, a mini PC or two), so it
picks the light option at every layer:

| Instead of | balsa uses |
|---|---|
| upstream Kubernetes, Talos, etcd | k3s (optionally on an external Postgres datastore with Patroni) |
| a hypervisor (Proxmox) | bare metal |
| Keycloak | [Pocket ID](https://pocket-id.org) (passkeys, OIDC) |
| Harbor | [zot](https://zotregistry.dev) |
| a cloud secret manager | Vault (Bank-Vaults) + External Secrets |
| a cloud load balancer | MetalLB (L2 or BGP) + k3s's Traefik |

Every component can be switched off. Bring your own cluster: balsa starts at
"k3s is running and `kubectl` works".

## How it works

```
your config repo                         balsa (this repo)
  balsa/cluster.yaml   ──values──▶  charts/bootstrap ──renders──▶ one Argo CD Application per app
  balsa/<app>/values.yaml ──overrides──▶   components/<component>/ (charts, defaults)
```

You keep one file, `cluster.yaml`, in a repo of your own: your domain, your
LAN, where backups go, which components you want, and any per-app overrides.
A root Application points Argo CD at balsa's bootstrap chart with that file,
and the chart renders an Application for every app of every enabled
component. Upgrading balsa means changing `balsa.targetRevision`.

## Components

| Component | What it does | Default |
|---|---|---|
| [argocd](components/argocd/) | GitOps: deploys everything, manages itself | on |
| [cert-manager](components/cert-manager/) | Let's Encrypt certificates (HTTP-01, DNS-01 for wildcards) | on |
| [external-dns](components/external-dns/) | DNS records from DNSEndpoint resources (Route 53) | on |
| [dynamic-dns](components/dynamic-dns/) | Keeps DNS records on the cluster's public IP when the ISP changes it | off |
| [external-secrets](components/external-secrets/) | Secrets from the secret store into Kubernetes | on |
| [vault](components/vault/) | The secret store: Vault, run by the Bank-Vaults operator, snapshots to S3 | on |
| [traefik](components/traefik/) | Configures k3s's bundled Traefik: HTTPS redirect, LAN-only middleware | on |
| [coredns](components/coredns/) | Keeps k3s's bundled CoreDNS at 2+ replicas, with a PodDisruptionBudget | off |
| [metallb](components/metallb/) | LoadBalancer IPs on bare metal (L2 or BGP) | on |
| [longhorn](components/longhorn/) | Replicated block storage, backups to S3 | on |
| [local-path](components/local-path/) | Local-disk volumes for workloads that replicate themselves (CloudNativePG) | off |
| [cloudnative-pg](components/cloudnative-pg/) | Postgres for apps, backups to S3 (Barman Cloud plugin) | on |
| [pocket-id](components/pocket-id/) | Single sign-on with passkeys; OIDC clients as Kubernetes resources | on |
| [oauth2-proxy](components/oauth2-proxy/) | Sign-in in front of apps that have none | on |
| [monitoring](components/monitoring/) | Prometheus, Alertmanager, Grafana, and alert rules for the platform | on |
| [kured](components/kured/) | Reboots nodes after updates, one at a time, inside a window | on |
| [tenants](components/tenants/) | Your apps, one file each: bring your own chart or manifests, or describe a simple app ([adding an app](docs/adding-an-app.md)) | on |
| [console](components/console/) | A live isometric view of the cluster; provisions apps by opening pull requests | off |
| [kube-vip](components/kube-vip/) | A floating IP for the Kubernetes API | off |
| [ntfy](components/ntfy/) | Push notifications (an Alertmanager receiver) | off |
| [blocky](components/blocky/) | The LAN's DNS server, configured from git; its API behind the sign-in | off |
| [zot](components/zot/) | Container registry with SSO | off |
| [ack](components/ack/) | AWS Controllers for Kubernetes (S3, IAM) | off |
| [tofu-controller](components/tofu-controller/) | OpenTofu stacks from git, re-applied on an interval (GitHub, Cloudflare, ...) | off |
| [reloader](components/reloader/) | Restarts workloads that opt in when their Secrets or ConfigMaps change | off |
| [gitops-drift](components/gitops-drift/) | A daily scan for objects nothing in git accounts for, with an alert | off |
| [system-upgrade-controller](components/system-upgrade-controller/) | k3s and OS upgrades as Plans | off |
| [aktis](components/aktis/) | Aktis, a Kubernetes-native agent platform, and its catalog of Tools, Skills and Agents | off |
| [managed-macs](components/managed-macs/) | Manage Macs from the cluster with skiff: packages, settings, files, SSH as custom resources | off |
| [k3s-patroni](components/k3s-patroni/) | For a k3s datastore on Patroni: Postgres gateway and database operator | off |

Optional module: [k3s on Patroni](modules/k3s-patroni/), Ansible for running
k3s servers on an external, highly available Postgres datastore.

## Getting started

[docs/getting-started.md](docs/getting-started.md). In short:

1. Copy [cluster.example.yaml](cluster.example.yaml) to `balsa/cluster.yaml`
   in a git repo of your own and fill it in.
2. `./bootstrap.sh --config path/to/balsa/cluster.yaml`
3. Initialize Vault, write the secrets your components need, point DNS at the
   ingress address.
4. Add your apps, one file each, in `apps/` ([adding an app](docs/adding-an-app.md)).
   An app with a chart or manifests of its own points at them:

   ```yaml
   name: podinfo
   chart: { repoURL: https://stefanprodan.github.io/podinfo, name: podinfo, version: 6.9.2 }
   ```

   A new, simple app can be described instead, and balsa writes the rest:

   ```yaml
   name: whoami
   image: traefik/whoami:v1.11.0
   port: 80
   host: whoami       # https://whoami.<domain>, with TLS and DNS
   ```

## Docs

- [Getting started](docs/getting-started.md)
- [Adding an app](docs/adding-an-app.md): one file per app, your own chart or manifests, or the app interface
- [The cluster config](charts/bootstrap/values.yaml): every key, with defaults
- [Writing a component](docs/writing-a-component.md), and moving a running
  cluster onto balsa without downtime (`tools/render compare`)
- [Running on small nodes](docs/small-nodes.md): Raspberry Pis, SD cards and
  USB flash: what to turn on and what to watch

## Status

Early. balsa was extracted from a homelab that runs on it, and every
component is checked to render exactly what that cluster runs today.
