import type { Datastore, DatastoreMember, Node } from './api'

/** ok: a primary, and every replica streaming. degraded: a primary, but a
 *  member is down or behind. down: no primary, or no member answered. */
export type StoreState = 'ok' | 'degraded' | 'down'

export const isPrimary = (m: DatastoreMember) => m.role === 'leader' || m.role === 'standby_leader'

/** Patroni's role, in the console's words. */
export function roleWord(m: DatastoreMember): string {
  switch (m.role) {
    case 'leader': return 'primary'
    case 'standby_leader': return 'standby primary'
    case 'sync_standby': return 'sync replica'
    case 'quorum_standby': return 'quorum replica'
    case 'replica': return 'replica'
    case undefined: case '': return 'unknown'
    default: return m.role
  }
}

/** A member doing its job: the primary running, a replica streaming. */
export function memberOK(m: DatastoreMember): boolean {
  if (isPrimary(m)) return m.state === 'running'
  return m.state === 'streaming' || m.state === 'running'
}

export function storeState(d: Datastore): StoreState {
  if (d.error || !d.members.some(m => isPrimary(m) && memberOK(m))) return 'down'
  return d.members.every(memberOK) ? 'ok' : 'degraded'
}

export const storeHue = (s: StoreState) => (s === 'ok' ? 205 : s === 'degraded' ? 40 : 352)

/** WAL bytes behind the primary, short. */
export function lagWord(bytes: number): string {
  if (bytes <= 0) return 'in sync'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let v = bytes, i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]} behind`
}

/** One line on a member: its role, and how it's doing when that's news. */
export function memberLine(m: DatastoreMember): string {
  const parts = [m.name, roleWord(m)]
  if (!m.state) parts.push('no answer')
  else if (!memberOK(m)) parts.push(m.state)
  else if (!isPrimary(m) && m.lag !== undefined && m.lag > 0) parts.push(lagWord(m.lag))
  return parts.join(' · ')
}

/** The nodes that talk to the datastore: k3s servers (kine runs in them). */
export function serverNodes(nodes: Node[]): Node[] {
  return nodes.filter(n => (n.roles ?? []).some(r => r === 'control-plane' || r === 'master'))
}
