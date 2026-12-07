import { useState } from 'react'
import type { Node } from '../lib/api'
import { tunnelHue, tunnelState, vpnKind, vpnTitle } from '../lib/vpn'
import { boxFaces, faceMatrix, Motion, P, trafficStyle, wirePath } from './iso'

type W3 = [number, number, number]
export interface AwayPlate { x0: number; y0: number; x1: number; y1: number }

/** Where the nodes away from home stand: a plate of their own, off the
 *  network's, named for the tunnel they come in by. */
export function VpnPlate({ p, nodes }: { p: AwayPlate; nodes: Node[] }) {
  const H = 0.2
  const f = boxFaces(p.x0, p.y0, -H, p.x1 - p.x0, p.y1 - p.y0, H)
  const tunnels = [...new Set(nodes.map(n => n.vpn && vpnTitle(n.vpn)).filter(Boolean))]
  const v = nodes[0]?.vpn
  return (
    <g className="vpn-plate">
      <polygon points={f.left} className="plate-side" />
      <polygon points={f.right} className="plate-side dark" />
      <polygon points={f.top} className="vpn-plate-top" />
      <g transform={faceMatrix('top', p.x0 + 0.6, p.y1 + 0.7, 0)}>
        <text x={0} y={0} className="plate-name">AWAY · {tunnels.join(', ').toUpperCase() || 'VPN'}</text>
        <text x={0} y={13} className="plate-sub">
          {nodes.length === 1 && v ? [v.address, v.endpoint && `dials ${v.endpoint}`].filter(Boolean).join(' · ') : `${nodes.length} nodes in through a VPN`}
        </text>
      </g>
    </g>
  )
}

/** The tunnel a node comes in by: from the router, along the outside of the
 *  network's wall, to the node. A sheath with a lock where it turns; dots
 *  along it while it's up; amber while it's being set up; dashed red, and
 *  no dots, when it's down. */
export function Tunnel({ n, from, to, lit, onHover, onLeave }: {
  n: Node; from: W3; to: W3; lit?: boolean; onHover: (e: React.PointerEvent) => void; onLeave: () => void
}) {
  const [seed] = useState(Math.random)
  const v = n.vpn!
  const state = tunnelState(v, n.ready)
  const hue = tunnelHue(state)
  const d = wirePath(from, to, 'x')
  const [lx, ly] = P(to[0], from[1], 0) // where it turns toward the node
  const t = state === 'up' ? trafficStyle(2, seed) : null
  return (
    <g className={`vpn-tunnel t-${state}${lit ? ' lit' : ''}`} data-node={n.name} onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave}>
      <path d={d} className="vpn-sheath" stroke={`hsl(${hue} 80% 60%)`} />
      <path d={d} className="vpn-core" stroke={`hsl(${hue} 90% 74%)`} strokeDasharray={state === 'up' ? undefined : '5 4'} />
      {t && <Motion><path d={d} pathLength={100} stroke={`hsl(${hue} 100% 84%)`} {...t} className={`${t.className} vpn-dots`} data-node={n.name} /></Motion>}
      {/* a padlock: the traffic in it is encrypted */}
      <g className="vpn-lock" transform={`translate(${lx.toFixed(1)},${(ly - 14).toFixed(1)}) scale(1.5)`} style={{ color: `hsl(${hue} 90% 74%)` }}>
        <rect x={-6} y={-6} width={12} height={10} rx={2} className="vpn-lock-body" />
        <path d="M-3.4,-6 v-2.6 a3.4,3.4 0 0 1 6.8,0 v2.6" fill="none" stroke="currentColor" strokeWidth={1.4} />
        <circle cx={0} cy={-1.4} r={1.3} fill="currentColor" />
      </g>
    </g>
  )
}

export function VpnTip({ n }: { n: Node }) {
  const v = n.vpn!
  const state = tunnelState(v, n.ready)
  return (
    <>
      <div className="tt-title">{vpnKind(v).toUpperCase()}{v.name ? ` · ${v.name}` : ''}</div>
      <div className="tt-pod">{n.name} comes in through it, from away</div>
      {v.address && <div className="tt-row"><span>its address</span><b>{v.address}</b></div>}
      {v.endpoint && <div className="tt-row"><span>dials</span><b>{v.endpoint}</b></div>}
      {!!v.networks?.length && <div className="tt-row"><span>through it</span><b>{v.networks.join(', ')}</b></div>}
      <div className="tt-row"><span>state</span>
        <b className={state === 'up' ? '' : state === 'pending' ? 'st-starting' : 'st-crash'}>
          {state === 'up' ? 'up' : state === 'pending' ? 'being set up' : v.phase && v.phase !== 'Applied' ? v.phase.toLowerCase() : 'node not ready'}
          {state !== 'up' && v.message ? ` · ${v.message}` : ''}
        </b>
      </div>
      <div className="tt-hint">from {v.from}</div>
    </>
  )
}
