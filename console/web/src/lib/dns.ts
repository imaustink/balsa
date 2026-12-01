import { Document, isMap, parseDocument } from 'yaml'
import type { Answer, Lookup, Proposal, Repo, Snapshot } from './api'
import { isIPv4 } from './ip'
import { styleOf } from './yaml'

// Blocky's config, as the console edits it: its values file in the config
// repo (balsa's blocky component merges `config:` over its defaults). Only
// the parts the page knows are touched; comments and everything else stay.

/** A local record: customDNS.mapping. A name answers for its subdomains too. */
export interface DNSRecord {
  name: string
  value: string // as written: "192.0.2.10,2001:db8::1", "CNAME(other.name)"
  addrs: string[]
  cname?: string
  other: string[] // TXT(...) and the like, kept as is
}

/** Conditional forwarding: names under a domain go to these resolvers. */
export interface Forwarder { domain: string; servers: string }

export interface BlockyView {
  records: DNSRecord[]
  conditional: Forwarder[]
  upstreams?: string[] // as set in the file; undefined: balsa's defaults
  blocking?: { lists: string[]; groups: Record<string, string[]> }
  error?: string
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

export function parseRecord(name: string, value: string): DNSRecord {
  const r: DNSRecord = { name, value, addrs: [], other: [] }
  for (const part of value.split(',').map(s => s.trim()).filter(Boolean)) {
    const cn = part.match(/^CNAME\((.+)\)$/i)
    if (cn) r.cname = cn[1].trim().replace(/\.$/, '')
    else if (isIPv4(part) || part.includes(':')) r.addrs.push(part)
    else r.other.push(part)
  }
  return r
}

export function readBlocky(content: string | undefined): BlockyView {
  const out: BlockyView = { records: [], conditional: [] }
  if (!content?.trim()) return out
  let v: Record<string, unknown>
  try {
    const doc = parseDocument(content)
    if (doc.errors.length) return { ...out, error: doc.errors[0].message }
    v = asObj(doc.toJS())
  } catch (e) {
    return { ...out, error: (e as Error).message }
  }
  const cfg = asObj(v.config)
  for (const [name, value] of Object.entries(asObj(asObj(cfg.customDNS).mapping))) {
    out.records.push(parseRecord(name, String(value ?? '')))
  }
  out.records.sort((a, b) => byName(a.name, b.name))
  for (const [domain, servers] of Object.entries(asObj(asObj(cfg.conditional).mapping))) {
    out.conditional.push({ domain, servers: String(servers ?? '') })
  }
  out.conditional.sort((a, b) => byName(a.domain, b.domain))
  const groups = asObj(asObj(cfg.upstreams).groups)
  if (Object.keys(groups).length) out.upstreams = Object.values(groups).flatMap(g => (Array.isArray(g) ? g.map(String) : []))
  const blocking = asObj(cfg.blocking)
  const lists = Object.keys(asObj(blocking.denylists))
  if (lists.length) {
    const cg = asObj(blocking.clientGroupsBlock)
    out.blocking = { lists, groups: Object.fromEntries(Object.entries(cg).map(([k, g]) => [k, Array.isArray(g) ? g.map(String) : []])) }
  }
  return out
}

/** Names sort by domain, then by label: all of example.com together. */
export const byName = (a: string, b: string) => {
  const ka = a.split('.').reverse().join('.'), kb = b.split('.').reverse().join('.')
  return ka < kb ? -1 : ka > kb ? 1 : 0
}

/** A change to the file: set (value) or remove (null) one entry. */
export type DNSEdit =
  | { kind: 'record'; name: string; value: string | null }
  | { kind: 'forward'; domain: string; servers: string | null }

const OUT = { lineWidth: 0 } as const

/** The file with the edits made, keeping what it had. */
export function applyDNSEdits(content: string | undefined, edits: DNSEdit[]): string {
  const parsed = content?.trim() ? parseDocument(content) : null
  let doc: Document
  if (parsed && isMap(parsed.contents)) {
    doc = parsed as unknown as Document
  } else {
    doc = new Document({})
    doc.commentBefore = " Blocky's config for this cluster, merged over balsa's defaults (maps merge,\n lists replace). Its records are edited from balsa console's DNS page."
  }
  for (const e of edits) {
    const path = e.kind === 'record' ? ['config', 'customDNS', 'mapping'] : ['config', 'conditional', 'mapping']
    const key = e.kind === 'record' ? e.name : e.domain
    const value = e.kind === 'record' ? e.value : e.servers
    if (value === null) {
      doc.deleteIn([...path, key])
      // Leave no empty maps behind.
      for (let i = path.length; i > 0; i--) {
        const m = doc.getIn(path.slice(0, i))
        if (isMap(m) && m.items.length === 0) doc.deleteIn(path.slice(0, i))
        else break
      }
    } else {
      doc.setIn([...path, key], value)
    }
  }
  const s = doc.toString(parsed && isMap(parsed.contents) ? styleOf(content!) : OUT)
  return s.trim() === '{}' ? '' : s
}

/** The name's record: its own or a parent's (a record covers subdomains). */
export function coveringRecord(records: DNSRecord[], name: string): DNSRecord | undefined {
  let best: DNSRecord | undefined
  for (const r of records) {
    if ((name === r.name || name.endsWith('.' + r.name)) && (!best || r.name.length > best.name.length)) best = r
  }
  return best
}

const DNS_NAME = /^(?=.{1,253}$)([a-z0-9_]([-a-z0-9_]{0,61}[a-z0-9])?\.)*[a-z0-9_]([-a-z0-9_]{0,61}[a-z0-9])?$/

export function nameIssues(name: string): string[] {
  if (!name) return ['A name is needed']
  if (!DNS_NAME.test(name)) return [`${name}: lowercase letters, digits, dashes and dots`]
  return []
}

/** What's wrong with a record's value. */
export function recordIssues(value: string): string[] {
  const out: string[] = []
  const r = parseRecord('x', value)
  if (!value.trim()) return ['An address, or CNAME(name)']
  if (r.cname && (r.addrs.length || r.other.length)) out.push('A CNAME stands alone')
  if (r.cname && !DNS_NAME.test(r.cname)) out.push(`${r.cname}: not a name`)
  for (const o of r.other) if (!/^[A-Z]+\(.*\)$/.test(o)) out.push(`${o}: not an IPv4 or IPv6 address`)
  return out
}

/** Resolvers for conditional forwarding: addresses, optionally with a
 *  port or a scheme (tcp-tls:, https://). */
export function serverIssues(servers: string): string[] {
  const list = servers.split(',').map(s => s.trim()).filter(Boolean)
  if (!list.length) return ['At least one resolver']
  return list.filter(s => !/^([a-z-]+:(\/\/)?)?[\w.:[\]/-]+(#[\w.-]+)?$/i.test(s)).map(s => `${s}: not a resolver address`)
}

/** Blocky's LAN address: its LoadBalancer. */
export function blockyAddress(snap: Snapshot): string | undefined {
  const lb = (snap.services ?? []).find(s => s.type === 'LoadBalancer' && s.name === 'blocky-lb')
  return lb?.addresses?.[0]
}

/** Where the LAN reaches the ingress: Traefik's own LoadBalancer. */
export function ingressAddress(snap: Snapshot): string | undefined {
  const t = (snap.services ?? []).find(s => s.type === 'LoadBalancer' && s.namespace === 'kube-system' && s.name === 'traefik')
  return t?.addresses?.[0] ?? (snap.services ?? []).find(s => s.type === 'LoadBalancer' && s.namespace === 'kube-system' && s.name.startsWith('traefik'))?.addresses?.[0]
}

/** Every hostname the cluster serves, with whether it's LAN-only. */
export function clusterHosts(snap: Snapshot): { host: string; lan: boolean; ns: string }[] {
  const seen = new Map<string, { host: string; lan: boolean; ns: string }>()
  for (const i of snap.ingresses ?? []) for (const h of i.hosts ?? []) if (h && !h.includes('*') && !seen.has(h)) seen.set(h, { host: h, lan: i.lan, ns: i.namespace })
  return [...seen.values()].sort((a, b) => byName(a.host, b.host))
}

const PRIVATE = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^fd/i, /^fc/i]
export const isPrivate = (ip: string) => PRIVATE.some(r => r.test(ip))

export const fmtLookup = (l?: Lookup) => !l ? '—' : l.error ? 'no answer' : l.nx ? 'no such name' : [l.cname ? `→ ${l.cname}` : '', ...(l.addrs ?? [])].filter(Boolean).join(' ')

/** How a record stands: is Blocky answering with what the file says? */
export function recordState(r: DNSRecord, a?: Answer): 'live' | 'pending' | 'unknown' {
  if (!a || a.lan.error) return 'unknown'
  if (r.cname) return a.lan.cname?.toLowerCase() === r.cname.toLowerCase() ? 'live' : 'pending'
  const want = r.addrs.filter(isIPv4)
  if (!want.length) return 'unknown'
  const got = new Set(a.lan.addrs ?? [])
  return want.every(x => got.has(x)) ? 'live' : 'pending'
}

/** Changes to the DNS file waiting in open pull requests. */
export function stagedDNS(proposals: Proposal[], repo: Repo) {
  if (!repo.dnsFile) return []
  return proposals.filter(p => p.changes.some(c => c.path === repo.dnsFile)).map(p => ({ proposal: p, content: p.changes.find(c => c.path === repo.dnsFile)!.content ?? '' }))
}

/** What a proposal changes, record by record, against the current file. */
export function diffRecords(before: BlockyView, after: BlockyView) {
  const b = new Map(before.records.map(r => [r.name, r.value])), a = new Map(after.records.map(r => [r.name, r.value]))
  const out: { name: string; was?: string; now?: string }[] = []
  for (const [n, v] of a) if (b.get(n) !== v) out.push({ name: n, was: b.get(n), now: v })
  for (const [n, v] of b) if (!a.has(n)) out.push({ name: n, was: v })
  return out
}
