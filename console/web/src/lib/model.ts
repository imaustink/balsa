import { parse } from 'yaml'
import type { App, AppFile, Backups, Ingress, Pod, Proposal, Provider, Service, Snapshot, Volume } from './api'
import { jobState, jobWhat, jobsIn } from './backups'

export type Health = 'healthy' | 'progressing' | 'degraded' | 'unknown' | 'staged'

/** The keys that make an app file bring its own chart or manifests, rather
 *  than describe a container through the app interface. */
const BYO_KEYS = ['chart', 'manifests', 'source', 'sources']

export interface FileShape {
  /** Brings its own chart or manifests: the forge can't edit it. */
  byo: boolean
  /** Where it runs: `namespace` if set (null: none), else its name. */
  namespace: string | null
}

const shapes = new Map<string, FileShape>()
export function fileShape(f: AppFile): FileShape {
  const key = f.path + '@' + f.sha
  let s = shapes.get(key)
  if (!s) {
    let v: Record<string, unknown> = {}
    try { v = (parse(f.content) as Record<string, unknown>) || {} } catch { /* treat as the interface */ }
    s = {
      byo: BYO_KEYS.some(k => k in v),
      namespace: !('namespace' in v) ? f.name : typeof v.namespace === 'string' ? v.namespace : null,
    }
    shapes.set(key, s)
  }
  return s
}

/** A unit is a namespace: what it runs, its Applications, and how it's reached. */
export interface Unit {
  id: string // namespace
  label: string
  kind: 'tenant' | 'platform' | 'system'
  component?: string
  apps: App[]
  pods: Pod[]
  services: Service[]
  ingresses: Ingress[]
  volumes: Volume[]
  file?: AppFile
  health: Health
  hue: number
  cpu: number
  memory: number
  /** Requests per second through the ingress to its Services (0: none, or unknown). */
  rps: number
}

const TENANT_HUES = [318, 36, 152, 268, 8, 52, 288, 172, 340, 92]

export function hashStr(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

export function unitHue(id: string, kind: Unit['kind']) {
  const h = hashStr(id)
  if (kind === 'tenant') return TENANT_HUES[h % TENANT_HUES.length]
  return 186 + (h % 34) // platform: the cool cyan-to-azure band
}

const SYSTEM = new Set(['kube-system', 'kube-public', 'kube-node-lease', 'default'])

export function podRank(s: Pod['status']) {
  return { crash: 0, error: 0, pending: 1, starting: 1, terminating: 2, running: 3, completed: 4 }[s]
}

export function appHealth(a: App): Health {
  if (a.health === 'Degraded' || a.health === 'Missing' && a.operation === 'Failed') return 'degraded'
  if (a.health === 'Progressing' || a.health === 'Missing' || a.sync === 'OutOfSync' || a.operation === 'Running') return 'progressing'
  if (a.health === 'Healthy') return 'healthy'
  return 'unknown'
}

export function buildUnits(snap: Snapshot, files: AppFile[]): Unit[] {
  const byNs = new Map<string, Unit>()
  const get = (ns: string) => {
    let u = byNs.get(ns)
    if (!u) {
      u = { id: ns, label: ns, kind: SYSTEM.has(ns) ? 'system' : 'platform', apps: [], pods: [], services: [], ingresses: [], volumes: [], health: 'unknown', hue: 0, cpu: 0, memory: 0, rps: 0 }
      byNs.set(ns, u)
    }
    return u
  }
  for (const a of snap.apps ?? []) {
    if (a.kind === 'root' || a.name === 'tenants') { get(a.namespace).apps.push(a); continue }
    const u = get(a.namespace)
    u.apps.push(a)
    if (a.kind === 'tenant') { u.kind = 'tenant'; u.label = a.name }
    else if (a.component && u.kind !== 'tenant') { u.label = a.component; u.component = a.component }
  }
  for (const p of snap.pods ?? []) {
    if (p.status === 'completed') continue
    const u = get(p.namespace)
    u.pods.push(p)
    u.cpu += Math.max(0, p.cpu)
    u.memory += Math.max(0, p.memory)
  }
  for (const s of snap.services ?? []) get(s.namespace).services.push(s)
  for (const f of snap.traffic?.services ?? []) { const u = byNs.get(f.namespace); if (u) u.rps += f.rps }
  for (const i of snap.ingresses ?? []) get(i.namespace).ingresses.push(i)
  for (const v of snap.volumes ?? []) get(v.namespace).volumes.push(v)
  for (const f of files) {
    // The tenant Application is named after the file; it runs in the file's
    // namespace (its name, unless it sets one).
    const ns = fileShape(f).namespace
    const u = [...byNs.values()].find(x => x.apps.some(a => a.kind === 'tenant' && a.name === f.name)) ?? (ns ? byNs.get(ns) : undefined)
    if (u) { u.file = f; u.kind = 'tenant'; u.label = f.name }
  }
  // kube-system holds traefik: name it after what matters there.
  const ks = byNs.get('kube-system')
  if (ks && ks.apps.some(a => a.component === 'traefik')) { ks.label = 'traefik · kube-system'; ks.component = 'traefik' }

  for (const u of byNs.values()) {
    u.hue = unitHue(u.id, u.kind)
    const hs = u.apps.filter(a => a.kind !== 'root' && a.name !== 'tenants').map(appHealth)
    const worstPod = u.pods.reduce((m, p) => Math.min(m, podRank(p.status)), 9)
    if (hs.includes('degraded') || worstPod === 0) u.health = 'degraded'
    else if (hs.includes('progressing') || worstPod === 1) u.health = 'progressing'
    else if (hs.length || u.pods.length) u.health = 'healthy'
  }
  const order = { tenant: 0, platform: 1, system: 2 }
  return [...byNs.values()]
    .filter(u => u.pods.length || u.apps.length || u.file)
    .sort((a, b) => order[a.kind] - order[b.kind] || a.label.localeCompare(b.label))
}

/** Something worth a person's attention: failing, not merely busy. A
 *  rollout, a sync, a pod starting are progress, not problems, until they've
 *  gone on too long. */
export interface Issue { unit: Unit; level: 'bad' | 'stuck'; what: string }

const STUCK_MS = 10 * 60 * 1000

export function issues(units: Unit[], now = Date.now(), backups?: Backups, providers?: Provider[]): { list: Issue[]; busy: Unit[] } {
  const list: Issue[] = []
  const busy: Unit[] = []
  for (const u of units) {
    const apps = u.apps.filter(a => a.kind !== 'root' && a.name !== 'tenants')
    const failing = u.pods.filter(p => p.status === 'crash' || p.status === 'error')
    const degraded = apps.find(a => a.health === 'Degraded' || a.operation === 'Failed' || a.operation === 'Error')
    const stuck = u.pods.filter(p => (p.status === 'pending' || p.status === 'starting') && now - Date.parse(p.created) > STUCK_MS)
    if (failing.length) {
      const why = failing[0].reason ?? failing[0].status
      list.push({ unit: u, level: 'bad', what: failing.length === 1 ? `${failing[0].name}: ${why}` : `${failing.length} pods failing: ${why}` })
    } else if (degraded) {
      list.push({ unit: u, level: 'bad', what: degraded.message || `${degraded.name}: ${degraded.operation === 'Failed' || degraded.operation === 'Error' ? 'sync failed' : degraded.health}` })
    } else if (stuck.length) {
      const p = stuck[0]
      list.push({ unit: u, level: 'stuck', what: `${stuck.length === 1 ? p.name : `${stuck.length} pods`} ${p.status} for ${ago(p.created, now)}${p.reason ? `: ${p.reason}` : ''}` })
    } else if (u.health === 'progressing') busy.push(u)
    else {
      // Nothing wrong with the app itself: are its backups keeping up?
      const jobs = jobsIn(backups, u.id)
      const failing = jobs.find(j => jobState(j, now) === 'failing')
      const late = jobs.find(j => jobState(j, now) === 'late')
      // Or a service outside the cluster it can't talk to?
      const out = (providers ?? []).flatMap(p => p.links.filter(l => l.namespace === u.id && !(l.ready && !l.error)).map(l => ({ p, l })))
      if (out.length) list.push({ unit: u, level: 'bad', what: `${out[0].p.name} ${out[0].l.service}: ${out[0].l.error || 'not ready'}` })
      else if (failing) list.push({ unit: u, level: 'bad', what: `backup of ${jobWhat(failing)} failing: ${failing.error}` })
      else if (late) list.push({ unit: u, level: 'stuck', what: `backup of ${jobWhat(late)} late: last ${ago(late.lastSuccess!, now)} ago` })
    }
  }
  return { list, busy }
}

/** A pod's memory limit and CPU ceiling: the sums over its containers, if
 *  every container sets one (otherwise there's no ceiling). CPU falls back to
 *  requests, which is what the scheduler counts. */
export function podLimits(p: Pod) {
  const cs = p.containers ?? []
  const all = (k: 'memoryLimit' | 'cpuLimit' | 'cpuRequest') => cs.length > 0 && cs.every(c => (c[k] ?? 0) > 0) ? cs.reduce((a, c) => a + (c[k] ?? 0), 0) : 0
  const cpuLimit = all('cpuLimit')
  return { memLimit: all('memoryLimit'), cpuCap: cpuLimit || all('cpuRequest'), cpuIsLimit: cpuLimit > 0 }
}

/** The pods (by name) an ingress or Service reaches in a unit; the unit's
 *  workloads if the Services can't be matched. */
export function servedPods(u: Unit, serviceNames?: string[]): Set<string> {
  const names = new Set<string>()
  const svcs = serviceNames ? u.services.filter(s => serviceNames.includes(s.name)) : u.services
  for (const s of svcs) for (const p of s.pods ?? []) names.add(p)
  if (!names.size) for (const p of u.pods) if (!p.perNode) names.add(p.name)
  return names
}

/** What a staged app file will look like, for drawing its hologram. */
export interface StagedApp {
  name: string
  proposal: Proposal
  replicas: number
  db: boolean
  lb: boolean
  host?: string
  deleting: boolean
  isNew: boolean
}

export function stagedApps(proposals: Proposal[], files: AppFile[], appsPath: string): StagedApp[] {
  const out: StagedApp[] = []
  const existing = new Set(files.map(f => f.name))
  for (const p of proposals) {
    for (const c of p.changes) {
      if (!c.path.startsWith(appsPath + '/')) continue
      const name = c.path.slice(appsPath.length + 1).replace(/\.ya?ml$/, '')
      let v: Record<string, unknown> = {}
      try { v = (parse(c.content || '') as Record<string, unknown>) || {} } catch { /* keep going */ }
      const db = (v.database as { enabled?: boolean } | undefined)?.enabled === true
      const lb = (v.loadBalancer as { enabled?: boolean } | undefined)?.enabled === true
      out.push({
        name, proposal: p, deleting: !!c.delete, isNew: !existing.has(name),
        replicas: typeof v.replicas === 'number' ? v.replicas : 1, db, lb,
        host: typeof v.host === 'string' ? v.host : typeof v.hostname === 'string' ? v.hostname : undefined,
      })
    }
  }
  return out
}

export function healthColor(h: Health | string) {
  switch (h) {
    case 'healthy': return 'var(--ok)'
    case 'progressing': return 'var(--warn)'
    case 'degraded': return 'var(--bad)'
    case 'staged': return 'var(--holo)'
    default: return 'var(--dim)'
  }
}

export function fmtBytes(b: number) {
  if (b < 0) return '—'
  const u = ['B', 'Ki', 'Mi', 'Gi', 'Ti']
  let i = 0
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++ }
  return `${b < 10 && i > 0 ? b.toFixed(1) : Math.round(b)}${u[i]}`
}

export function fmtCPU(m: number) {
  if (m < 0) return '—'
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} cores` : `${Math.round(m)}m`
}

export function ago(iso: string | number, now = Date.now()) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/** LoadBalancer ports as router port-forward rules. */
export function forwards(services: Service[]) {
  const out: { proto: string; port: number; to: string; svc: string }[] = []
  for (const s of services) {
    if (s.type !== 'LoadBalancer') continue
    const ip = s.addresses?.[0] || s.requested
    if (!ip) continue
    for (const p of s.ports ?? []) out.push({ proto: p.protocol, port: p.port, to: ip, svc: s.name })
  }
  return out
}
