import type { NodeVPN } from './api'

/** up: the tunnel is in place (or nothing says otherwise) and the node is
 *  ready; pending: being set up; down: setting it up failed, or the node
 *  isn't answering through it. */
export type TunnelState = 'up' | 'pending' | 'down'

export function tunnelState(v: NodeVPN, ready: boolean): TunnelState {
  if (v.phase === 'Pending') return 'pending'
  if (v.phase && v.phase !== 'Applied') return 'down'
  return ready ? 'up' : 'down'
}

export const tunnelHue = (s: TunnelState) => (s === 'up' ? 250 : s === 'pending' ? 40 : 352)

/** "WireGuard", "Tailscale": the kind, as people write it. */
export function vpnKind(v: NodeVPN): string {
  const k = v.kind.toLowerCase()
  if (k === 'wireguard') return 'WireGuard'
  if (k === 'tailscale') return 'Tailscale'
  if (k === 'zerotier') return 'ZeroTier'
  return v.kind
}

/** "WireGuard home": the kind and the tunnel's name. */
export const vpnTitle = (v: NodeVPN) => [vpnKind(v), v.name].filter(Boolean).join(' ')
