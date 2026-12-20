import { useCallback, useEffect, useRef, useState } from 'react'
import { workloadNodes } from './nodes'

// Mirrors console/model.go.
export interface Resource { capacity: number; used: number }
export interface Repo { url: string; branch: string; appsPath: string; writable: boolean; readOnly?: string; forwardsPath?: string; dnsFile?: string; upgradesFile?: string; devicesPath?: string }
export interface Cluster {
  domain: string; version: string; demo: boolean; repo: Repo
  argocdURL?: string; lanCIDRs?: string[]; user?: string; signOut?: string
  actions?: string[] // what this person may do to the cluster directly: 'nodes', 'power', 'network'
}
export interface Taint { key: string; value?: string; effect: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute' | string }
export type UpgradeState = 'current' | 'pending' | 'applying'
export interface NodeUpgrade { plan: string; kind: 'os' | 'k3s'; version?: string; state: UpgradeState }
export interface Node {
  name: string; roles: string[] | null; ready: boolean; unschedulable: boolean
  arch: string; os: string; kernel: string; kubelet: string; ip: string
  cpu: Resource; memory: Resource; podCapacity: number; created: string
  taints?: Taint[]
  upgrades?: NodeUpgrade[]
  rebootRequired?: boolean // undefined: unknown (no kured)
  power?: NodePower // how the console can power it from outside; undefined: it can't
  vpn?: NodeVPN // the tunnel it comes in through, when it's away
  macs?: string[] // its hardware addresses on a network now (console/lan.go)
  lan?: NodeLAN // where the router sees it; one in through a tunnel that's seen here is at home
}
/** Where the router sees a node: the access point or switch port it's on. */
export interface NodeLAN {
  ip?: string; mac: string
  device: string // the access point's or switch's name
  wired: boolean
  port?: number; portName?: string // on a switch
  essid?: string // on an access point
}
/** A node away from home, in through a VPN tunnel (console/vpn.go). */
export interface NodeVPN {
  kind: string // wireguard, or what the node's annotation says
  name?: string // the tunnel's
  address?: string // this end's, with its prefix
  endpoint?: string // the server it dials, host:port
  networks?: string[] // what goes through it
  phase?: string // skiff's: Applied, Pending, Failed...
  message?: string
  from: string // where the console learned of it
}
export interface NodePoE { device: string /* namespace/name */; name: string; port: number; portName?: string; powerW?: string; requested?: string }
export interface NodePower {
  poe?: NodePoE
  mac?: string // for Wake-on-LAN
  outlet?: string[] // which of on, off, cycle its outlet has
  can?: ('power-on' | 'power-cycle')[]
  onBy?: 'outlet' | 'wol' | 'poe' // how power-on would be done
  cycleBy?: 'poe' | 'outlet' | 'outlet-off-on'
}
export interface UpgradePlan {
  namespace: string; name: string; kind: 'os' | 'k3s'; version?: string
  nodes: string[]; applying?: string[]; current: number
  cordon?: boolean; drain?: boolean; rollable?: boolean
}
export interface Upgrades { plans: UpgradePlan[] }
export interface App {
  name: string; kind: 'platform' | 'tenant' | 'root' | 'other'; component?: string; tenant?: string
  namespace: string; sync: string; health: string; message?: string; revision?: string
  operation?: string; resources: number
}
export type PodStatus = 'running' | 'starting' | 'pending' | 'crash' | 'error' | 'completed' | 'terminating'
export interface Pod {
  namespace: string; name: string; app: string; node: string; status: PodStatus; reason?: string
  ready: string; restarts: number; image: string; cpu: number; memory: number; created: string
  perNode?: boolean // a DaemonSet's, a static pod, Longhorn's instance manager: left behind by a drain
  containers: Container[] | null
  volumes?: string[] // the PersistentVolumeClaims it mounts
}
export interface Container {
  name: string; image: string; sidecar?: boolean; ready: boolean; restarts: number
  state: 'running' | 'waiting' | 'terminated'; reason?: string
  cpu: number; memory: number // used; -1 unknown
  cpuRequest?: number; cpuLimit?: number; memoryRequest?: number; memoryLimit?: number // unset: none
}
export interface Forward {
  id: string; namespace?: string; name: string; protocol: string; wanPort: string; forwardIP: string; forwardPort?: string
  enabled: boolean; ready: boolean; message?: string
}
export interface ForwardTemplate { apiVersion: string; kind: string; namespace?: string; spec: Record<string, unknown> }
export interface Router { name: string; address?: string; version?: string; ready: boolean; forwards: Forward[]; template?: ForwardTemplate; firewall?: Firewall }
export interface Zone { id: string; name: string; networks: string[]; ready: boolean; message?: string }
export interface Network { id: string; name: string; subnet?: string; vlan?: number; purpose?: string }
export interface Endpoint { zone: string; ips?: string[]; port?: string; invertIPs?: boolean; invertPorts?: boolean }
export type Action = 'ALLOW' | 'BLOCK' | 'REJECT'
export interface Policy {
  id: string; namespace?: string; name: string; enabled: boolean; action: Action | string; protocol: string; ipVersion?: string
  source: Endpoint; destination: Endpoint; logging?: boolean; mode?: string; ready: boolean; message?: string
}
export interface Firewall { zones: Zone[]; policies: Policy[]; networks: Network[]; template?: ForwardTemplate }
export interface Flow { namespace: string; service: string; rps: number }
export interface Traffic { rps: number; services: Flow[] }
export interface Port { name?: string; port: number; target?: string; protocol: string; nodePort?: number }
export interface Service {
  namespace: string; name: string; type: string; clusterIP?: string
  addresses?: string[]; requested?: string; pool?: string; ports: Port[] | null
  pods?: string[] // what its selector picks
}
export interface Ingress {
  namespace: string; name: string; hosts: string[] | null; tls: boolean; lan: boolean; sso: boolean; backends: string[] | null
}
export interface Volume { namespace: string; name: string; size: string; storageClass?: string; phase: string }
export interface Pool { name: string; addresses: string[]; autoAssign: boolean }
export interface KEvent {
  time: string; type: string; namespace: string; object: string; reason: string; message: string; count: number
}
// Mirrors console/network.go and sites.go.
export interface WAN {
  up: boolean; ip?: string; isp?: string; latencyMs?: number
  downloadBps: number; uploadBps: number; uptime?: number; availability?: string
}
export interface NetClient { mac: string; ip?: string; name?: string; essid?: string; signal?: number; rxBytes?: number; txBytes?: number; node?: string }
export interface NetPort { idx: number; name?: string; up: boolean; speed?: number; poe?: { mode?: string; powerW?: string }; clients?: NetClient[] }
export interface NetRequest { name: string; request: string; result?: 'Succeeded' | 'Failed' | string; message?: string; time?: string }
export interface NetDevice {
  id: string; namespace?: string; name: string; mac: string; model?: string; type?: string
  state?: string; version?: string; upgradable?: boolean; upgradeTo?: string; ip?: string; uptime?: number
  ports?: NetPort[]; clients?: NetClient[]
  requests?: NetRequest[] // the last request of each kind; no result: the operator hasn't done it yet
  // spec.firmware (a version, or "latest") and the operator's Firmware condition. Unset: unmanaged.
  firmware?: NetFirmware
  observedAt?: string; ready: boolean; message?: string
}
export interface NetFirmware { version: string; status?: 'True' | 'False' | string; reason?: string; message?: string }
export interface LAN { devices: NetDevice[]; wan?: WAN; wired: number; wireless: number; remoteAccess?: RemoteServer[] }
/** One way into the site from away (a VPN server on the router, UniFi
 *  Teleport), with who is connected through it now. */
export interface RemoteServer { type: string; name: string; subnet?: string; port?: number; clients: RemoteClient[] }
export interface RemoteClient { name?: string; ip?: string; uptime?: number; rxBytes?: number; txBytes?: number }
// Mirrors console/datastore.go: the Patroni cluster k3s keeps its state in
// (kine). role: Patroni's (leader, replica, sync_standby, ...); role and
// state are missing when unknown. lag: WAL bytes behind the primary.
export interface DatastoreMember { name: string; address: string; role?: string; state?: string; lag?: number; timeline?: number }
export interface Datastore { name?: string; members: DatastoreMember[]; error?: string }
export interface SiteCheck { host: string; url: string; up: boolean; code?: number; ms: number; error?: string; checked: string }
// Mirrors console/records.go: a public DNS record external-dns keeps (a
// DNSEndpoint in git). endpoint: the DNSEndpoint, namespace/name.
export interface DNSRecord {
  name: string; type: 'A' | 'AAAA' | 'CNAME' | 'TXT' | string; targets: string[] | null; ttl?: number
  endpoint: string; synced: boolean // external-dns has seen its latest version
}

export interface Snapshot {
  time: string; cluster: Cluster
  nodes: Node[] | null; apps: App[] | null; pods: Pod[] | null; services: Service[] | null
  ingresses: Ingress[] | null; volumes: Volume[] | null; pools: Pool[] | null; events: KEvent[] | null
  warnings?: string[]
  router?: Router; traffic?: Traffic
  backups?: Backups
  providers?: Provider[]
  upgrades?: Upgrades
  sites?: SiteCheck[] // undefined: the checks are off
  records?: DNSRecord[] // undefined: none, or no external-dns
  network?: LAN
  datastore?: Datastore // undefined: unknown
}
export interface ProviderLink {
  namespace: string; controller: string; pods?: string[]
  service: string; what?: string; ready: boolean; error?: string
}
export interface Provider { id: string; name: string; links: ProviderLink[] }
export interface BackupTarget { id: string; provider: string; endpoint?: string; bucket: string; error?: string }
export interface BackupJob {
  controller: string; controllerNamespace: string; kind: 'volume' | 'database' | 'snapshot' | string
  namespace: string; name: string; pods?: string[]; target?: string; path?: string
  schedule?: string; retention?: string; via?: string; continuous?: boolean
  lastSuccess?: string; lastFailure?: string; error?: string
}
export interface Backups { targets: BackupTarget[]; jobs: BackupJob[] }
export interface AppFile { name: string; path: string; sha: string; content: string }
export interface FileChange { path: string; delete?: boolean; content?: string }
export interface Proposal {
  number: number; title: string; url: string; branch: string; author?: string
  created: string; changes: FileChange[]; checks?: string
}
export interface RepoState { apps: AppFile[]; proposals: Proposal[]; forwards?: AppFile[]; policies?: AppFile[]; dns?: AppFile; upgrades?: AppFile; devices?: AppFile[]; error?: string }
export interface Lookup { addrs?: string[]; cname?: string; nx?: boolean; error?: string }
export interface Answer { name: string; lan: Lookup; public?: Lookup }
export interface DNSAnswers { server: string; public?: string; answers: Answer[] }
export interface ProposeResult { number: number; url: string; branch: string }

/** Signed out (the session ran out): sign in again, back to this page. */
function signIn(r: Response, body: { login?: string }) {
  if (r.status === 401 && body.login) location.assign(`${body.login}?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`)
}

async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { Accept: 'application/json' } })
  const body = await r.json().catch(() => ({}))
  signIn(r, body)
  if (!r.ok) throw new Error(body.error || `${r.status} ${r.statusText}`)
  return body as T
}

export async function propose(title: string, body: string, changes: FileChange[]): Promise<ProposeResult> {
  const r = await fetch('/api/proposals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Balsa-Console': '1' },
    body: JSON.stringify({ title, body, changes }),
  })
  const out = await r.json().catch(() => ({}))
  signIn(r, out)
  if (!r.ok) throw new Error(out.error || `${r.status} ${r.statusText}`)
  return out as ProposeResult
}

export type NodeActionName = 'cordon' | 'uncordon' | 'drain' | 'reboot' | 'shutdown' | 'upgrade' | 'power-on' | 'power-cycle'

async function act(url: string, body: unknown): Promise<string> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Balsa-Console': '1' },
    body: JSON.stringify(body),
  })
  const out = await r.json().catch(() => ({}))
  signIn(r, out)
  if (!r.ok) throw new Error(out.error || `${r.status} ${r.statusText}`)
  return out.message as string
}

/** One act on one node, straight to the cluster (BALSA_ACTIONS=nodes, or
 *  power for power-on and power-cycle). */
export async function nodeAction(node: string, action: NodeActionName, plan?: string): Promise<string> {
  return act(`/api/nodes/${encodeURIComponent(node)}/${action}`, plan ? { plan } : {})
}

export type DeviceActionName = 'restart' | 'upgrade' | 'power-cycle-port'

/** One act on one network device, by its operator (BALSA_ACTIONS=network). */
export async function deviceAction(d: Pick<NetDevice, 'id' | 'namespace'>, action: DeviceActionName, port?: number): Promise<string> {
  return act(`/api/network/devices/${encodeURIComponent(d.namespace ?? '')}/${encodeURIComponent(d.id)}/${action}`, port ? { port } : {})
}

export interface Sample { t: number; cpu: number; mem: number }

/** Polls the cluster snapshot, and keeps a short history of cluster load. */
export function useSnapshot(every = 4000) {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<Sample[]>([])
  const last = useRef<string>('')
  useEffect(() => {
    let alive = true
    let timer: number
    const tick = async () => {
      try {
        const s = await getJSON<Snapshot>('/api/snapshot')
        if (!alive) return
        setSnap(s)
        setError(null)
        if (s.time !== last.current) {
          last.current = s.time
          const nodes = workloadNodes(s.nodes ?? []).counted
          const cap = nodes.reduce((a, n) => a + n.cpu.capacity, 0) || 1
          const mcap = nodes.reduce((a, n) => a + n.memory.capacity, 0) || 1
          const used = nodes.reduce((a, n) => a + Math.max(0, n.cpu.used), 0)
          const mused = nodes.reduce((a, n) => a + Math.max(0, n.memory.used), 0)
          setHistory(h => [...h.slice(-89), { t: Date.parse(s.time), cpu: used / cap, mem: mused / mcap }])
        }
      } catch (e) {
        if (alive) setError((e as Error).message)
      }
      // A hidden tab (a phone in a pocket) stops asking, and asks again the
      // moment it's back.
      if (alive && !document.hidden) timer = window.setTimeout(tick, every)
    }
    const back = () => { if (!document.hidden) { clearTimeout(timer); tick() } }
    document.addEventListener('visibilitychange', back)
    tick()
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', back) }
  }, [every])
  return { snap, error, history }
}

/** Polls the config repo: app files and staged pull requests. */
export function useRepo(every = 12000) {
  const [repo, setRepo] = useState<RepoState | null>(null)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    let alive = true
    let timer: number
    const tick = async () => {
      try {
        const r = await getJSON<RepoState>('/api/repo')
        if (alive) setRepo(r)
      } catch (e) {
        if (alive) setRepo(prev => ({ apps: prev?.apps ?? [], proposals: prev?.proposals ?? [], error: (e as Error).message }))
      }
      if (alive) timer = window.setTimeout(tick, every)
    }
    tick()
    return () => { alive = false; clearTimeout(timer) }
  }, [every, nonce])
  const refresh = useCallback(() => setNonce(n => n + 1), [])
  return { repo, refresh }
}

/** Asks the server how the LAN's DNS (Blocky) and the internet answer each
 *  name, again every `every` ms and whenever the names change. */
export function useDNS(names: string[], every = 20000) {
  const [answers, setAnswers] = useState<Map<string, Answer>>(new Map())
  const [meta, setMeta] = useState<{ server?: string; public?: string; error?: string }>({})
  const key = [...new Set(names)].sort().join(' ')
  useEffect(() => {
    let alive = true
    let timer: number
    const list = key ? key.split(' ') : []
    const tick = async () => {
      if (list.length) {
        try {
          const all: Answer[] = []
          let m: { server?: string; public?: string } = {}
          for (let i = 0; i < list.length; i += 100) {
            const q = list.slice(i, i + 100).map(n => 'name=' + encodeURIComponent(n)).join('&')
            const r = await getJSON<DNSAnswers>('/api/dns?' + q)
            all.push(...r.answers)
            m = { server: r.server, public: r.public }
          }
          if (alive) { setAnswers(new Map(all.map(a => [a.name, a]))); setMeta(m) }
        } catch (e) {
          if (alive) setMeta(x => ({ ...x, error: (e as Error).message }))
        }
      }
      if (alive) timer = window.setTimeout(tick, every)
    }
    tick()
    return () => { alive = false; clearTimeout(timer) }
  }, [key, every])
  return { answers, ...meta }
}
