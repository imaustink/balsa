// Small builders for unit tests: a value with sensible defaults, and only the
// fields a test cares about spelled out.
import type {
  App, AppFile, Firewall, Forward, ForwardTemplate, Ingress, Network, Pod, Policy, Pool, Proposal, Repo, RepoState, Router, Service, Snapshot, Zone,
} from '../lib/api'
import { emptySpec, type Ctx, type Spec } from '../forge/spec'

export const repo = (o: Partial<Repo> = {}): Repo => ({
  url: 'https://github.com/example/homelab', branch: 'main', appsPath: 'apps', writable: true, forwardsPath: 'router', dnsFile: 'balsa/blocky/values.yaml', ...o,
})

export const snapshot = (o: Partial<Snapshot> = {}): Snapshot => ({
  time: '2026-11-30T12:00:00Z',
  cluster: { domain: 'example.com', version: 'v1.34.1', demo: true, repo: repo() },
  nodes: [], apps: [], pods: [], services: [], ingresses: [], volumes: [], pools: [], events: [],
  ...o,
})

export const pool = (addresses: string[], name = 'default-pool', autoAssign = true): Pool => ({ name, addresses, autoAssign })

export const service = (o: Partial<Service> = {}): Service => ({
  namespace: 'default', name: 'svc', type: 'ClusterIP', ports: [], ...o,
})

export const lb = (ns: string, name: string, ip: string, ports: [number, string?, string?][] = []): Service =>
  service({ namespace: ns, name, type: 'LoadBalancer', addresses: [ip], ports: ports.map(([port, protocol = 'TCP', pname]) => ({ port, protocol, name: pname })) })

export const ingress = (ns: string, hosts: string[], o: Partial<Ingress> = {}): Ingress => ({
  namespace: ns, name: ns, hosts, tls: true, lan: false, sso: false, backends: [ns], ...o,
})

export const app = (o: Partial<App> = {}): App => ({
  name: 'web', kind: 'tenant', namespace: 'web', sync: 'Synced', health: 'Healthy', resources: 3, ...o,
})

export const pod = (o: Partial<Pod> = {}): Pod => ({
  namespace: 'web', name: 'web-1', app: 'web', node: 'n1', status: 'running', ready: '1/1', restarts: 0, image: 'nginx',
  cpu: 10, memory: 1 << 20, created: '2026-11-30T11:00:00Z', containers: [], ...o,
})

export const file = (name: string, content: string, o: Partial<AppFile> = {}): AppFile => ({
  name, path: `apps/${name}.yaml`, sha: `sha-${name}-${content.length}`, content, ...o,
})

export const proposal = (number: number, changes: Proposal['changes'], o: Partial<Proposal> = {}): Proposal => ({
  number, title: `PR ${number}`, url: `https://github.com/example/homelab/pull/${number}`, branch: `balsa-console/pr-${number}`,
  created: '2026-11-30T11:00:00Z', changes, ...o,
})

export const forward = (o: Partial<Forward> = {}): Forward => ({
  id: 'fwd', name: 'Forward', protocol: 'tcp', wanPort: '443', forwardIP: '192.0.2.4', enabled: true, ready: true, ...o,
})

export const forwardTemplate = (o: Partial<ForwardTemplate> = {}): ForwardTemplate => ({
  apiVersion: 'router.example.com/v1alpha1', kind: 'PortForward', namespace: 'router',
  spec: { controllerRef: { name: 'gw' }, deletionPolicy: 'Orphan', mode: 'Manage' }, ...o,
})

export const router = (o: Partial<Router> = {}): Router => ({
  name: 'gw', ready: true, forwards: [], template: forwardTemplate(), ...o,
})

export const policy = (o: Partial<Policy> = {}): Policy => ({
  id: 'p', name: 'p', enabled: true, action: 'ALLOW', protocol: 'all', source: { zone: 'Internal' }, destination: { zone: 'Servers' }, ready: true, ...o,
})

export const zone = (name: string, networks: string[]): Zone => ({ id: name.toLowerCase(), name, networks, ready: true })
export const network = (name: string, subnet: string, o: Partial<Network> = {}): Network => ({ id: name.toLowerCase(), name, subnet, ...o })

export const firewall = (o: Partial<Firewall> = {}): Firewall => ({
  zones: [zone('Servers', ['Servers'])],
  networks: [network('Default', '198.51.100.1/24'), network('Servers', '192.0.2.1/24'), network('Guest', '203.0.113.129/25', { purpose: 'guest' })],
  policies: [],
  template: forwardTemplate({ kind: 'FirewallPolicy' }),
  ...o,
})

export const repoState = (o: Partial<RepoState> = {}): RepoState => ({ apps: [], proposals: [], forwards: [], policies: [], ...o })

/** A valid app spec: no website, a name and an image. */
export const spec = (o: Partial<Spec> = {}): Spec => ({ ...emptySpec(), name: 'web', image: 'nginx:1.29', hostMode: 'none', memory: '64Mi', ...o })

export const vctx = (o: Partial<Ctx> = {}): Ctx => ({
  editing: false, takenNames: new Set(), domain: 'example.com', hosts: new Map(), pools: [pool(['192.0.2.200-192.0.2.210'])], services: [], ...o,
})
