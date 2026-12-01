import { Document, parseDocument } from 'yaml'
import type { AppFile, Firewall, Network, Policy, Proposal, Repo, RepoState } from './api'
import { isIPv4 } from './ip'
import { styleOf } from './yaml'

// The router's zone-based firewall (UniFi's, through unifi-operator's
// FirewallZone, FirewallPolicy and Network): what reaches what, and the
// policies the console writes, one per file next to the port forwards.

export const POLICY_PREFIX = 'firewall-'

/** UniFi's own zones. Custom zones (FirewallZone objects) come on top. */
export const BUILTIN_ZONES = ['Internal', 'External', 'Gateway', 'Vpn', 'Hotspot', 'Dmz']

export type Verdict = 'allow' | 'block' | 'conflict' | 'default'

/** Every zone: the built-in ones, the custom ones, and any a policy names. */
export function zoneNames(fw: Firewall): string[] {
  const custom = fw.zones.map(z => z.name)
  const named = fw.policies.flatMap(p => [p.source.zone, p.destination.zone])
  const all = [...BUILTIN_ZONES, ...custom, ...named].filter(Boolean)
  return [...new Set(all)]
}

export const isCustomZone = (fw: Firewall, zone: string) => fw.zones.some(z => z.name === zone)

/** The zone a network is in: its custom zone, else UniFi's default for its purpose. */
export function networkZone(fw: Firewall, n: Network): string {
  return fw.zones.find(z => z.networks.includes(n.name))?.name ?? (n.purpose === 'guest' ? 'Hotspot' : 'Internal')
}

const toNum = (ip: string) => {
  const p = ip.trim().split('.').map(Number)
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]
}

/** An address spec (an address, a CIDR, a range) as [low, high]. */
export function ipRange(spec: string): [number, number] | null {
  const s = spec.trim()
  if (s.includes('-')) {
    const [a, b] = s.split('-').map(toNum)
    return a !== null && b !== null && a <= b ? [a, b] : null
  }
  if (s.includes('/')) {
    const [x, bits] = s.split('/')
    const base = toNum(x), n = Number(bits)
    if (base === null || !Number.isInteger(n) || n < 0 || n > 32) return null
    const size = 2 ** (32 - n)
    const lo = Math.floor(base / size) * size
    return [lo, lo + size - 1]
  }
  const n = toNum(s)
  return n === null ? null : [n, n]
}

const inRange = (spec: string, ip: string) => {
  const r = ipRange(spec), n = toNum(ip)
  return !!r && n !== null && n >= r[0] && n <= r[1]
}

/** The network an address is on. */
export function networkOf(fw: Firewall, ip: string): Network | undefined {
  let best: Network | undefined, bestSize = Infinity
  for (const n of fw.networks) {
    const r = n.subnet ? ipRange(n.subnet) : null
    const v = toNum(ip)
    if (r && v !== null && v >= r[0] && v <= r[1] && r[1] - r[0] < bestSize) { best = n; bestSize = r[1] - r[0] }
  }
  return best
}

/** The zone an address is in: its network's, or External if it's public. */
export function zoneOfIP(fw: Firewall, ip: string): string | undefined {
  const n = networkOf(fw, ip)
  if (n) return networkZone(fw, n)
  if (isIPv4(ip) && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip)) return 'External'
  return undefined
}

const portIn = (spec: string, port: number) => spec.split(',').some(part => {
  const [a, b] = part.split('-').map(Number)
  return port >= a && port <= (Number.isFinite(b) ? b : a)
})

export interface Flow {
  src: string // zone
  srcIP?: string
  dst: string // zone
  dstIP?: string
  port?: number
  protocol: 'tcp' | 'udp' | 'icmp'
}

function endpointMatches(e: Policy['source'], zone: string, ip?: string, port?: number): boolean {
  if (e.zone !== zone) return false
  if (e.ips?.length) {
    if (!ip) return false // a policy for some addresses doesn't decide for all of them
    const hit = e.ips.some(s => inRange(s, ip))
    if (hit === !!e.invertIPs) return false
  }
  if (e.port) {
    if (port === undefined) return false
    if (portIn(e.port, port) === !!e.invertPorts) return false
  }
  return true
}

export function policyMatches(p: Policy, f: Flow): boolean {
  if (!p.enabled) return false
  const proto = p.protocol || 'all'
  if (!(proto === 'all' || proto === f.protocol || (proto === 'tcp_udp' && f.protocol !== 'icmp'))) return false
  // A policy on source ports doesn't decide a flow whose source port is
  // unknown (any): the check doesn't ask for one.
  if (p.source.port) return false
  return endpointMatches(p.source, f.src, f.srcIP) && endpointMatches(p.destination, f.dst, f.dstIP, f.port)
}

/** UniFi's built-in rule between two zones, where it's well known: custom
 *  zones are cut off from the other internal zones, the internet can't start
 *  connections inward, and internal zones reach the internet and gateway. */
export function defaultVerdict(fw: Firewall, src: string, dst: string): 'allow' | 'block' | undefined {
  if (src === 'External') return dst === 'External' ? undefined : 'block'
  if (dst === 'External') return 'allow'
  if (dst === 'Gateway') return src === 'Hotspot' || src === 'Gateway' ? undefined : 'allow'
  const custom = (z: string) => isCustomZone(fw, z)
  // Including between a custom zone's own networks.
  if (custom(src) || custom(dst)) return 'block'
  if (src === 'Internal' && dst === 'Internal') return 'allow'
  if ((src === 'Vpn' && dst === 'Internal') || (src === 'Internal' && dst === 'Vpn')) return 'allow'
  if (src === 'Hotspot' && dst !== 'Hotspot') return 'block'
  return undefined
}

/** What the policies say about a flow. */
export function evaluate(fw: Firewall, f: Flow): { verdict: Verdict; matches: Policy[]; fallback?: 'allow' | 'block' } {
  const matches = fw.policies.filter(p => policyMatches(p, f))
  const allow = matches.some(p => p.action === 'ALLOW'), block = matches.some(p => p.action !== 'ALLOW')
  const verdict: Verdict = allow && block ? 'conflict' : allow ? 'allow' : block ? 'block' : 'default'
  return { verdict, matches, fallback: verdict === 'default' ? defaultVerdict(fw, f.src, f.dst) : undefined }
}

/** The policies from one zone to another. */
export const between = (fw: Firewall, src: string, dst: string) => fw.policies.filter(p => p.source.zone === src && p.destination.zone === dst)

// ---- files ----

export interface PolicyDraft {
  id: string // the object's name, and the file's
  name: string // as the router shows it
  action: 'ALLOW' | 'BLOCK' | 'REJECT'
  protocol: 'all' | 'tcp' | 'udp' | 'tcp_udp' | 'icmp'
  src: { zone: string; ips: string }
  dst: { zone: string; ips: string; port: string }
  logging: boolean
}

export const emptyDraft = (): PolicyDraft => ({
  id: '', name: '', action: 'ALLOW', protocol: 'tcp', src: { zone: 'Internal', ips: '' }, dst: { zone: '', ips: '', port: '' }, logging: false,
})

export const canWritePolicies = (repo: Repo, fw?: Firewall) => !!(repo.forwardsPath && fw?.template && repo.writable)
export const policyPath = (repo: Repo, id: string) => `${repo.forwardsPath}/${POLICY_PREFIX}${id}.yaml`
export const policyFile = (state: RepoState | null, id: string): AppFile | undefined => state?.policies?.find(f => f.name === id)

const list = (s: string) => s.split(/[\s,]+/).map(x => x.trim()).filter(Boolean)

export function policyYAML(fw: Firewall, d: PolicyDraft, why: string): string {
  const t = fw.template!
  const ep = (zone: string, ips: string, port?: string) => {
    const e: Record<string, unknown> = { zone }
    if (list(ips).length) e.ips = list(ips)
    if (port?.trim()) e.port = port.replace(/\s+/g, '')
    return e
  }
  const spec: Record<string, unknown> = {
    ...t.spec,
    // Removing the file removes the policy: one the console wrote shouldn't
    // outlive its file, whatever the adopted ones do.
    ...('deletionPolicy' in t.spec ? { deletionPolicy: 'Delete' } : {}),
    name: d.name.trim() || d.id,
    action: d.action,
    protocol: d.protocol,
    source: ep(d.src.zone, d.src.ips),
    destination: ep(d.dst.zone, d.dst.ips, d.protocol === 'all' || d.protocol === 'icmp' ? '' : d.dst.port),
    ...(d.logging ? { logging: true } : {}),
    enabled: true,
  }
  const doc = new Document({
    apiVersion: t.apiVersion, kind: t.kind,
    metadata: { name: d.id, ...(t.namespace ? { namespace: t.namespace } : {}) },
    spec,
  })
  doc.commentBefore = ` Firewall policy, staged by balsa console. ${why}\n Its other settings are copied from the router's existing policies.` +
    ('deletionPolicy' in t.spec ? `\n deletionPolicy: Delete: deleting this file removes the policy from the router.` : '')
  return doc.toString({ lineWidth: 0 })
}

/** The console's own policy file with enabled set. */
export function setPolicyEnabled(content: string, on: boolean): string {
  const doc = parseDocument(content)
  doc.setIn(['spec', 'enabled'], on)
  // Only that line changes: the rest is written the way the file had it.
  return doc.toString(styleOf(content))
}

/** A draft from a policy, for editing one the console wrote. */
export function draftFrom(p: Policy): PolicyDraft {
  return {
    id: p.id, name: p.name, action: (p.action as PolicyDraft['action']) || 'ALLOW',
    protocol: (['all', 'tcp', 'udp', 'tcp_udp', 'icmp'].includes(p.protocol) ? p.protocol : 'all') as PolicyDraft['protocol'],
    src: { zone: p.source.zone, ips: (p.source.ips ?? []).join(', ') },
    dst: { zone: p.destination.zone, ips: (p.destination.ips ?? []).join(', '), port: p.destination.port ?? '' },
    logging: !!p.logging,
  }
}

export function policyIssues(d: PolicyDraft, fw: Firewall | undefined, editing?: string): string[] {
  const out: string[] = []
  if (!/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(d.id)) out.push(`${d.id || 'The id'}: lowercase letters, digits and dashes`)
  if (!d.src.zone) out.push('From: pick a zone')
  if (!d.dst.zone) out.push('To: pick a zone')
  for (const s of [...list(d.src.ips), ...list(d.dst.ips)]) if (!ipRange(s)) out.push(`${s}: an IPv4 address, a CIDR or a range (a-b)`)
  if (d.dst.port.trim() && !/^[0-9]+([-,][0-9]+)*$/.test(d.dst.port.replace(/\s+/g, ''))) out.push(`Port ${d.dst.port}: a port, a range (8000-8010) or a list (80,443)`)
  if (d.dst.port.trim() && (d.protocol === 'all' || d.protocol === 'icmp')) out.push('Ports need TCP or UDP')
  if (fw?.policies.some(p => p.id === d.id && p.id !== editing)) out.push(`${d.id}: there's a policy by that name already`)
  return out
}

/** Policy files staged in open pull requests. */
export function stagedPolicies(proposals: Proposal[], repo: Repo) {
  if (!repo.forwardsPath) return []
  const pre = `${repo.forwardsPath}/${POLICY_PREFIX}`
  return proposals.flatMap(p => p.changes.filter(c => c.path.startsWith(pre)).map(c => ({
    id: c.path.slice(pre.length).replace(/\.yaml$/, ''), deleting: !!c.delete, proposal: p, content: c.content ?? '',
  })))
}

export const describeEndpoint = (e: Policy['source'], withPort = true) =>
  `${e.zone}${e.ips?.length ? ` ${e.invertIPs ? 'not ' : ''}${e.ips.join(', ')}` : ''}${withPort && e.port ? ` :${e.invertPorts ? 'not ' : ''}${e.port}` : ''}`
