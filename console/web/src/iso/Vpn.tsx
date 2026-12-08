import { useState } from 'react'
import type { Node, RemoteClient } from '../lib/api'
import { fmtBytes } from '../lib/model'
import { connectedFor, kindName, laneHue, laneState, tunnelState, vpnKind, type Lane } from '../lib/vpn'
import { boxFaces, faceMatrix, Motion, P, T, trafficStyle, wirePath } from './iso'
import { FitText } from './Server'

type W3 = [number, number, number]
export interface AwayPlate { x0: number; y0: number; x1: number; y1: number }
/** Where a client stands: a small box at x, y, s across. */
export interface ClientPlace { c: RemoteClient; x: number; y: number; s: number; cx: number; cy: number }
/** A lane on the away plate: its header at y0, its tunnel coming in at tx
 *  and running down to endY, its nodes and clients in a column at x. */
export interface LanePlace {
  lane: Lane; x: number; w: number; y0: number; y1: number; k: number; tx: number; endY: number
  nodes: { node: Node; x: number; cx: number; cy: number }[]
  clients: ClientPlace[]
}

const CLIENT_H = 0.32
const COS = Math.cos(Math.PI / 6), SIN = 0.5
/** On the floor, reading along -y (toward the back), from x, y. */
const alongY = (x: number, y: number) => { const [tx, ty] = P(x, y, 0); return `matrix(${COS},${-SIN},${COS},${SIN},${tx},${ty})` }

/** The plate the ways in from away come to, off the network's: a lane for
 *  each, headed by what it is and who's on it. */
export function RemotePlate({ p, lanes }: { p: AwayPlate; lanes: LanePlace[] }) {
  const H = 0.2
  const f = boxFaces(p.x0, p.y0, -H, p.x1 - p.x0, p.y1 - p.y0, H)
  const on = lanes.reduce((n, l) => n + l.lane.nodes.length + l.lane.clients.length, 0)
  return (
    <g className="vpn-plate">
      <polygon points={f.left} className="plate-side" />
      <polygon points={f.right} className="plate-side dark" />
      <polygon points={f.top} className="vpn-plate-top" />
      {lanes.map(l => {
        const n = l.lane.nodes.length + l.lane.clients.length
        const s = l.lane.server
        // Right of the column, along it: nothing in the lane stands in
        // front of it there.
        const len = (l.y1 - l.y0) * T - 6
        return (
          <g key={l.lane.key} className="vpn-lane-head" data-lane={l.lane.key} transform={alongY(l.x + l.w + 0.5, l.y1 - 0.1)}>
            <FitText text={`${l.lane.title.toUpperCase()}${s?.port ? ` · :${s.port}` : ''}`} width={len} className="plate-name" />
            <g transform="translate(0,12)">
              <FitText text={n ? `${n} connected` : 'no one connected'} width={len} className="plate-sub" />
            </g>
          </g>
        )
      })}
      <g transform={faceMatrix('top', p.x0 + 0.6, p.y1 + 0.7, 0)}>
        <text x={0} y={0} className="plate-name">FROM AWAY</text>
        <text x={0} y={13} className="plate-sub">{lanes.length} way{lanes.length === 1 ? '' : 's'} in · {on} connected</text>
      </g>
    </g>
  )
}

/** A way in: a tunnel from the router, along the outside of the network's
 *  right wall, to its lane, with a padlock where it turns, and a branch to
 *  each node and client in the lane. Dots along it while anyone is on it;
 *  faint and dashed while no one is; amber while a node's tunnel is being
 *  set up, dashed red when one is down. */
export function LaneTunnel({ lp, from, lit, onHover, onLeave }: {
  lp: LanePlace; from: W3; lit?: boolean; onHover: (e: React.PointerEvent) => void; onLeave: () => void
}) {
  const [seed] = useState(Math.random)
  const state = laneState(lp.lane)
  const hue = laneHue(lp.lane.type, state)
  const d = wirePath(from, [lp.tx, lp.endY, 0], 'x')
  const [lx, ly] = P(lp.tx, lp.y0, 0) // on its way down, where its lane begins
  const t = state === 'up' ? trafficStyle(2, seed) : null
  const branch = (x: number, y: number) => {
    const [a, b] = [P(lp.tx, y, 0), P(x, y, 0)]
    return `M${a[0].toFixed(1)},${a[1].toFixed(1)} L${b[0].toFixed(1)},${b[1].toFixed(1)}`
  }
  const branches = [...lp.nodes.map(n => branch(n.x, n.cy)), ...lp.clients.map(c => branch(c.x, c.cy))].join(' ')
  return (
    <g className={`vpn-tunnel t-${state}${lit ? ' lit' : ''}`} data-lane={lp.lane.key} onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave}>
      <path d={d} className="vpn-sheath" stroke={`hsl(${hue} 80% 60%)`} />
      <path d={d} className="vpn-core" stroke={`hsl(${hue} 90% 74%)`} strokeDasharray={state === 'up' ? undefined : '5 4'} />
      {branches && <path d={branches} className="vpn-branch" stroke={`hsl(${hue} 90% 74%)`} />}
      {t && <Motion><path d={d} pathLength={100} stroke={`hsl(${hue} 100% 84%)`} {...t} className={`${t.className} vpn-dots`} data-lane={lp.lane.key} /></Motion>}
      {/* a padlock: the traffic in it is encrypted */}
      <g className="vpn-lock" transform={`translate(${lx.toFixed(1)},${(ly - 14).toFixed(1)}) scale(1.5)`} style={{ color: `hsl(${hue} 90% 74%)` }}>
        <rect x={-6} y={-6} width={12} height={10} rx={2} className="vpn-lock-body" />
        <path d="M-3.4,-6 v-2.6 a3.4,3.4 0 0 1 6.8,0 v2.6" fill="none" stroke="currentColor" strokeWidth={1.4} />
        <circle cx={0} cy={-1.4} r={1.3} fill="currentColor" />
      </g>
    </g>
  )
}

/** A client connected from away: a small device, its name and how long
 *  it's been on beside it. */
export function RemoteClientView({ cp, type, lit, onHover, onLeave }: {
  cp: ClientPlace; type: string; lit?: boolean; onHover: (e: React.PointerEvent) => void; onLeave: () => void
}) {
  const hue = laneHue(type, 'up')
  const f = boxFaces(cp.x, cp.y, 0, cp.s, cp.s, CLIENT_H)
  const [lx, ly] = P(cp.x + cp.s * 0.5, cp.y + cp.s * 0.5, CLIENT_H)
  return (
    <g className={`remote-client${lit ? ' lit' : ''}`} data-ip={cp.c.ip} onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave}>
      <polygon points={f.left} fill={`hsl(${hue} 30% 22%)`} className="rc-side" />
      <polygon points={f.right} fill={`hsl(${hue} 30% 15%)`} className="rc-side" />
      <polygon points={f.top} fill={`hsl(${hue} 45% 32%)`} stroke={`hsl(${hue} 80% 66%)`} className="rc-top" />
      <circle cx={lx} cy={ly} r={1.8} fill={`hsl(${hue} 100% 78%)`} className="rc-led" />
      <g transform={faceMatrix('top', cp.x + cp.s + 0.3, cp.y + cp.s * 0.45, 0)}>
        <text x={0} y={0} className="rc-name">{cp.c.name || cp.c.ip}</text>
        <text x={0} y={10} className="rc-sub">{[cp.c.ip, connectedFor(cp.c.uptime)].filter(Boolean).join(' · ')}</text>
      </g>
    </g>
  )
}

function tunnelLine(n: Node) {
  const v = n.vpn!
  const s = tunnelState(v, n.ready)
  return s === 'up' ? 'up' : s === 'pending' ? 'being set up' : v.phase && v.phase !== 'Applied' ? v.phase.toLowerCase() : 'node not ready'
}

/** A way in: what it is, where it gives addresses, and who's on it. */
export function LaneTip({ lane }: { lane: Lane }) {
  const s = lane.server
  const state = laneState(lane)
  return (
    <>
      <div className="tt-title">{kindName(lane.type).toUpperCase()}{s && s.name !== kindName(lane.type) ? ` · ${s.name}` : ''}</div>
      <div className="tt-pod">{s ? 'a way into the lab from away, on the router' : 'a node\'s tunnel the router doesn\'t report'}</div>
      {s?.subnet && <div className="tt-row"><span>gives addresses in</span><b>{s.subnet}</b></div>}
      {!!s?.port && <div className="tt-row"><span>listens on</span><b>{s.port}</b></div>}
      {lane.nodes.map(n => {
        const v = n.vpn!
        const st = tunnelState(v, n.ready)
        return (
          <div key={n.name} className="tt-row"><span>{n.name} (node)</span>
            <b className={st === 'up' ? '' : st === 'pending' ? 'st-starting' : 'st-crash'}>
              {[v.address, tunnelLine(n), st !== 'up' && v.message].filter(Boolean).join(' · ')}
            </b>
          </div>
        )
      })}
      {lane.clients.map((c, i) => (
        <div key={c.ip ?? i} className="tt-row"><span>{c.name || c.ip}</span><b>{[c.ip, connectedFor(c.uptime)].filter(Boolean).join(' · ')}</b></div>
      ))}
      {state === 'idle' && <div className="tt-row"><span>connected</span><b>no one</b></div>}
      {lane.nodes.map(n => <div key={n.name} className="tt-hint">{n.name}: {vpnKind(n.vpn!)}{n.vpn!.endpoint ? `, dials ${n.vpn!.endpoint}` : ''}, from {n.vpn!.from}</div>)}
    </>
  )
}

export function ClientTip({ lane, c }: { lane: Lane; c: RemoteClient }) {
  return (
    <>
      <div className="tt-title">{c.name || c.ip}</div>
      <div className="tt-pod">connected from away through {lane.title}</div>
      {c.ip && <div className="tt-row"><span>its address</span><b>{c.ip}</b></div>}
      {!!c.uptime && <div className="tt-row"><span>connected for</span><b>{connectedFor(c.uptime)}</b></div>}
      {c.rxBytes !== undefined && <div className="tt-row"><span>to it</span><b>{fmtBytes(c.txBytes ?? 0)}</b></div>}
      {c.rxBytes !== undefined && <div className="tt-row"><span>from it</span><b>{fmtBytes(c.rxBytes)}</b></div>}
    </>
  )
}
