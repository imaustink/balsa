import type { Firewall, RepoState, Snapshot } from '../lib/api'
import { applyDNSEdits, ingressAddress, nameIssues, parseRecord, readBlocky, recordIssues } from '../lib/dns'
import { canWritePolicies, emptyDraft, policyIssues, policyPath, policyYAML, zoneOfIP, type PolicyDraft } from '../lib/firewall'
import { canWriteForwards, forwardIssues, forwardPath, forwardTargets, forwardYAML, slugID, type ForwardDraft } from '../lib/forwards'
import type { Node } from './components'

// Components that stand on their own on the grid, with no app: a router
// forward to any address (a NAS, a printer, another app's load balancer),
// a firewall rule, and a DNS record in Blocky. Each is its own file (or
// line in Blocky's), staged in the same pull request as the app, if there
// is one. A firewall rule can also sit on the app's load balancer or
// website: it's still its own file, drawn on the way in.

export type Loose =
  | { kind: 'forward'; key: string; d: ForwardDraft; idTouched?: boolean }
  | { kind: 'dns'; key: string; name: string; value: string }
  | { kind: 'policy'; key: string; d: PolicyDraft; idTouched?: boolean; on?: 'lb' | 'website' }

export const looseId = (l: Loose) => `loose:${l.key}`

/** The console can write them here. */
export const canWriteDNS = (snap: Snapshot, repo: RepoState | null) => !!(snap.cluster.repo.writable && snap.cluster.repo.dnsFile && repo?.dns)
export const canLooseForward = (snap: Snapshot) => canWriteForwards(snap.cluster.repo, snap.router)
export const canWriteRules = (snap: Snapshot) => canWritePolicies(snap.cluster.repo, snap.router?.firewall)

let seq = 0
export function newLoose(kind: 'forward' | 'dns' | 'policy'): Loose {
  const key = `${kind}-${++seq}`
  if (kind === 'policy') return withPolicyID({ kind, key, d: emptyDraft() })
  return kind === 'forward'
    ? { kind, key, d: { id: '', name: '', protocol: 'tcp', wanPort: '', forwardIP: '', forwardPort: '' } }
    : { kind, key, name: '', value: '' }
}

type PolicyLoose = Extract<Loose, { kind: 'policy' }>

/** A rule on the app's load balancer or website: an allow, from the first
 *  zone that can't reach it now, to its address and ports. */
export function ruleOn(on: 'lb' | 'website', app: string, ip: string, ports: { port: number; protocol: string }[], from: string, fw?: Firewall): Loose {
  const l = newLoose('policy') as PolicyLoose
  const protos = new Set(ports.map(p => p.protocol.toLowerCase()))
  const protocol = protos.size > 1 ? 'tcp_udp' : protos.has('udp') ? 'udp' : 'tcp'
  const d: PolicyDraft = {
    ...l.d, action: 'ALLOW', protocol, name: `${from} to ${app || 'app'}`,
    src: { zone: from, ips: '' },
    dst: { zone: (fw && ip ? zoneOfIP(fw, ip) : '') ?? '', ips: ip, port: ports.map(p => p.port).join(',') },
  }
  return withPolicyID({ ...l, d, on })
}

/** A rule's object name follows what it says until it's typed. */
export function withPolicyID(l: PolicyLoose): PolicyLoose {
  if (l.idTouched) return l
  const d = l.d
  return { ...l, d: { ...d, id: slugID(d.name || `${d.src.zone || 'x'}-to-${d.dst.zone || 'x'}${d.dst.port ? '-' + d.dst.port.split(/[,-]/)[0] : ''}`) } }
}

/** A forward's object name follows its name and WAN port until it's typed. */
export function withForwardID(l: Extract<Loose, { kind: 'forward' }>, label?: string): Extract<Loose, { kind: 'forward' }> {
  if (l.idTouched) return l
  return { ...l, d: { ...l.d, id: slugID(`${l.d.name || label?.split('/').pop() || 'forward'}-${l.d.wanPort}`) } }
}

export function looseNode(l: Loose): Node {
  const id = looseId(l)
  if (l.kind === 'forward') {
    const d = l.d
    return { id, kind: 'forward', title: `WAN :${d.wanPort || '?'}`, lines: [`→ ${d.forwardIP || '?'}:${d.forwardPort || d.wanPort || '?'}/${d.protocol.replace('tcp_udp', 'tcp+udp')}`], children: [] }
  }
  if (l.kind === 'policy') {
    const d = l.d
    const verb = d.action === 'ALLOW' ? 'Allow' : d.action === 'BLOCK' ? 'Block' : 'Reject'
    return { id, kind: 'policy', title: `${verb} ${d.src.zone || '?'}${d.src.ips.trim() ? ` ${d.src.ips.trim()}` : ''}`, lines: [`${protoLabel(d.protocol)}${d.dst.port ? ` :${d.dst.port}` : ''}`], children: [] }
  }
  return { id, kind: 'dns', title: l.name || 'record', lines: [l.value || 'no answer yet'], children: [] }
}

const protoLabel = (p: PolicyDraft['protocol']) => (p === 'tcp_udp' ? 'tcp+udp' : p === 'all' ? 'any protocol' : p)

/** Where it leads: an address, and what's there if the console knows. */
export function looseDest(l: Loose, snap: Snapshot): { title: string; line: string } {
  const targets = forwardTargets(snap.services ?? [], snap.nodes ?? [])
  const what = (ip: string) => ip === ingressAddress(snap) ? 'the ingress' : targets.find(t => t.ip === ip)?.label ?? 'outside the cluster'
  if (l.kind === 'policy') {
    const d = l.d, ip = d.dst.ips.trim().split(/[\s,]+/)[0] ?? ''
    return { title: d.dst.ips.trim() || `all of ${d.dst.zone || '?'}`, line: `${d.dst.zone || '?'} zone${ip && !d.dst.ips.includes(',') ? ` · ${what(ip)}` : ''}` }
  }
  if (l.kind === 'forward') {
    const ip = l.d.forwardIP.trim()
    return { title: `${ip || '?'}:${l.d.forwardPort || l.d.wanPort || '?'}`, line: ip ? what(ip) : 'no address yet' }
  }
  const r = parseRecord(l.name, l.value)
  if (r.cname) return { title: r.cname, line: 'another name' }
  if (r.addrs.length) return { title: r.addrs.join(', '), line: what(r.addrs[0]) }
  return { title: '?', line: 'no answer yet' }
}

/** What's wrong with each, by key. */
export function looseIssues(all: Loose[], snap: Snapshot): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const fwds = all.filter((l): l is Extract<Loose, { kind: 'forward' }> => l.kind === 'forward')
  for (const l of all) {
    if (l.kind === 'forward') {
      out.set(l.key, forwardIssues(l.d, snap.router, [], fwds.filter(f => f.key !== l.key).map(f => f.d)))
    } else if (l.kind === 'policy') {
      const iss = policyIssues(l.d, snap.router?.firewall)
      if (l.d.id && all.some(o => o.kind === 'policy' && o.key !== l.key && o.d.id === l.d.id)) iss.push(`${l.d.id}: two rules by that name`)
      out.set(l.key, iss)
    } else {
      const name = l.name.trim()
      const iss = [...nameIssues(name), ...recordIssues(l.value)]
      if (name && all.some(o => o.kind === 'dns' && o.key !== l.key && o.name.trim() === name)) iss.push(`${name} is on the grid twice`)
      out.set(l.key, iss)
    }
  }
  return out
}

/** A record that would replace one Blocky has. */
export function replaces(l: Loose, repo: RepoState | null): string | undefined {
  if (l.kind !== 'dns') return undefined
  return readBlocky(repo?.dns?.content).records.find(r => r.name === l.name.trim())?.value
}

/** The files they stage, and the lines that say so in the pull request. */
export function looseChanges(all: Loose[], snap: Snapshot, repo: RepoState | null) {
  const out = { changes: [] as { path: string; content?: string; before?: string }[], lines: [] as string[] }
  for (const l of all) {
    if (l.kind !== 'forward' || !snap.router?.template) continue
    const d = l.d
    out.changes.push({ path: forwardPath(snap.cluster.repo, d.id), content: forwardYAML(snap.router, d, `To ${looseDest(l, snap).line}.`) })
    out.lines.push(`- Router port forward: WAN :${d.wanPort}/${d.protocol} to ${d.forwardIP}:${d.forwardPort || d.wanPort}`)
  }
  const fw = snap.router?.firewall
  for (const l of all) {
    if (l.kind !== 'policy' || !fw?.template) continue
    const d = l.d
    out.changes.push({ path: policyPath(snap.cluster.repo, d.id), content: policyYAML(fw, d, d.name ? `${d.name}.` : '') })
    out.lines.push(`- Firewall policy: ${d.action.toLowerCase()} ${protoLabel(d.protocol)} from ${d.src.zone}${d.src.ips.trim() ? ` ${d.src.ips.trim()}` : ''} to ${d.dst.ips.trim() || d.dst.zone}${d.dst.port ? ` :${d.dst.port}` : ''}`)
  }
  const recs = all.filter((l): l is Extract<Loose, { kind: 'dns' }> => l.kind === 'dns')
  if (recs.length && snap.cluster.repo.dnsFile) {
    const before = repo?.dns?.content ?? ''
    out.changes.push({ path: snap.cluster.repo.dnsFile, content: applyDNSEdits(before, recs.map(r => ({ kind: 'record', name: r.name.trim(), value: r.value.trim() }))), before })
    for (const r of recs) out.lines.push(`- DNS record: ${r.name.trim()} → ${r.value.trim()}${replaces(r, repo) ? ` (was ${replaces(r, repo)})` : ''}`)
  }
  return out
}
