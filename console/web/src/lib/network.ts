// The LAN (switches, access points, the gateway, the internet link), the
// sites' checks, and powering nodes from outside: what the pages show.
import type { NetDevice, NetRequest, Node, SiteCheck, Snapshot } from './api'

export const canPower = (snap: Snapshot) => !!snap.cluster.actions?.includes('power')
export const canNetwork = (snap: Snapshot) => !!snap.cluster.actions?.includes('network')

/** Bits per second, briefly: 38.2 Mb/s. */
export function fmtBps(b: number) {
  if (b >= 1e9) return `${(b / 1e9).toFixed(2)} Gb/s`
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} Mb/s`
  if (b >= 1e3) return `${(b / 1e3).toFixed(0)} kb/s`
  return `${Math.round(b)} b/s`
}

/** The WAN's throughput: UniFi gives bytes per second; people read link
 *  speeds in bits. */
export const fmtRate = (bytesPerSec: number) => fmtBps(bytesPerSec * 8)

/** A link speed in Mb/s: 1G, 2.5G, 100M. */
export function fmtSpeed(mbps?: number) {
  if (!mbps) return ''
  return mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)}G` : `${mbps}M`
}

/** Seconds of uptime, briefly: 41d 4h, 3h 12m, 52s. */
export function fmtUptime(s?: number) {
  if (s === undefined || s <= 0) return '—'
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m`
  return `${Math.floor(s)}s`
}

export type Tone = 'ok' | 'warn' | 'bad' | 'busy' | 'unknown'

/** A device's state as a light: connected green, busy (upgrading,
 *  provisioning, adopting) cyan, gone red, never seen grey. */
export function deviceTone(d: NetDevice): Tone {
  const s = (d.state ?? '').toLowerCase()
  if (!s) return 'unknown'
  if (s === 'connected') return 'ok'
  if (s === 'upgrading' || s === 'provisioning' || s === 'adopting') return 'busy'
  if (s.startsWith('heartbeat')) return 'warn'
  return 'bad'
}

/** What kind of device: from UniFi's type. */
export function deviceKind(d: NetDevice) {
  const t = d.type ?? ''
  if (/^(ugw|udm|uxg)/.test(t)) return 'Gateway'
  if (t.startsWith('usw')) return 'Switch'
  if (t.startsWith('uap')) return 'Access point'
  return 'Device'
}

/** A request's name, for people. */
export function requestLabel(name: string) {
  if (name === 'restart') return 'Restart'
  if (name === 'upgrade') return 'Firmware upgrade'
  if (name === 'firmware') return 'Firmware update (git)'
  const m = name.match(/^power-cycle-port\.(\d+)$/)
  return m ? `Power cycle port ${m[1]}` : name
}

/** A request the operator hasn't done yet. */
export const pending = (r: NetRequest) => !r.result

/** The device's waiting request of this name, if there is one. */
export const waiting = (d: NetDevice, name: string) => d.requests?.find(r => r.name === name && pending(r))

/** The sites' checks, by host. */
export const siteChecks = (snap: Snapshot) => new Map((snap.sites ?? []).map(c => [c.host, c]))

/** A check as a light: up, slow (a second or more), or down. */
export function siteTone(c?: SiteCheck): 'ok' | 'slow' | 'bad' | undefined {
  if (!c) return undefined
  if (!c.up) return 'bad'
  return c.ms >= 1000 ? 'slow' : 'ok'
}

/** A check, said briefly: "200 · 140 ms", "down: Bad Gateway". */
export function siteLine(c: SiteCheck) {
  if (!c.up) return `down: ${c.error || (c.code ? `HTTP ${c.code}` : 'no answer')}`
  return `${c.code ?? ''}${c.code ? ' · ' : ''}${c.ms} ms`
}

/** How the console powers a node from outside, for people. */
export function powerWays(n: Node): [string, string][] {
  const p = n.power
  if (!p) return []
  const out: [string, string][] = []
  if (p.poe) out.push(['PoE', `${p.poe.name} port ${p.poe.port}${p.poe.powerW ? `, ${p.poe.powerW} W` : ''}`])
  if (p.outlet?.length) out.push(['Outlet', p.outlet.join(', ')])
  if (p.mac) out.push(['MAC', p.mac])
  return out
}

/** How power-cycle and power-on would be done, as the server picks them. */
export function powerCycleBy(n: Node) {
  const p = n.power
  switch (p?.cycleBy) {
    case 'poe': return `cycles PoE on ${p.poe?.name} port ${p.poe?.port}`
    case 'outlet': return 'cycles its outlet'
    case 'outlet-off-on': return 'switches its outlet off and on'
  }
  return ''
}
export function powerOnBy(n: Node) {
  const p = n.power
  switch (p?.onBy) {
    case 'outlet': return 'switches its outlet on'
    case 'wol': return `sends Wake-on-LAN to ${p.mac} from another node (it powers on if its firmware listens for it)`
    case 'poe': return `cycles PoE on ${p.poe?.name} port ${p.poe?.port}`
  }
  return ''
}
