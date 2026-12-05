import type { AppFile, Forward, RepoState, Router, Snapshot } from '../lib/api'
import { forwardFile, forwardIssues, forwardPath, forwardsTo, forwardYAML, slugID, toProto, type ForwardDraft } from '../lib/forwards'
import { DB_BACKUP, effHost, reloadWatches, suggestAddress, VOLUME_GROUP, type Issue, type Spec } from './spec'
import { describeSchedule } from '../lib/backups'
import type { Zone } from './flow'

// The forge's building blocks. An app file is one app: the App is the root,
// and everything else hangs off it, or off a component that makes sense to
// carry it (a sign-in on a website, a router forward on a load-balanced
// port). The tree is drawn from the spec, so the file stays the truth.

export type Kind = 'app' | 'website' | 'signin' | 'health' | 'port' | 'lb' | 'forward' | 'policy' | 'dns' | 'postgres' | 'volume' | 'backup' | 'env' | 'secret' | 'reload' | 'resources'

export interface KindInfo {
  label: string
  hint: string
  hue: number
  /** What it can be added to: other kinds, or the empty grid. */
  parents: (Kind | 'grid')[]
  /** More than one of it. */
  many?: boolean
}

export const KINDS: Record<Kind, KindInfo> = {
  app: { label: 'App', hint: 'a container image, its replicas', hue: 188, parents: ['grid'] },
  website: { label: 'Website', hint: 'HTTPS at a hostname, public or LAN only', hue: 200, parents: ['app'] },
  signin: { label: 'Sign-in', hint: 'Pocket ID, before a website reaches the app', hue: 300, parents: ['website'] },
  health: { label: 'Health check', hint: 'an HTTP path the probes ask', hue: 150, parents: ['app'] },
  port: { label: 'Port', hint: 'another port the app listens on', hue: 170, parents: ['app', 'lb'], many: true },
  lb: { label: 'Load balancer', hint: 'a LAN address for TCP and UDP ports', hue: 318, parents: ['app'] },
  forward: { label: 'Internet forward', hint: 'the router opens a port, here or to any address', hue: 38, parents: ['port', 'grid'], many: true },
  policy: { label: 'Firewall rule', hint: 'let a zone of your network in, or keep one out', hue: 350, parents: ['lb', 'website', 'grid'], many: true },
  dns: { label: 'DNS record', hint: 'a name your LAN resolves, in Blocky', hue: 232, parents: ['grid'], many: true },
  postgres: { label: 'Postgres', hint: 'a database, backed up to S3', hue: 262, parents: ['app'] },
  volume: { label: 'Volume', hint: 'a disk, kept when the app goes', hue: 140, parents: ['app'], many: true },
  backup: { label: 'Backup', hint: 'copies to the backup bucket, on a schedule', hue: 96, parents: ['postgres', 'volume'] },
  env: { label: 'Variables', hint: 'plain settings, in git', hue: 55, parents: ['app'] },
  secret: { label: 'Secret', hint: 'variables from the secret store', hue: 12, parents: ['app'], many: true },
  reload: { label: 'Reloader', hint: 'restarts it when a secret it reads changes', hue: 28, parents: ['app'] },
  resources: { label: 'Resources', hint: 'CPU and memory requests, a limit', hue: 210, parents: ['app'] },
}

/** The palette's order. */
export const PALETTE: Kind[] = ['app', 'website', 'signin', 'lb', 'port', 'forward', 'policy', 'dns', 'postgres', 'volume', 'backup', 'env', 'secret', 'reload', 'health', 'resources']

export interface Node {
  id: string
  kind: Kind
  index?: number // ports, volumes, secrets: which one
  row?: InetRow // ports on the load balancer, forwards: which port
  title: string
  lines: string[]
  /** Not the console's to change (a forward kept elsewhere in git). */
  locked?: string
  /** A website: who reaches it. */
  zone?: Zone
  children: Node[]
}

/** A port on the load balancer, and whether the router forwards it. */
export interface InetRow {
  key: string; port: number; proto: string; label: string
  existing?: Forward // a forward to it already
  file?: AppFile // the console's file for that forward
  on: boolean; wan: string
}
export type Inet = Record<string, { on: boolean; wan: string }>

/** The ports the load balancer carries, by name ("http" for the main one).
 *  None listed in the file: every extra port. */
export const lbPorts = (sp: Spec) => (sp.lb.ports.length ? sp.lb.ports : sp.ports.map(p => p.name))

export function inetRows(sp: Spec, inet: Inet, lbIP: string, router: Router | undefined, repo: RepoState | null): InetRow[] {
  if (!sp.lb.enabled) return []
  const on = lbPorts(sp)
  const ports = [
    ...(on.includes('http') && sp.port !== '' ? [{ port: sp.port as number, proto: 'TCP', label: 'http' }] : []),
    ...sp.ports.filter(p => on.includes(p.name) && (p.servicePort || p.port)).map(p => ({ port: (p.servicePort || p.port) as number, proto: p.protocol, label: p.name })),
  ]
  const to = lbIP ? forwardsTo(router, lbIP) : []
  return ports.map(p => {
    const key = `${p.proto}/${p.port}`
    const existing = to.find(f => +(f.forwardPort || f.wanPort) === p.port && (f.protocol === 'tcp_udp' || f.protocol === p.proto.toLowerCase()))
    const file = existing && forwardFile(repo, existing.id)
    const st = inet[key] ?? { on: !!existing, wan: existing?.wanPort ?? String(p.port) }
    return { ...p, key, existing, file, on: existing && !file ? true : st.on, wan: st.wan }
  })
}

/** The router forward files a change needs: new and changed forwards, and
 *  the console's forwards to this app that nothing keeps any more. */
export function forwardChanges(rows: InetRow[], name: string, lbIP: string, liveIPs: string[], snap: Snapshot, repo: RepoState | null, canForward: boolean) {
  const out = { changes: [] as { path: string; content?: string; delete?: boolean; before?: string }[], issues: [] as string[], lines: [] as string[] }
  if (!canForward || !snap.router) return out
  const drafts: ForwardDraft[] = []
  const kept = new Set<string>()
  for (const r of rows) {
    if (r.existing && !r.file) { kept.add(r.existing.id); continue } // not ours to change
    if (!r.on) continue
    if (r.existing) kept.add(r.existing.id)
    if (r.existing && r.wan === r.existing.wanPort) continue
    if (!lbIP) { out.issues.push(`Forwarding ${r.label} needs a fixed address: give the load balancer one.`); continue }
    const d: ForwardDraft = {
      id: r.existing?.id ?? slugID(`${name}-${r.label}`), name: r.existing?.name ?? `${name} ${r.label}`,
      protocol: toProto(r.proto), wanPort: r.wan, forwardIP: lbIP, forwardPort: r.wan !== String(r.port) ? String(r.port) : '',
    }
    out.issues.push(...forwardIssues(d, snap.router, r.existing ? [r.existing.id] : [], drafts))
    drafts.push(d)
    out.changes.push({ path: forwardPath(snap.cluster.repo, d.id), content: forwardYAML(snap.router, d, `For ${name}'s ${r.label} port.`), before: r.file?.content })
    out.lines.push(`- Router port forward: WAN :${d.wanPort}/${d.protocol} to ${lbIP}:${r.port}${r.existing ? ' (changed)' : ''}`)
  }
  for (const ip of new Set([...liveIPs, lbIP].filter(Boolean))) {
    for (const f of forwardsTo(snap.router, ip)) {
      const file = forwardFile(repo, f.id)
      if (!file || kept.has(f.id)) continue
      out.changes.push({ path: file.path, delete: true, before: file.content })
      out.lines.push(`- Removes the router port forward ${f.name} (WAN :${f.wanPort})`)
    }
  }
  return out
}

/** The app's components as a tree. */
export function buildTree(sp: Spec, rows: InetRow[], domain: string): Node {
  const name = sp.name.trim() || 'new app'
  const app: Node = {
    id: 'app', kind: 'app', title: name,
    lines: [sp.image.trim() || 'no image yet', `:${sp.port || '?'} · ${sp.replicas} replica${sp.replicas === 1 ? '' : 's'}`],
    children: [],
  }
  if (sp.hostMode !== 'none') {
    const host = sp.hostMode === 'full' ? sp.hostname.trim() : effHost(sp) ? `${effHost(sp)}.${domain}` : ''
    const web: Node = { id: 'website', kind: 'website', title: host || 'website', lines: [sp.exposure === 'lan' ? 'LAN only' : 'public'], zone: sp.exposure === 'lan' ? 'lan' : 'internet', children: [] }
    if (sp.sso !== 'none') {
      web.children.push({
        id: 'signin', kind: 'signin', title: sp.sso === 'proxy' ? 'SSO proxy' : 'OIDC client',
        lines: [sp.sso === 'proxy' ? 'oauth2-proxy in front' : sp.oidcGroups.trim() ? `groups: ${sp.oidcGroups}` : 'the app signs users in'], children: [],
      })
    }
    app.children.push(web)
  }
  if (sp.healthPath.trim()) app.children.push({ id: 'health', kind: 'health', title: sp.healthPath.trim(), lines: ['readiness and liveness'], children: [] })

  const onLB = sp.lb.enabled ? new Set(lbPorts(sp)) : new Set<string>()
  const portNode = (i: number): Node => {
    const p = sp.ports[i]
    const row = rows.find(r => r.label === p.name)
    const n: Node = {
      id: `port:${i}`, kind: 'port', index: i, row, title: p.name || 'port',
      lines: [`${p.port || '?'}/${p.protocol.toLowerCase()}${p.servicePort && p.servicePort !== p.port ? ` · service ${p.servicePort}` : ''}`], children: [],
    }
    if (row?.on) n.children.push(forwardNode(row))
    return n
  }
  const forwardNode = (r: InetRow): Node => ({
    id: `forward:${r.key}`, kind: 'forward', row: r, title: `WAN :${r.wan}`,
    lines: [`→ ${r.label} :${r.port}/${r.proto.toLowerCase()}`],
    locked: r.existing && !r.file ? 'kept elsewhere in git' : undefined, children: [],
  })
  if (sp.lb.enabled) {
    const lb: Node = { id: 'lb', kind: 'lb', title: sp.lb.address || 'auto address', lines: [sp.lb.pool ? `pool ${sp.lb.pool}` : 'MetalLB'], children: [] }
    const http = rows.find(r => r.label === 'http')
    if (http) {
      lb.children.push({ id: 'port:http', kind: 'port', row: http, title: 'http', lines: [`${sp.port}/tcp · the app's own port`], children: http.on ? [forwardNode(http)] : [] })
    }
    sp.ports.forEach((p, i) => { if (onLB.has(p.name)) lb.children.push(portNode(i)) })
    app.children.push(lb)
  }
  sp.ports.forEach((p, i) => { if (!onLB.has(p.name)) app.children.push(portNode(i)) })
  if (sp.database.enabled) {
    const b = sp.database.backup
    app.children.push({
      id: 'postgres', kind: 'postgres', title: 'Postgres', lines: [`${sp.database.size}${sp.database.instances > 1 ? ` · ${sp.database.instances} instances` : ''}`],
      children: b.enabled ? [{ id: 'backup:postgres', kind: 'backup', title: describeSchedule(b.schedule), lines: [`keeps ${b.retention} · WAL continuously`], children: [] }] : [],
    })
  }
  sp.volumes.forEach((v, i) => app.children.push({
    id: `volume:${i}`, kind: 'volume', index: i, title: v.name || 'volume', lines: [`${v.size} → ${v.mountPath || '?'}`],
    children: v.backup ? [{ id: `backup:volume:${i}`, kind: 'backup', index: i, title: 'Longhorn', lines: [`group ${v.backup}${v.backup === VOLUME_GROUP ? ' · nightly-backups' : ''}`], children: [] }] : [],
  }))
  const vars = sp.env.filter(e => e.key.trim())
  if (sp.env.length) app.children.push({ id: 'env', kind: 'env', title: `${vars.length} variable${vars.length === 1 ? '' : 's'}`, lines: [vars.slice(0, 2).map(e => e.key).join(', ') || '—'], children: [] })
  sp.secretEnv.forEach((k, i) => app.children.push({ id: `secret:${i}`, kind: 'secret', index: i, title: k || 'secret', lines: ['secret store'], children: [] }))
  if (sp.reload) {
    const w = reloadWatches(sp)
    app.children.push({ id: 'reload', kind: 'reload', title: 'Restart on change', lines: [w.length ? `${w.length} secret${w.length === 1 ? '' : 's'} watched` : 'nothing to watch yet'], children: [] })
  }
  if (sp.cpu || sp.memory || sp.memoryLimit) {
    app.children.push({ id: 'resources', kind: 'resources', title: 'Resources', lines: [[sp.cpu && `${sp.cpu} cpu`, sp.memory && `${sp.memory} mem`, sp.memoryLimit && `≤ ${sp.memoryLimit}`].filter(Boolean).join(' · ')], children: [] })
  }
  return app
}

export const walk = (n: Node, f: (n: Node, parent?: Node) => void, parent?: Node) => { f(n, parent); n.children.forEach(c => walk(c, f, n)) }

/** placed: an app is on the grid. canForward, canDNS: the console can write
 *  router forwards, Blocky's records. */
export interface Ctx { placed: boolean; canForward: boolean; canDNS?: boolean; canPolicy?: boolean }

/** Whether a kind can go on a node (null: the empty grid), and if not, why. */
export function canAdd(sp: Spec, kind: Kind, target: Node | null, ctx: Ctx): { ok: boolean; why?: string } {
  const info = KINDS[kind]
  // On the grid: an app, or something that stands on its own.
  if (!target) {
    if (kind === 'app') return ctx.placed ? { ok: false, why: 'an app file holds one app' } : { ok: true }
    if (kind === 'forward') return ctx.canForward ? { ok: true } : { ok: false, why: "the console can't write router forwards" }
    if (kind === 'dns') return ctx.canDNS ? { ok: true } : { ok: false, why: "the console can't write DNS records" }
    if (kind === 'policy') return ctx.canPolicy ? { ok: true } : { ok: false, why: "the console can't write firewall policies" }
    return { ok: false, why: 'goes on a component' }
  }
  if (!info.parents.includes(target.kind)) return { ok: false, why: `doesn't go on ${KINDS[target.kind].label.toLowerCase()}` }
  switch (kind) {
    case 'website': return sp.hostMode === 'none' ? { ok: true } : { ok: false, why: 'has a website' }
    case 'signin': return sp.sso === 'none' ? { ok: true } : { ok: false, why: 'has a sign-in' }
    case 'health': return sp.healthPath.trim() ? { ok: false, why: 'has a health check' } : { ok: true }
    case 'lb': return sp.lb.enabled ? { ok: false, why: 'has a load balancer' } : { ok: true }
    case 'postgres': return sp.database.enabled ? { ok: false, why: 'has a database' } : { ok: true }
    case 'backup':
      if (target.kind === 'postgres') return sp.database.backup.enabled ? { ok: false, why: 'backed up already' } : { ok: true }
      return sp.volumes[target.index!]?.backup ? { ok: false, why: 'backed up already' } : { ok: true }
    case 'env': return sp.env.length ? { ok: false, why: 'has variables: add to them' } : { ok: true }
    case 'resources': return sp.cpu || sp.memory || sp.memoryLimit ? { ok: false, why: 'has resources' } : { ok: true }
    case 'reload': return sp.reload ? { ok: false, why: 'restarts on a change already' } : { ok: true }
    case 'policy': return ctx.canPolicy ? { ok: true } : { ok: false, why: "the console can't write firewall policies" }
    case 'forward': {
      if (!ctx.canForward) return { ok: false, why: "the console can't write router forwards" }
      if (!target.row) return { ok: false, why: 'put the port on the load balancer first' }
      if (target.row.on) return { ok: false, why: 'forwarded already' }
      return { ok: true }
    }
  }
  return { ok: true }
}

/** Every node a kind can go on. */
export function targets(sp: Spec, kind: Kind, tree: Node | null, ctx: Ctx): (Node | null)[] {
  const out: (Node | null)[] = []
  if (canAdd(sp, kind, null, ctx).ok) out.push(null)
  if (tree) walk(tree, n => { if (canAdd(sp, kind, n, ctx).ok) out.push(n) })
  return out
}

/** The node an issue belongs to. */
export function nodeOfIssue(i: Issue, sp: Spec): string {
  const [f, idx] = i.field.split('.')
  switch (f) {
    case 'host': case 'hostname': return 'website'
    case 'sso': case 'oidc': return sp.sso !== 'none' ? 'signin' : 'website'
    case 'health': return 'health'
    case 'ports': return `port:${idx}`
    case 'lb': return 'lb'
    case 'database': return 'postgres'
    case 'dbbackup': return 'backup:postgres'
    case 'volumes': return `volume:${idx}`
    case 'volbackup': return `backup:volume:${idx}`
    case 'env': return 'env'
    case 'secretEnv': return `secret:${idx}`
    case 'reload': return sp.reload ? 'reload' : 'app'
    case 'resources': return sp.cpu || sp.memory || sp.memoryLimit ? 'resources' : 'app'
  }
  return 'app'
}

export const unique = (base: string, taken: string[]) => {
  if (!taken.includes(base)) return base
  for (let i = 2; ; i++) if (!taken.includes(`${base}${i}`)) return `${base}${i}`
}

/** The spec with a new component of a kind on a target, set up with
 *  sensible defaults for the prompt to start from. */
export function addTo(sp: Spec, inet: Inet, kind: Kind, target: Node | null, snap: Snapshot): { spec: Spec; inet: Inet; id: string } {
  const s: Spec = structuredClone(sp)
  const name = s.name.trim() || 'app'
  let id: string = kind
  switch (kind) {
    case 'website': s.hostMode = 'sub'; s.exposure = 'public'; break
    case 'signin': s.sso = 'proxy'; break
    case 'health': s.healthPath = '/healthz'; break
    case 'reload': s.reload = true; break
    case 'port': {
      const pn = unique(s.ports.length ? 'port' : 'game', ['http', ...s.ports.map(p => p.name)])
      const onLB = target?.kind === 'lb'
      // On the app, with a load balancer that carries every extra port: say
      // which, so this one isn't on it.
      if (!onLB && s.lb.enabled && !s.lb.ports.length && s.ports.length) s.lb.ports = s.ports.map(p => p.name)
      if (onLB && s.lb.ports.length) s.lb.ports = [...s.lb.ports, pn]
      s.ports.push({ name: pn, port: '', protocol: 'TCP', servicePort: '' })
      id = `port:${s.ports.length - 1}`
      break
    }
    case 'lb':
      s.lb = { enabled: true, address: suggestAddress(snap.pools ?? [], snap.services ?? []), pool: '', ports: s.ports.length ? [] : ['http'], preserveSourceIP: false }
      break
    case 'forward': {
      const r = target!.row!
      inet = { ...inet, [r.key]: { on: true, wan: String(r.port) } }
      id = `forward:${r.key}`
      break
    }
    // Backed up from the start, as the chart does.
    case 'postgres': s.database = { enabled: true, instances: 1, size: '5Gi', backup: { ...DB_BACKUP } }; break
    case 'backup':
      if (target!.kind === 'postgres') {
        const b = s.database.backup
        s.database.backup = { enabled: true, schedule: b.schedule.trim() || DB_BACKUP.schedule, retention: b.retention.trim() || DB_BACKUP.retention }
        id = 'backup:postgres'
      } else {
        s.volumes[target!.index!].backup = VOLUME_GROUP
        id = `backup:volume:${target!.index}`
      }
      break
    case 'volume': {
      const first = !s.volumes.length
      s.volumes.push({ name: first ? 'data' : unique('data', s.volumes.map(v => v.name)), size: '1Gi', mountPath: first ? '/data' : '', backup: '' })
      id = `volume:${s.volumes.length - 1}`
      break
    }
    case 'env': s.env = [{ key: '', value: '' }]; break
    case 'secret': {
      s.secretEnv.push(unique(`${name}/config`, s.secretEnv))
      id = `secret:${s.secretEnv.length - 1}`
      break
    }
    case 'resources': s.cpu = '50m'; s.memory = '128Mi'; s.memoryLimit = '256Mi'; break
  }
  return { spec: s, inet, id }
}

/** The spec without a component (and what hangs off it). */
export function removeNode(sp: Spec, inet: Inet, n: Node): { spec: Spec; inet: Inet } {
  const s: Spec = structuredClone(sp)
  switch (n.kind) {
    case 'website': s.hostMode = 'none'; s.sso = 'none'; break
    case 'signin': s.sso = 'none'; break
    case 'health': s.healthPath = ''; break
    case 'reload': s.reload = false; break
    case 'port': {
      if (n.index === undefined) { // http: off the load balancer
        s.lb.ports = lbPorts(s).filter(p => p !== 'http')
        break
      }
      const pn = s.ports[n.index].name
      s.ports.splice(n.index, 1)
      s.lb.ports = s.lb.ports.filter(p => p !== pn)
      break
    }
    case 'lb': s.lb = { enabled: false, address: '', pool: '', ports: [], preserveSourceIP: false }; break
    case 'forward': inet = { ...inet, [n.row!.key]: { on: false, wan: n.row!.wan } }; break
    case 'postgres': s.database = { ...s.database, enabled: false }; break
    case 'volume': s.volumes.splice(n.index!, 1); break
    case 'backup':
      if (n.id === 'backup:postgres') s.database = { ...s.database, backup: { ...s.database.backup, enabled: false } }
      else s.volumes[n.index!].backup = ''
      break
    case 'env': s.env = []; break
    case 'secret': s.secretEnv.splice(n.index!, 1); break
    case 'resources': s.cpu = ''; s.memory = ''; s.memoryLimit = ''; break
  }
  return { spec: s, inet }
}

/** What removing a component means, for the confirm. */
export function removalNote(n: Node): string {
  switch (n.kind) {
    case 'postgres': return "The database's data is kept: Argo CD never prunes it. Delete it by hand when you're sure."
    case 'volume': return "The volume's data is kept: Argo CD never prunes it. Delete the claim by hand when you're sure."
    case 'website': return 'The hostname, its certificate and DNS record go, and its sign-in with it.'
    case 'lb': return 'The LAN address goes back to the pool, and the console\'s router forwards to it are removed.'
    case 'forward': return 'The port closes to the internet once the pull request merges.'
    case 'backup': return 'Backups already in the bucket stay there; no new ones are taken.'
  }
  return ''
}

/** The cluster runs the reloader component (an Argo CD app of it). */
export const reloaderOn = (snap: Snapshot) => (snap.apps ?? []).some(a => a.component === 'reloader')
