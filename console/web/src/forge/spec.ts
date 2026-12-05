import { Document, isMap, parseDocument, type YAMLMap } from 'yaml'
import type { Pool, Service } from '../lib/api'
import { isIPv4, poolAddresses, usedAddresses } from '../lib/ip'
import { styleOf } from '../lib/yaml'

// The form's view of a tenant app file (charts/app/values.yaml). Keys the form
// doesn't know about are left alone in the file.

export interface PortSpec { name: string; port: number | ''; protocol: 'TCP' | 'UDP'; servicePort: number | ''; extra?: Record<string, unknown> }
/** backup: the Longhorn recurring job group it joins ('' none; 'backup' is
 *  the chart's `true`). */
export interface VolumeSpec { name: string; size: string; mountPath: string; backup: string; extra?: Record<string, unknown> }
/** A database's backups (charts/app database.backup). On by default. */
export interface DBBackup { enabled: boolean; schedule: string; retention: string }
export const DB_BACKUP: DBBackup = { enabled: true, schedule: '0 30 2 * * *', retention: '30d' }
export const VOLUME_GROUP = 'backup'
export interface EnvSpec { key: string; value: string }

export interface Spec {
  name: string
  image: string
  port: number | ''
  replicas: number
  hostMode: 'none' | 'sub' | 'full'
  host: string
  hostname: string
  exposure: 'public' | 'lan'
  sso: 'none' | 'proxy' | 'oidc'
  oidcCallbacks: string
  oidcGroups: string
  healthPath: string
  env: EnvSpec[]
  secretEnv: string[]
  /** Restart when what it reads changes (Reloader). */
  reload: boolean
  ports: PortSpec[]
  lb: { enabled: boolean; address: string; pool: string; ports: string[]; preserveSourceIP: boolean }
  database: { enabled: boolean; instances: number; size: string; backup: DBBackup }
  volumes: VolumeSpec[]
  cpu: string
  memory: string
  memoryLimit: string
}

export const emptySpec = (): Spec => ({
  name: '', image: '', port: 8080, replicas: 1,
  hostMode: 'sub', host: '', hostname: '', exposure: 'public', sso: 'none',
  oidcCallbacks: '/auth/callback', oidcGroups: '', healthPath: '',
  env: [], secretEnv: [], reload: false, ports: [],
  lb: { enabled: false, address: '', pool: '', ports: [], preserveSourceIP: false },
  database: { enabled: false, instances: 1, size: '5Gi', backup: { ...DB_BACKUP } },
  volumes: [], cpu: '', memory: '', memoryLimit: '',
})

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {})
const s = (v: unknown, d = '') => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : d)
const n = (v: unknown, d: number) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !isNaN(+v) ? +v : d)

export function fromValues(v: Obj): Spec {
  const sp = emptySpec()
  sp.name = s(v.name)
  sp.image = s(v.image)
  sp.port = n(v.port, 8080)
  sp.replicas = n(v.replicas, 1)
  sp.hostname = s(v.hostname)
  sp.host = s(v.host)
  sp.hostMode = sp.hostname ? 'full' : sp.host ? 'sub' : 'none'
  sp.exposure = v.exposure === 'lan' ? 'lan' : 'public'
  sp.sso = v.sso === 'proxy' || v.sso === 'oidc' ? v.sso : 'none'
  const oidc = obj(v.oidc)
  if (Array.isArray(oidc.callbackPaths)) sp.oidcCallbacks = oidc.callbackPaths.map(String).join(', ')
  if (Array.isArray(oidc.groups)) sp.oidcGroups = oidc.groups.map(String).join(', ')
  sp.healthPath = s(obj(v.health).path)
  sp.env = Object.entries(obj(v.env)).map(([key, value]) => ({ key, value: s(value) }))
  sp.secretEnv = Array.isArray(v.secretEnv) ? v.secretEnv.map(String) : []
  sp.reload = v.reload === true
  sp.ports = (Array.isArray(v.ports) ? v.ports : []).map(p => {
    const { name, port, protocol, servicePort, ...extra } = obj(p)
    return { name: s(name), port: n(port, 0) || '', protocol: protocol === 'UDP' ? 'UDP' : 'TCP', servicePort: servicePort === undefined ? '' : n(servicePort, 0) || '', extra } as PortSpec
  })
  const lb = obj(v.loadBalancer)
  sp.lb = {
    enabled: lb.enabled === true, address: s(lb.address), pool: s(lb.pool),
    ports: Array.isArray(lb.ports) ? lb.ports.map(String) : [], preserveSourceIP: lb.preserveSourceIP === true,
  }
  const db = obj(v.database)
  const bk = obj(db.backup)
  sp.database = {
    enabled: db.enabled === true, instances: n(db.instances, 1), size: s(db.size, '5Gi'),
    backup: { enabled: bk.enabled !== false, schedule: s(bk.schedule, DB_BACKUP.schedule), retention: s(bk.retention, DB_BACKUP.retention) },
  }
  sp.volumes = Object.entries(obj(v.volumes)).map(([name, raw]) => {
    const { size, mountPath, backup, ...extra } = obj(raw)
    return { name, size: s(size, '1Gi'), mountPath: s(mountPath), backup: backup === true ? VOLUME_GROUP : typeof backup === 'string' ? backup : '', extra }
  })
  const res = obj(v.resources)
  sp.cpu = s(obj(res.requests).cpu)
  sp.memory = s(obj(res.requests).memory)
  sp.memoryLimit = s(obj(res.limits).memory)
  return sp
}

/** The host under the domain: the one typed, or the app's name. */
export const effHost = (sp: Spec) => sp.host.trim() || sp.name.trim()

const list = (t: string) => t.split(',').map(x => x.trim()).filter(Boolean)
const prune = (o: Obj) => {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]
  return Object.keys(o).length ? o : undefined
}

/** The values the form wants in the file. undefined: leave the key out. */
export function toValues(sp: Spec): Obj {
  const v: Obj = {
    name: sp.name.trim(),
    image: sp.image.trim(),
    port: sp.port === '' ? undefined : sp.port,
    replicas: sp.replicas !== 1 ? sp.replicas : undefined,
    host: sp.hostMode === 'sub' && effHost(sp) ? effHost(sp) : undefined,
    hostname: sp.hostMode === 'full' && sp.hostname.trim() ? sp.hostname.trim() : undefined,
    exposure: sp.exposure !== 'public' ? sp.exposure : undefined,
    sso: sp.sso !== 'none' ? sp.sso : undefined,
    oidc: sp.sso === 'oidc' ? prune({
      callbackPaths: list(sp.oidcCallbacks).join(',') !== '/auth/callback' && list(sp.oidcCallbacks).length ? list(sp.oidcCallbacks) : undefined,
      groups: list(sp.oidcGroups).length ? list(sp.oidcGroups) : undefined,
    }) : undefined,
    health: sp.healthPath.trim() ? { path: sp.healthPath.trim() } : undefined,
    env: sp.env.filter(e => e.key.trim()).length ? Object.fromEntries(sp.env.filter(e => e.key.trim()).map(e => [e.key.trim(), e.value])) : undefined,
    secretEnv: sp.secretEnv.filter(x => x.trim()).length ? sp.secretEnv.map(x => x.trim()).filter(Boolean) : undefined,
    reload: sp.reload || undefined,
    ports: sp.ports.length ? sp.ports.map(p => prune({
      ...(p.extra ?? {}), name: p.name.trim(), port: p.port === '' ? undefined : p.port,
      protocol: p.protocol !== 'TCP' ? p.protocol : undefined,
      servicePort: p.servicePort !== '' && p.servicePort !== p.port ? p.servicePort : undefined,
    })) : undefined,
    loadBalancer: sp.lb.enabled ? prune({
      enabled: true,
      address: sp.lb.address.trim() || undefined,
      pool: sp.lb.pool.trim() || undefined,
      ports: sp.lb.ports.length ? sp.lb.ports : undefined,
      preserveSourceIP: sp.lb.preserveSourceIP || undefined,
    }) : undefined,
    database: sp.database.enabled ? prune({
      enabled: true, instances: sp.database.instances !== 1 ? sp.database.instances : undefined, size: sp.database.size.trim() || undefined,
      // Only what differs from the chart's defaults.
      backup: prune({
        enabled: sp.database.backup.enabled ? undefined : false,
        schedule: sp.database.backup.enabled && sp.database.backup.schedule.trim() !== DB_BACKUP.schedule ? sp.database.backup.schedule.trim() : undefined,
        retention: sp.database.backup.enabled && sp.database.backup.retention.trim() !== DB_BACKUP.retention ? sp.database.backup.retention.trim() : undefined,
      }),
    }) : undefined,
    volumes: sp.volumes.length ? Object.fromEntries(sp.volumes.map(vo => {
      const out: Obj = { ...(vo.extra ?? {}), size: vo.size.trim(), mountPath: vo.mountPath.trim() }
      if (vo.backup.trim()) out.backup = vo.backup.trim() === VOLUME_GROUP ? true : vo.backup.trim()
      return [vo.name.trim(), out]
    })) : undefined,
    resources: prune({
      requests: prune({ cpu: sp.cpu.trim() || undefined, memory: sp.memory.trim() || undefined }),
      limits: prune({ memory: sp.memoryLimit.trim() || undefined }),
    }),
  }
  return v
}

// Which keys the form owns. A leaf (true) is replaced or removed as a
// whole; an object is merged key by key, so keys the form doesn't know
// (oidc.env, database.backup, ...) survive an edit.
type Owned = true | { [k: string]: Owned }
const OWNED: { [k: string]: Owned } = {
  name: true, image: true, port: true, replicas: true, host: true, hostname: true,
  exposure: true, sso: true, oidc: { callbackPaths: true, groups: true }, health: { path: true },
  env: true, secretEnv: true, reload: true, ports: true,
  loadBalancer: { enabled: true, address: true, pool: true, ports: true, preserveSourceIP: true },
  database: { enabled: true, instances: true, size: true, backup: { enabled: true, schedule: true, retention: true } }, volumes: true,
  resources: { requests: { cpu: true, memory: true }, limits: { memory: true } },
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** The file: a fresh one, or the existing one with only the form's changes
 * applied, so comments and unknown keys are kept. */
export function render(sp: Spec, base?: string): string {
  const want = toValues(sp)
  if (!base) {
    const doc = new Document(stripUndefined(want))
    doc.commentBefore = ` ${sp.name || 'app'}: staged by balsa console.\n Every option: charts/app/values.yaml in balsa.`
    return doc.toString(OUT)
  }
  const doc = parseDocument(base)
  // A base that isn't a YAML map (or isn't YAML): the form's file, whole.
  if (doc.errors.length || !isMap(doc.contents)) return new Document(stripUndefined(want)).toString(OUT)
  // Untouched: the file as it was, byte for byte.
  if (!sync(doc, [], want, OWNED)) return base
  // The yaml library writes every flow collection one way: follow the file's
  // own habit, `{ a: 1 }` or `{a: 1}`.
  return doc.toString(styleOf(base))
}

const OUT = { lineWidth: 0, flowCollectionPadding: true }
const ORDER = Object.keys(OWNED)

/** Sets a top-level key, putting a new one where it belongs in the usual
 * order rather than at the end. */
function setTop(doc: Document, k: string, v: unknown) {
  const map = doc.contents as YAMLMap
  if (doc.has(k)) { doc.set(k, doc.createNode(v)); return }
  const after = ORDER.slice(ORDER.indexOf(k) + 1)
  const i = map.items.findIndex(p => after.includes(String((p.key as { value?: unknown })?.value ?? p.key)))
  const pair = doc.createPair(k, v)
  if (i < 0) map.items.push(pair)
  else map.items.splice(i, 0, pair)
}

// charts/app's defaults for keys the form always has a value for.
const CHART_DEFAULTS: Record<string, unknown> = { port: 8080, 'database.size': '5Gi' }

function sync(doc: Document, path: string[], want: Obj, owned: { [k: string]: Owned }): boolean {
  let changed = false
  for (const [k, o] of Object.entries(owned)) {
    const p = [...path, k]
    const w = want[k]
    const cur = doc.getIn(p, false)
    const curJS = cur === undefined ? undefined : (doc.getIn(p, true) as { toJSON?: () => unknown })?.toJSON?.() ?? cur
    // A key the file leaves to the chart isn't written just to restate the
    // chart's default (the form reads a missing port as 8080).
    if (cur === undefined && !doc.hasIn(p) && p.join('.') in CHART_DEFAULTS && same(w, CHART_DEFAULTS[p.join('.')])) continue
    if (o === true || w === undefined || typeof w !== 'object' || Array.isArray(w)) {
      if (w === undefined) {
        if (doc.hasIn(p)) {
          changed = true
          if (o === true) doc.deleteIn(p)
          else clearOwned(doc, p, o) // keep the keys the form doesn't own
        }
      } else if (!same(curJS, w)) {
        changed = true
        if (p.length === 1) setTop(doc, k, w)
        else doc.setIn(p, doc.createNode(w))
      }
      continue
    }
    if (!isMap(doc.getIn(p, true))) {
      changed = true
      if (cur !== undefined) doc.deleteIn(p)
      if (p.length === 1) setTop(doc, k, stripUndefined(w as Obj))
      else doc.setIn(p, doc.createNode(stripUndefined(w as Obj)))
      continue
    }
    if (sync(doc, p, w as Obj, o)) changed = true
  }
  return changed
}

function clearOwned(doc: Document, p: string[], owned: { [k: string]: Owned }) {
  for (const [k, o] of Object.entries(owned)) {
    const q = [...p, k]
    if (!doc.hasIn(q)) continue
    if (o === true) doc.deleteIn(q)
    else clearOwned(doc, q, o)
  }
  const node = doc.getIn(p, true)
  if (isMap(node) && node.items.length === 0) doc.deleteIn(p)
}

function stripUndefined(o: Obj): Obj {
  const out: Obj = {}
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? stripUndefined(v as Obj) : v
  }
  return out
}

// --- validation, mirroring charts/app ---

export interface Issue { field: string; msg: string; level: 'error' | 'warn' }
export interface Ctx {
  editing: boolean
  takenNames: Set<string>
  domain: string
  hosts: Map<string, string> // host -> namespace using it
  pools: Pool[]
  services: Service[]
  /** The cluster runs the reloader component. undefined: can't tell. */
  reloader?: boolean
}

const DNS = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/
const QTY = /^\d+(\.\d+)?(Ki|Mi|Gi|Ti|K|M|G|T)?$/
const CPU = /^(\d+m|\d+(\.\d+)?)$/
const ENV = /^[A-Za-z_][A-Za-z0-9_]*$/

export function validate(sp: Spec, ctx: Ctx): Issue[] {
  const out: Issue[] = []
  const err = (field: string, msg: string) => out.push({ field, msg, level: 'error' })
  const warn = (field: string, msg: string) => out.push({ field, msg, level: 'warn' })
  const name = sp.name.trim()
  if (!name) err('name', 'A name is required: it becomes the namespace and the Application.')
  else if (!DNS.test(name) || name.length > 53) err('name', 'Lowercase letters, digits and dashes, at most 53 characters.')
  else if (!ctx.editing && ctx.takenNames.has(name)) err('name', `“${name}” is already taken by an app or namespace.`)

  const img = sp.image.trim()
  if (!img) err('image', 'An image is required, e.g. ghcr.io/example/app:1.0.0')
  else if (/\s/.test(img)) err('image', 'No spaces in an image reference.')
  else if (!/[:@]/.test(img.split('/').pop() || '')) warn('image', 'No tag: pin a version so a restart can’t change what runs.')
  else if (/:latest$/.test(img)) warn('image', '“latest” isn’t a version: pin one so git says what runs.')

  if (sp.port === '' || sp.port < 1 || sp.port > 65535) err('port', 'The port the app listens on, 1–65535.')
  if (sp.replicas < 0 || sp.replicas > 50) err('replicas', 'Between 0 and 50.')
  if (sp.replicas > 1 && sp.volumes.length) warn('replicas', 'Volumes are ReadWriteOnce: more than one replica can’t share them.')

  let fqdn = ''
  if (sp.hostMode === 'sub') {
    const h = effHost(sp)
    if (!h) err('host', 'A name under the domain, or choose “no website”.')
    else if (!/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(h)) err('host', 'Lowercase letters, digits, dashes and dots.')
    else fqdn = `${h}.${ctx.domain}`
  } else if (sp.hostMode === 'full') {
    if (!/^([a-z0-9]([-a-z0-9]*[a-z0-9])?\.)+[a-z]{2,}$/.test(sp.hostname.trim())) err('hostname', 'A full hostname, e.g. app.example.org')
    else fqdn = sp.hostname.trim()
  }
  if (fqdn) {
    const owner = ctx.hosts.get(fqdn)
    if (owner && owner !== name) err(sp.hostMode === 'sub' ? 'host' : 'hostname', `${fqdn} is already served by ${owner}.`)
  }
  if (sp.sso !== 'none' && sp.hostMode === 'none') err('sso', 'Sign-in needs a website (a host).')
  if (sp.sso === 'proxy' && fqdn) {
    const suffix = '.' + ctx.domain
    if (!fqdn.endsWith(suffix) || fqdn.slice(0, -suffix.length).includes('.'))
      err('sso', `The sign-in proxy needs a host directly under ${ctx.domain} (its wildcard callback covers one level).`)
  }
  if (sp.sso === 'oidc' && !list(sp.oidcCallbacks).every(p => p.startsWith('/'))) err('oidc', 'Callback paths start with /.')
  if (sp.healthPath && !sp.healthPath.startsWith('/')) err('health', 'A path, starting with /.')

  const seen = new Set<string>()
  sp.env.forEach((e, i) => {
    if (!e.key.trim()) return
    if (!ENV.test(e.key.trim())) err(`env.${i}`, `${e.key}: not a valid variable name.`)
    if (seen.has(e.key.trim())) err(`env.${i}`, `${e.key} is set twice.`)
    seen.add(e.key.trim())
    if (/(secret|password|token|api_?key)/i.test(e.key) && e.value) warn(`env.${i}`, `${e.key} looks secret: put it in the secret store and use secretEnv, not git.`)
  })
  sp.secretEnv.forEach((k, i) => { if (k.trim() && !/^[\w\-./]+$/.test(k.trim())) err(`secretEnv.${i}`, 'A secret store key, e.g. myapp/config') })
  if (sp.reload) {
    if (ctx.reloader === false) warn('reload', 'The reloader component isn’t on in this cluster: nothing restarts the app until it is (components.reloader.enabled).')
    if (!reloadWatches(sp).length) warn('reload', 'The app reads no secrets yet: nothing would restart it.')
  }

  const portNames = new Set(['http'])
  sp.ports.forEach((p, i) => {
    const nm = p.name.trim()
    if (!DNS.test(nm) || nm.length > 15) err(`ports.${i}`, 'Port names: lowercase DNS label, at most 15 characters.')
    else if (portNames.has(nm)) err(`ports.${i}`, nm === 'http' ? '“http” is the main port.' : `${nm} is used twice.`)
    portNames.add(nm)
    if (p.port === '' || p.port < 1 || p.port > 65535) err(`ports.${i}`, `${nm || 'port'}: 1–65535.`)
    if (p.servicePort !== '' && (p.servicePort < 1 || p.servicePort > 65535)) err(`ports.${i}`, `${nm}: service port 1–65535.`)
  })

  if (sp.lb.enabled) {
    if (!sp.ports.length && !sp.lb.ports.includes('http')) err('lb', 'A load balancer needs ports: add one, or put http on it.')
    sp.lb.ports.forEach(p => { if (!portNames.has(p)) err('lb', `${p} isn’t a port of this app.`) })
    const a = sp.lb.address.trim()
    if (a) {
      if (!isIPv4(a)) err('lb', `${a} isn’t an IPv4 address.`)
      else {
        const inPool = ctx.pools.filter(pl => poolAddresses(pl, 4096).includes(a))
        if (ctx.pools.length && !inPool.length) err('lb', `${a} isn’t in any MetalLB pool (${ctx.pools.map(p => p.addresses.join(', ')).join('; ')}).`)
        if (sp.lb.pool && inPool.length && !inPool.some(p => p.name === sp.lb.pool)) err('lb', `${a} isn’t in pool ${sp.lb.pool}.`)
        const used = usedAddresses(ctx.services).get(a)
        if (used && !used.startsWith(name + '/')) err('lb', `${a} is already used by ${used}.`)
      }
    }
  }

  if (sp.database.enabled) {
    if (!QTY.test(sp.database.size)) err('database', 'Size like 5Gi.')
    if (sp.database.instances < 1 || sp.database.instances > 5) err('database', '1 to 5 instances.')
    const b = sp.database.backup
    if (b.enabled) {
      if (b.schedule.trim().split(/\s+/).length !== 6) err('dbbackup', 'Six fields, seconds first: 0 30 2 * * * is 02:30 every day.')
      if (!/^[1-9]\d*[dwm]$/.test(b.retention.trim())) err('dbbackup', 'Keep backups for a number of days, weeks or months: 30d, 4w, 6m.')
    }
  }
  const vn = new Set<string>()
  sp.volumes.forEach((v, i) => {
    if (!DNS.test(v.name.trim())) err(`volumes.${i}`, 'Volume names: a DNS label.')
    if (vn.has(v.name.trim())) err(`volumes.${i}`, `${v.name} is used twice.`)
    vn.add(v.name.trim())
    if (!QTY.test(v.size.trim())) err(`volumes.${i}`, `${v.name || 'volume'}: size like 1Gi.`)
    if (!v.mountPath.startsWith('/')) err(`volumes.${i}`, `${v.name || 'volume'}: mount path must be absolute.`)
    if (v.backup.trim() && !DNS.test(v.backup.trim())) err(`volbackup.${i}`, 'A recurring job group: a DNS label, like backup.')
  })
  if (sp.cpu && !CPU.test(sp.cpu)) err('resources', 'CPU like 100m or 0.5.')
  if (sp.memory && !QTY.test(sp.memory)) err('resources', 'Memory like 128Mi.')
  if (sp.memoryLimit && !QTY.test(sp.memoryLimit)) err('resources', 'Memory limit like 256Mi.')
  if (!sp.memoryLimit && !sp.memory) warn('resources', 'No memory request or limit: on small nodes, one hungry app can starve the rest.')
  return out
}

/** The next free address in a pool. */
export function suggestAddress(pools: Pool[], services: Service[], pool?: string) {
  const used = usedAddresses(services)
  for (const p of pools) {
    if (pool && p.name !== pool) continue
    for (const a of poolAddresses(p)) if (!used.has(a)) return a
  }
  return ''
}

/** What a reload restarts the app for: the Secrets it reads. */
export function reloadWatches(sp: Spec): string[] {
  return [
    ...sp.secretEnv.map(k => k.trim()).filter(Boolean).map(k => `secret/${k}`),
    ...(sp.database.enabled ? ['its database credentials'] : []),
    ...(sp.sso === 'oidc' ? ['its OIDC client'] : []),
  ]
}
