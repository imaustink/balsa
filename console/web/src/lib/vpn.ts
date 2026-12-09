import type { Node, NodeVPN, RemoteClient, RemoteServer } from './api'

/** up: the tunnel is in place (or nothing says otherwise) and the node is
 *  ready; pending: being set up; down: setting it up failed, or the node
 *  isn't answering through it. */
export type TunnelState = 'up' | 'pending' | 'down'

export function tunnelState(v: NodeVPN, ready: boolean): TunnelState {
  if (v.phase === 'Pending') return 'pending'
  if (v.phase && v.phase !== 'Applied') return 'down'
  return ready ? 'up' : 'down'
}

/** "WireGuard", "Tailscale": the kind, as people write it. */
export function kindName(kind: string): string {
  const k = kind.toLowerCase()
  return ({ wireguard: 'WireGuard', tailscale: 'Tailscale', zerotier: 'ZeroTier', teleport: 'Teleport', openvpn: 'OpenVPN', l2tp: 'L2TP' } as Record<string, string>)[k] ?? kind
}
export const vpnKind = (v: NodeVPN) => kindName(v.kind)

/** Away: in through a tunnel, and not seen on the network at home. A node
 *  the router sees is at home, tunnel or not. */
export const isAway = (n: Node) => !!n.vpn && !n.lan

/** A node's address on the network at home: where the router sees it, or
 *  else its own (none when it's away). */
export const homeIP = (n: Node): string | undefined => n.lan?.ip || (isAway(n) ? undefined : n.ip || undefined)

/** "Hallway AP, Wi-Fi home", "Rack switch port 4": where the router sees it. */
export function lanPlace(l: NonNullable<Node['lan']>): string {
  if (!l.wired) return [l.device, l.essid && `Wi-Fi ${l.essid}`].filter(Boolean).join(', ')
  return `${l.device}${l.port ? ` port ${l.port}` : ''}${l.portName && l.portName !== `Port ${l.port}` ? ` (${l.portName})` : ''}`
}

/** "WireGuard home": the kind and the tunnel's name. */
export const vpnTitle = (v: NodeVPN) => [vpnKind(v), v.name].filter(Boolean).join(' ')

/** A way in from away and what comes in by it: a server on the router (with
 *  the clients connected now), the nodes whose tunnels end there, or both.
 *  A lane with no server is a node's tunnel the router doesn't report. */
export interface Lane {
  key: string
  type: string // wireguard, teleport, ...
  title: string // "WireGuard", "Teleport", "WireGuard home"
  server?: RemoteServer
  nodes: Node[]
  clients: RemoteClient[] // the server's, less those that are nodes here
}

/** The state of a way in: down or pending when a node's tunnel is; up when
 *  anyone is connected; idle when it's on with no one on it. */
export type LaneState = TunnelState | 'idle'

export function laneState(l: Lane): LaneState {
  const s = l.nodes.map(n => tunnelState(n.vpn!, n.ready))
  if (s.includes('down')) return 'down'
  if (s.includes('pending')) return 'pending'
  return l.nodes.length || l.clients.length ? 'up' : 'idle'
}

/** Each kind its color: WireGuard violet, Teleport blue, the rest
 *  magenta; amber and red for a tunnel being set up or down. */
export function laneHue(type: string, s: LaneState): number {
  if (s === 'pending') return 40
  if (s === 'down') return 352
  const t = type.toLowerCase()
  return t === 'wireguard' ? 250 : t === 'teleport' ? 198 : 290
}

const bare = (a?: string) => a?.split('/')[0] ?? ''

function toInt(ip: string): number | null {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0
}

/** Whether ip is in cidr (IPv4; "192.0.2.1/24" counts as its /24). */
export function inSubnet(ip: string | undefined, cidr: string | undefined): boolean {
  if (!ip || !cidr) return false
  const [net, bits] = cidr.split('/')
  const a = toInt(bare(ip)), b = toInt(net), n = Number(bits ?? 32)
  if (a === null || b === null || !(n >= 0 && n <= 32)) return false
  const mask = n === 0 ? 0 : (~0 << (32 - n)) >>> 0
  return ((a & mask) >>> 0) === ((b & mask) >>> 0)
}

/** The lanes: one per way in the router reports, in its order, then one per
 *  node tunnel it doesn't. A node goes to the server whose subnet holds its
 *  tunnel address (or its address), else to the first of its kind. */
export function remoteLanes(servers: RemoteServer[] | undefined, away: Node[]): Lane[] {
  const lanes: Lane[] = (servers ?? []).map(s => ({
    key: `${s.type}/${s.name}`, type: s.type, title: kindName(s.type) === s.name ? s.name : `${kindName(s.type)} · ${s.name}`,
    server: s, nodes: [], clients: [],
  }))
  for (const n of away) {
    const v = n.vpn!
    const lane = lanes.find(l => l.server && (inSubnet(v.address, l.server.subnet) || inSubnet(n.ip, l.server.subnet)))
      ?? lanes.find(l => l.server && l.type.toLowerCase() === v.kind.toLowerCase())
      ?? lanes.find(l => !l.server && l.title === vpnTitle(v))
    if (lane) lane.nodes.push(n)
    else lanes.push({ key: `node/${vpnTitle(v)}`, type: v.kind, title: vpnTitle(v), nodes: [n], clients: [] })
  }
  for (const l of lanes) {
    const mine = new Set(l.nodes.flatMap(n => [bare(n.vpn?.address), n.ip]).filter(Boolean))
    l.clients = (l.server?.clients ?? []).filter(c => !c.ip || !mine.has(c.ip))
  }
  return lanes
}

/** "9m", "3h", "2d": how long a client has been connected. */
export function connectedFor(s?: number): string {
  if (!s) return ''
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}
