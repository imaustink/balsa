import { Document } from 'yaml'
import type { AppFile, Forward, Node, Proposal, Repo, RepoState, Router, Service } from './api'
import { isIPv4 } from './ip'

// Router port forwards the console writes: one object per file, in
// repo.forwardsPath, shaped like the router's existing forwards.

export const FORWARD_PREFIX = 'portforward-'
export type Proto = 'tcp' | 'udp' | 'tcp_udp'

export interface ForwardDraft {
  id: string // the object's name, and the file's
  name: string // as the router shows it
  protocol: Proto
  wanPort: string
  forwardIP: string
  forwardPort: string // '' or the WAN port: the same
}

/** Forwards can be written here: a folder for them, a router whose forwards
 *  the console reads (for their shape), and credentials. */
export const canWriteForwards = (repo: Repo, router?: Router) => !!(repo.forwardsPath && router?.template && repo.writable)

export const forwardPath = (repo: Repo, id: string) => `${repo.forwardsPath}/${FORWARD_PREFIX}${id}.yaml`

/** The console's own file for a forward, if it wrote it. */
export function forwardFile(state: RepoState | null, id: string): AppFile | undefined {
  return state?.forwards?.find(f => f.name === id)
}

export function forwardYAML(router: Router, d: ForwardDraft, why: string): string {
  const t = router.template!
  const spec: Record<string, unknown> = {
    ...t.spec,
    // Removing the file closes the port: a forward the console opened
    // shouldn't outlive its file, whatever the adopted ones do.
    ...('deletionPolicy' in t.spec ? { deletionPolicy: 'Delete' } : {}),
    name: d.name.trim() || d.id,
    protocol: d.protocol,
    wanPort: d.wanPort.trim(),
    forwardIP: d.forwardIP.trim(),
    ...(d.forwardPort.trim() && d.forwardPort.trim() !== d.wanPort.trim() ? { forwardPort: d.forwardPort.trim() } : {}),
    enabled: true,
  }
  const doc = new Document({
    apiVersion: t.apiVersion, kind: t.kind,
    metadata: { name: d.id, ...(t.namespace ? { namespace: t.namespace } : {}) },
    spec,
  })
  doc.commentBefore = ` Router port forward, staged by balsa console. ${why}\n Its other settings are copied from the router's existing forwards.` +
    ('deletionPolicy' in t.spec ? `\n deletionPolicy: Delete: deleting this file removes the forward from the router.` : '')
  return doc.toString({ lineWidth: 0 })
}

const overlaps = (a: string, b: string) => a === b || a === 'tcp_udp' || b === 'tcp_udp'
const portRange = (p: string): [number, number] | null => {
  const m = p.trim().match(/^(\d+)(?:-(\d+))?$/)
  if (!m) return null
  const a = +m[1], b = m[2] ? +m[2] : a
  return a >= 1 && b <= 65535 && a <= b ? [a, b] : null
}

/** What's wrong with a draft, against the router's forwards (`except`: the
 *  ones it replaces) and other drafts staged with it. */
export function forwardIssues(d: ForwardDraft, router: Router | undefined, except: string[] = [], others: ForwardDraft[] = []): string[] {
  const out: string[] = []
  if (!/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(d.id)) out.push(`${d.id || 'The id'}: lowercase letters, digits and dashes`)
  const wan = portRange(d.wanPort)
  if (!wan) out.push(`WAN port ${d.wanPort || '?'}: a port (1-65535) or a range (8000-8010)`)
  if (d.forwardPort.trim() && !portRange(d.forwardPort)) out.push(`Forward port ${d.forwardPort}: a port`)
  if (!isIPv4(d.forwardIP.trim())) out.push(`${d.forwardIP || 'The target'}: an IPv4 address`)
  const existing = (router?.forwards ?? []).filter(f => !except.includes(f.id))
  if (existing.some(f => f.id === d.id) || others.some(o => o.id === d.id)) out.push(`${d.id}: there's a forward by that name already`)
  if (wan) {
    const clash = [...existing.filter(f => f.enabled).map(f => ({ name: f.name, protocol: f.protocol, wanPort: f.wanPort })), ...others]
      .find(f => { const r = portRange(f.wanPort); return r && overlaps(f.protocol, d.protocol) && r[0] <= wan[1] && wan[0] <= r[1] })
    if (clash) out.push(`WAN :${d.wanPort} ${d.protocol} is taken by ${clash.name}`)
  }
  return out
}

/** Where a forward can point: LoadBalancer addresses and nodes. */
export interface ForwardTarget { ip: string; label: string; ports: { port: number; protocol: string; name?: string }[] }

export function forwardTargets(services: Service[], nodes: Node[]): ForwardTarget[] {
  const out: ForwardTarget[] = []
  for (const s of services) {
    if (s.type !== 'LoadBalancer') continue
    for (const ip of s.addresses ?? []) out.push({ ip, label: `${s.namespace}/${s.name}`, ports: (s.ports ?? []).map(p => ({ port: p.port, protocol: p.protocol, name: p.name })) })
  }
  for (const n of nodes) if (n.ip) out.push({ ip: n.ip, label: `node ${n.name}`, ports: [] })
  return out
}

/** Forwards to an address. */
export const forwardsTo = (router: Router | undefined, ip: string) => (router?.forwards ?? []).filter(f => f.forwardIP === ip)

/** Forward files staged in open pull requests. */
export function stagedForwards(proposals: Proposal[], repo: Repo) {
  if (!repo.forwardsPath) return []
  const pre = `${repo.forwardsPath}/${FORWARD_PREFIX}`
  return proposals.flatMap(p => p.changes.filter(c => c.path.startsWith(pre)).map(c => ({
    id: c.path.slice(pre.length).replace(/\.yaml$/, ''), deleting: !!c.delete, proposal: p,
    wanPort: c.content?.match(/wanPort:\s*"?([\d-]+)/)?.[1], forwardIP: c.content?.match(/forwardIP:\s*([\d.]+)/)?.[1],
  })))
}

export const slugID = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63)

/** An object name as it's typed: the same characters as slugID, but a
 *  dash may end it for now (the next keystroke may follow it); the issues
 *  check catches one left at the end. */
export const typingID = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 63)

export const toProto = (p: string): Proto => (p.toLowerCase() === 'udp' ? 'udp' : p.toLowerCase() === 'tcp_udp' ? 'tcp_udp' : 'tcp')

export const fwdTargetLabel = (f: Forward, targets: ForwardTarget[]) => targets.find(t => t.ip === f.forwardIP)?.label ?? 'outside the cluster'
