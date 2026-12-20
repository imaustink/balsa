// Nodes as machines to look after: what they run, whether they're up to
// date, and what can be done to them.
import { Document, isMap, parseDocument } from 'yaml'
import type { Node, NodeUpgrade, Proposal, Repo, Snapshot, UpgradePlan } from './api'
import { styleOf } from './yaml'

/** "Ubuntu 24.04.5 LTS" → "Ubuntu 24.04.5"; "Debian GNU/Linux 13 (trixie)" → "Debian 13". */
export function osLabel(os: string): string {
  return os.replace(/ GNU\/Linux/, '').replace(/ \(.*\)$/, '').replace(/ LTS$/, '').trim()
}

/** Compares dotted, dashed versions by their numbers: 6.8.0-1068 > 6.8.0-1031. */
export function versionCmp(a: string, b: string): number {
  const na = a.match(/\d+/g)?.map(Number) ?? [], nb = b.match(/\d+/g)?.map(Number) ?? []
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const d = (na[i] ?? -1) - (nb[i] ?? -1)
    if (d) return Math.sign(d)
  }
  return 0
}

// Taints Kubernetes itself puts on and takes off as a node's state changes
// (not ready, unreachable, cordoned, under pressure, not yet initialised):
// they say nothing about what the node is for.
const transientTaint = /^node\.kubernetes\.io\/|^node\.cloudprovider\.kubernetes\.io\/uninitialized$/

/** A taint that keeps ordinary pods off the node for good, so it's there for
 *  something else (a bastion, a Mac, a tainted control plane), or null. */
export function dedicatedBy(n: Node): string | null {
  const t = (n.taints ?? []).find(t => (t.effect === 'NoSchedule' || t.effect === 'NoExecute') && !transientTaint.test(t.key))
  return t ? t.key + (t.value ? '=' + t.value : '') + ':' + t.effect : null
}

/** The nodes whose CPU and memory count toward the cluster's totals: the
 *  ones ordinary pods can go to. A node tainted to keep them off adds
 *  capacity nothing can use, so it's left out, unless every node is. */
export function workloadNodes(nodes: Node[]): { counted: Node[]; left: Node[] } {
  const left = nodes.filter(n => dedicatedBy(n))
  if (left.length === nodes.length) return { counted: nodes, left: [] }
  return { counted: nodes.filter(n => !dedicatedBy(n)), left }
}

export type UpdateTone = 'current' | 'pending' | 'applying' | 'reboot' | 'behind' | 'unknown'

/** A node's update state in one word, worst first, and what's behind it. */
export interface NodeUpdate {
  tone: UpdateTone
  label: string // a word or two, for the grid
  detail: string[] // a line per reason, for the tooltip and panel
  os: string // its OS, short
  behind?: string // a newer kernel other nodes of its kind run
}

/** The newest kernel among the nodes that run the same OS on the same
 *  architecture: a node behind it hasn't had an update the others have. */
export function newestKernels(nodes: Node[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const n of nodes) {
    const k = osLabel(n.os).split('.')[0] + '/' + n.arch
    const cur = out.get(k)
    if (!cur || versionCmp(n.kernel, cur) > 0) out.set(k, n.kernel)
  }
  return out
}

export function nodeUpdate(n: Node, newest?: Map<string, string>): NodeUpdate {
  const ups = n.upgrades ?? []
  const os = osLabel(n.os)
  const newer = newest?.get(os.split('.')[0] + '/' + n.arch)
  const behind = newer && versionCmp(n.kernel, newer) < 0 ? newer : undefined
  const detail: string[] = []
  const what = (u: NodeUpgrade) => `${u.kind === 'os' ? 'OS packages' : 'k3s'}${u.version ? ` (${u.version})` : ''}`
  for (const u of ups) {
    if (u.state === 'applying') detail.push(`${what(u)}: upgrading now (${u.plan})`)
    else if (u.state === 'pending') detail.push(`${what(u)}: waiting its turn (${u.plan})`)
    else detail.push(`${what(u)}: latest run done (${u.plan})`)
  }
  if (n.rebootRequired) detail.push('waits for a reboot to finish an update (kured reboots it in its window)')
  if (behind) detail.push(`kernel ${n.kernel}, others run ${behind}`)
  let tone: UpdateTone = ups.length || n.rebootRequired !== undefined ? 'current' : 'unknown'
  let label = tone === 'current' ? 'up to date' : 'no updates known'
  if (behind) { tone = 'behind'; label = 'kernel behind' }
  if (ups.some(u => u.state === 'pending')) { tone = 'pending'; label = 'update queued' }
  if (n.rebootRequired) { tone = 'reboot'; label = 'reboot pending' }
  if (ups.some(u => u.state === 'applying')) { tone = 'applying'; label = 'updating' }
  return { tone, label, detail, os, behind }
}

/** The cluster's nodes, in one line: how many are up to date, and the
 *  ones that aren't, worst first. known: nodes the console can tell about. */
export function summarizeUpdates(nodes: Node[]) {
  const newest = newestKernels(nodes)
  const ups = nodes.map(n => ({ n, u: nodeUpdate(n, newest) })).filter(x => x.u.tone !== 'unknown')
  const order: UpdateTone[] = ['applying', 'reboot', 'pending', 'behind']
  const lines: string[] = []
  let first: string | undefined
  let tone: UpdateTone = ups.length ? 'current' : 'unknown'
  for (const t of order) {
    const these = ups.filter(x => x.u.tone === t)
    if (!these.length) continue
    if (!first) { first = these[0].n.name; tone = t }
    const word = { applying: 'updating', reboot: 'reboot pending', pending: 'update queued', behind: 'kernel behind' }[t as 'applying']
    lines.push(`${word}: ${these.map(x => x.n.name).join(', ')}`)
  }
  return { known: ups.length, current: ups.filter(x => x.u.tone === 'current').length, lines, first, tone }
}

export const toneHue: Record<UpdateTone, number> = {
  current: 150, pending: 40, applying: 190, reboot: 300, behind: 40, unknown: 210,
}

/** The OS Plan a rolling upgrade restarts, when the console can: it's
 *  balsa's, and k3s-config's values file is in the repo it opens PRs on. */
export function rollablePlan(snap: Snapshot): UpgradePlan | undefined {
  if (!snap.cluster.repo.upgradesFile) return undefined
  return snap.upgrades?.plans.find(p => p.rollable)
}

/** A new nodesOs.run: today's date, numbered after any run already today. */
export function nextRun(current: string | undefined, now = new Date()): string {
  const day = now.toISOString().slice(0, 10)
  const m = current?.match(/^(\d{4}-\d{2}-\d{2})\.(\d+)$/)
  return `${day}.${m && m[1] === day ? Number(m[2]) + 1 : 1}`
}

export function readRun(content: string | undefined): string | undefined {
  if (!content?.trim()) return undefined
  const v = parseDocument(content).getIn(['nodesOs', 'run'])
  return v == null ? undefined : String(v)
}

/** k3s-config's values with nodesOs.run set, keeping the rest as it was. */
export function setRun(content: string | undefined, run: string): string {
  // The usual case, nodesOs.run already set: change that one line, so the
  // pull request's diff is just it.
  if (content && readRun(content) !== undefined) {
    const lines = content.split('\n')
    const start = lines.findIndex(l => /^nodesOs:\s*(#.*)?$/.test(l))
    for (let i = start + 1; start >= 0 && i < lines.length && (/^\s/.test(lines[i]) || !lines[i].trim()); i++) {
      const m = lines[i].match(/^(\s+run:\s*)("[^"]*"|'[^']*'|[^\s#]+)(.*)$/)
      if (m) {
        // Quoted if it was (the check below catches a plain value YAML
        // would read as something else).
        const q = m[2][0] === '"' || m[2][0] === "'" ? m[2][0] : ''
        lines[i] = m[1] + q + run + q + m[3]
        const out = lines.join('\n')
        if (readRun(out) === run) return out
        break
      }
    }
  }
  const parsed = content?.trim() ? parseDocument(content) : null
  let doc: Document
  if (parsed && isMap(parsed.contents)) {
    doc = parsed as unknown as Document
  } else {
    doc = new Document({})
    doc.commentBefore = " This cluster's overrides for balsa's k3s-config chart\n (components/system-upgrade-controller/plans in balsa)."
  }
  doc.setIn(['nodesOs', 'run'], run)
  return doc.toString(parsed && isMap(parsed.contents) ? styleOf(content!) : { lineWidth: 0 })
}

/** Rolling upgrades waiting in open pull requests. */
export function stagedRolls(proposals: Proposal[], repo: Repo) {
  if (!repo.upgradesFile) return []
  return proposals.filter(p => p.changes.some(c => c.path === repo.upgradesFile))
}

export const canAct = (snap: Snapshot) => !!snap.cluster.actions?.includes('nodes')
