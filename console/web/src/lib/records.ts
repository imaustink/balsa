import type { DNSRecord, Firewall, Network, Node, Service, Snapshot } from './api'
import { isPrivate } from './dns'
import { ipRange, networkOf, networkZone } from './firewall'
import { homeIP } from './vpn'
import { isIPv4 } from './ip'

// The public DNS records the cluster keeps (external-dns's DNSEndpoints),
// and where each one leads: to the router's internet address, to a
// LoadBalancer on the LAN, to another record, or away from the cluster.

/** Where a record leads. */
export type Goes =
  | { kind: 'wan' } // an address the internet reaches the router by
  | { kind: 'gate'; service: Service; ip: string } // a LoadBalancer's address: LAN only
  | { kind: 'record'; to: string } // a CNAME to a record the cluster keeps too
  | { kind: 'away'; to: string } // somewhere else: a third party, or a LAN address no Service has
  | { kind: 'none' } // a record that names nothing (TXT, say), or has no targets

export interface Rec {
  r: DNSRecord
  key: string // name and type: a name can have an A and an AAAA
  goes: Goes
  /** The record it ends at, following CNAMEs: itself when it isn't a CNAME
   *  to one of ours. */
  root: string
}

export const recKey = (r: DNSRecord) => `${r.name} ${r.type}`

const inCIDRs = (ip: string, cidrs: string[]) => {
  if (!isIPv4(ip)) return false
  const n = ipRange(ip)
  return !!n && cidrs.some(c => { const r = ipRange(c); return !!r && n[0] >= r[0] && n[0] <= r[1] })
}

/** Each record, and where it leads. `wanIP`: the router's internet address,
 *  if known; otherwise any public address that isn't a LoadBalancer's is
 *  taken for it. `lanCIDRs`: addresses that are the LAN's, besides the
 *  private ranges. */
export function classifyRecords(records: DNSRecord[], o: { wanIP?: string; lbs: Service[]; lanCIDRs?: string[] }): Rec[] {
  const names = new Set(records.map(r => r.name))
  const lan = (ip: string) => isPrivate(ip) || inCIDRs(ip, o.lanCIDRs ?? [])
  const out: Rec[] = records.map(r => {
    const ts = r.targets ?? []
    let goes: Goes = { kind: 'none' }
    if (r.type === 'A' || r.type === 'AAAA') {
      const lb = ts.map(t => ({ t, s: o.lbs.find(s => s.addresses?.includes(t)) })).find(x => x.s)
      if (o.wanIP && ts.includes(o.wanIP)) goes = { kind: 'wan' }
      else if (lb) goes = { kind: 'gate', service: lb.s!, ip: lb.t }
      else if (ts.some(t => !lan(t))) goes = { kind: 'wan' }
      else if (ts.length) goes = { kind: 'away', to: ts[0] }
    } else if (r.type === 'CNAME' && ts.length) {
      goes = names.has(ts[0]) && ts[0] !== r.name ? { kind: 'record', to: ts[0] } : { kind: 'away', to: ts[0] }
    }
    return { r, key: recKey(r), goes, root: r.name }
  })
  // Follow CNAMEs to where they end. A loop ends nowhere: each record in
  // it is its own end.
  const byName = new Map<string, Rec>()
  for (const x of out) if (!byName.has(x.r.name) || x.goes.kind !== 'record') byName.set(x.r.name, x)
  for (const x of out) {
    let at = x
    const seen = new Set([x.r.name])
    let loop = false
    while (at.goes.kind === 'record') {
      const next = byName.get(at.goes.to)
      if (!next) break
      if (seen.has(next.r.name)) { loop = true; break }
      seen.add(next.r.name)
      at = next
    }
    x.root = loop ? x.r.name : at.r.name
  }
  return out
}

/** The records a name resolves through, itself first: its CNAMEs on to the
 *  end of the chain. */
export function chainDown(recs: Rec[], name: string): Rec[] {
  const out: Rec[] = []
  const seen = new Set<string>()
  let names = [name]
  while (names.length) {
    const here = recs.filter(x => names.includes(x.r.name) && !seen.has(x.key))
    for (const x of here) seen.add(x.key)
    out.push(...here)
    names = here.flatMap(x => (x.goes.kind === 'record' ? [x.goes.to] : []))
  }
  return out
}

/** The records that resolve through a name: it, and every CNAME to it. */
export function chainUp(recs: Rec[], name: string): Rec[] {
  const out: Rec[] = []
  const seen = new Set<string>()
  let names = [name]
  while (names.length) {
    const here = recs.filter(x => (names.includes(x.r.name) || (x.goes.kind === 'record' && names.includes(x.goes.to))) && !seen.has(x.key))
    for (const x of here) seen.add(x.key)
    out.push(...here)
    names = here.map(x => x.r.name)
  }
  return out
}

/** Where a record ends up, in a few words. */
export function goesLabel(recs: Rec[], x: Rec): string {
  const end = recs.find(y => y.r.name === x.root && y.goes.kind !== 'record') ?? x
  const g = end.goes
  return g.kind === 'wan' ? 'the router' : g.kind === 'gate' ? g.ip : g.kind === 'away' ? g.to : g.kind === 'record' ? g.to : (x.r.targets ?? []).join(' ') || '—'
}

/** The network the cluster's nodes are on (the one most of them are on),
 *  with its firewall zone. Undefined: no firewall known, or no node in a
 *  network it knows. */
export function nodeNetwork(snap: Snapshot): { net: Network; zone: string; nodes: number; others: number } | undefined {
  const fw: Firewall | undefined = snap.router?.firewall
  if (!fw?.networks?.length) return undefined
  const count = new Map<string, { net: Network; n: number }>()
  const nodes = (snap.nodes ?? []).filter(n => homeIP(n))
  for (const n of nodes) {
    const net = networkOf(fw, homeIP(n)!)
    if (!net) continue
    const c = count.get(net.id) ?? { net, n: 0 }
    c.n++
    count.set(net.id, c)
  }
  const best = [...count.values()].sort((a, b) => b.n - a.n || a.net.name.localeCompare(b.net.name))[0]
  if (!best) return undefined
  return { net: best.net, zone: networkZone(fw, best.net), nodes: best.n, others: nodes.length - best.n }
}

/** The nodes at home on other networks than the plate's (net), by network,
 *  in the firewall's order. A node on no network the firewall knows stays
 *  on the plate. */
export function nodesElsewhere(snap: Snapshot, net: Network | undefined): { net: Network; zone: string; nodes: Node[] }[] {
  const fw: Firewall | undefined = snap.router?.firewall
  if (!fw?.networks?.length || !net) return []
  const by = new Map<string, Node[]>()
  for (const n of snap.nodes ?? []) {
    const ip = homeIP(n)
    const at = ip ? networkOf(fw, ip) : undefined
    if (!at || at.id === net.id) continue
    by.set(at.id, [...(by.get(at.id) ?? []), n])
  }
  return fw.networks.filter(x => by.has(x.id)).map(x => ({ net: x, zone: networkZone(fw, x), nodes: by.get(x.id)! }))
}

/** "Servers · VLAN 4 · Servers zone": what's known of it. */
export function networkLabel(n: { net: Network; zone: string }) {
  return [n.net.name, n.net.vlan ? `VLAN ${n.net.vlan}` : '', n.zone ? `${n.zone} zone` : ''].filter(Boolean).join(' · ')
}

/** A network's subnet as a CIDR, and its gateway: "192.0.2.1/24" is the
 *  router's address on 192.0.2.0/24. */
export function subnetParts(subnet?: string): { cidr: string; gateway?: string } | undefined {
  if (!subnet) return undefined
  const [ip, bits] = subnet.split('/')
  const r = ipRange(subnet)
  if (!r || !bits) return { cidr: subnet }
  const base = [24, 16, 8, 0].map(s => (r[0] >>> s) & 255).join('.')
  return { cidr: `${base}/${bits}`, gateway: ip !== base ? ip : undefined }
}
