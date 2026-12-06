import type { Datastore } from '../lib/api'
import { isPrimary, lagWord, memberLine, memberOK, roleWord, storeHue, storeState } from '../lib/datastore'
import { useState } from 'react'
import { arcPath, faceMatrix, IsoCylinder, IsoLabel, IsoSlab, LabelStack, Motion, P, pts, trafficStyle } from './iso'
import { Server, SLAB_H } from './Server'

export interface DatastorePlace {
  d: Datastore; x: number; y: number; w: number; top: [number, number, number]
  inside?: boolean // on the nodes' network: on the plate, a server per host
  depth?: number // along y; 2.4 unless given
  hosts?: { x: number; y: number; w: number }[] // on the plate: each host's cell
}

// On the plate, the database on top of each host's server.
const CYL_H = 1.1

// Every host the same height (height is memory elsewhere in the grid); the
// primary stands on a lit square.
const HOST_H = 1.2

/** The database k3s keeps the cluster in (kine on Patroni): a pad with a
 *  cylinder per host, on the plate when its hosts are on the nodes' network,
 *  else outside it. The primary stands on a lit square; a host that's
 *  down or behind is drawn hollow. */
export function DatastoreStation({ st, lit, onHover, onLeave }: {
  st: DatastorePlace; lit?: boolean; onHover: (e: React.PointerEvent) => void; onLeave: () => void
}) {
  const state = storeState(st.d)
  const hue = storeHue(state)
  if (st.hosts) return <DatastoreHosts st={st} hosts={st.hosts} lit={lit} onHover={onHover} onLeave={onLeave} />
  const n = st.d.members.length
  const gap = st.w / n
  return (
    <g className={`datastore-station ds-${state}`}>
      <g className="datastore-box" onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave}>
        <IsoSlab x={st.x - 0.3} y={st.y - 0.3} z={0} w={st.w + 0.6} d={(st.depth ?? 2.4) + 0.6} h={0.5} hue={hue} active={lit} />
        {st.d.members.map((m, i) => {
          const ok = memberOK(m) && !st.d.error
          const primary = isPrimary(m)
          return (
            <g key={m.name} className={`ds-member ${primary ? 'primary' : ''} ${ok ? '' : 'bad'}`} data-member={m.name}>
              {primary && (() => {
                const cx = st.x + gap * (i + 0.5), cy = st.y + (st.depth ?? 2.4) / 2, h = Math.min(0.48, gap * 0.48)
                return <polygon className="ds-mark" points={pts([P(cx - h, cy - h, 0.5), P(cx + h, cy - h, 0.5), P(cx + h, cy + h, 0.5), P(cx - h, cy + h, 0.5)])}
                  fill={`hsl(${hue} 90% 60% / .22)`} stroke={`hsl(${hue} 90% 72%)`} strokeWidth={1.2} />
              })()}
              <IsoCylinder x={st.x + gap * (i + 0.5)} y={st.y + (st.depth ?? 2.4) / 2} z={0.5} r={Math.min(0.34, gap * 0.36)} h={HOST_H}
                hue={ok ? hue : 352} variant={ok ? 'solid' : 'wire'} />
            </g>
          )
        })}
        <Replication st={st} lift={0.5} />
      </g>
      <LabelStack x={st.x} y={st.y + 2.4} lines={[
        { text: 'K3S DATASTORE', className: 'zone-label' },
        { text: `${st.d.name ? st.d.name + ' · ' : ''}Patroni`, className: 'fwd-label' },
        ...(st.d.error
          ? [{ text: 'no member answered', className: 'fwd-label warn' }]
          : st.d.members.map(m => ({ key: m.name, text: memberLine(m), className: `fwd-label ${memberOK(m) ? '' : 'warn'}` }))),
      ]} />
    </g>
  )
}

/** On the plate: each host a server of its own, like a node, with the
 *  database on top. The primary is signed and stands its database on a lit
 *  square; WAL streams from it to each replica, dots along the line. */
function DatastoreHosts({ st, hosts, lit, onHover, onLeave }: {
  st: DatastorePlace; hosts: NonNullable<DatastorePlace['hosts']>; lit?: boolean; onHover: (e: React.PointerEvent) => void; onLeave: () => void
}) {
  const state = storeState(st.d)
  const hue = storeHue(state)
  const first = hosts[0]
  return (
    <g className={`datastore-station inside ds-${state}`}>
      <g className="datastore-box" onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave}>
        {st.d.members.map((m, i) => {
          const h = hosts[i]
          if (!h) return null
          const ok = memberOK(m) && !st.d.error
          const primary = isPrimary(m)
          const cx = h.x + h.w / 2, cy = h.y + h.w / 2
          const r = Math.min(0.85, h.w * 0.17)
          const lag = !primary && m.lag !== undefined && m.lag > 0 ? lagWord(m.lag) : ''
          return (
            <g key={m.name} className={`ds-member ${primary ? 'primary' : ''} ${ok ? '' : 'bad'}`} data-member={m.name}>
              <Server x={h.x} y={h.y} w={h.w} hue={ok ? hue : 352} active={lit} dashed={!ok}
                name={m.name.toUpperCase()} title={`${m.name} · ${m.address}`} spec={m.address}
                power={ok ? 'on' : 'down'}
                side={() => <>
                  <text x={8} y={14} className={`node-name ds-role${primary ? ' primary' : ''}`} style={{ fontSize: 11 }}>{roleWord(m).toUpperCase()}</text>
                  <text x={8} y={26} className={`node-meta ${ok ? '' : 'warn'}`}>{st.d.error ? 'no answer' : m.state ?? 'no answer'}</text>
                  {lag && !st.d.error && <text x={8} y={36} className="node-meta warn">{lag}</text>}
                  {!lag && !primary && ok && <text x={8} y={36} className="node-meta">in sync</text>}
                </>} />
              {primary && (() => {
                const k = r + 0.35
                return <polygon className="ds-mark" points={pts([P(cx - k, cy - k, SLAB_H), P(cx + k, cy - k, SLAB_H), P(cx + k, cy + k, SLAB_H), P(cx - k, cy + k, SLAB_H)])}
                  fill={`hsl(${hue} 90% 60% / .22)`} stroke={`hsl(${hue} 90% 72%)`} strokeWidth={1.2} />
              })()}
              <IsoCylinder x={cx} y={cy} z={SLAB_H} r={r} h={CYL_H} hue={ok ? hue : 352} variant={ok ? 'solid' : 'wire'} />
              {primary && (
                <g className="ds-sign">
                  <IsoLabel x={cx} y={cy} z={SLAB_H + CYL_H + 1.3} className="ds-sign-title">PRIMARY</IsoLabel>
                  <IsoLabel x={cx} y={cy} z={SLAB_H + CYL_H + 1.3} dy={14} className="ds-sign-sub">k3s writes here</IsoLabel>
                </g>
              )}
            </g>
          )
        })}
        <Replication st={st} lift={1.4} />
      </g>
      {/* What it is, on the floor in front of its first host. */}
      <g className="label-stack" transform={faceMatrix('top', first.x + 0.1, first.y + first.w + 0.75, 0)}>
        <text className="node-name">DATASTORE</text>
        <text className={`node-meta ${state === 'ok' ? '' : 'warn'}`} y={12}>
          {st.d.error ? 'no member answered' : `Patroni · ${st.d.members.length} host${st.d.members.length === 1 ? '' : 's'}`}
        </text>
      </g>
    </g>
  )
}

/** WAL streaming from the primary to each replica: dots along the line,
 *  steady when it's in sync, slower and amber when it's behind; a dashed red
 *  line and no dots when the replica isn't streaming. */
function Replication({ st, lift }: { st: DatastorePlace; lift: number }) {
  const pi = st.d.members.findIndex(isPrimary)
  if (pi < 0) return null
  const from = memberTop(st, pi)
  return (
    <g className="ds-repl-links">
      {st.d.members.map((m, i) => i === pi ? null : (
        <ReplLink key={m.name} name={m.name} from={from} to={memberTop(st, i)} lift={lift}
          tone={st.d.error || !memberOK(m) ? 'down' : m.lag ? 'behind' : 'ok'} />
      ))}
    </g>
  )
}

function ReplLink({ name, from, to, lift, tone }: { name: string; from: [number, number, number]; to: [number, number, number]; lift: number; tone: 'ok' | 'behind' | 'down' }) {
  const [seed] = useState(Math.random)
  const d = arcPath(from, to, lift)
  const hue = tone === 'ok' ? 170 : tone === 'behind' ? 40 : 352
  const t = tone === 'down' ? null : trafficStyle(tone === 'ok' ? 6 : 1.5, seed)
  return (
    <g className={`ds-repl repl-${tone}`} data-member={name}>
      <path d={d} fill="none" stroke={`hsl(${hue} 90% 70%)`} strokeWidth={1.2} strokeDasharray={tone === 'down' ? '4 4' : undefined} opacity={0.7} />
      {t && <Motion layer="over"><path data-member={name} d={d} pathLength={100} stroke={`hsl(${hue} 100% 80%)`} {...t} className={`${t.className} ds-repl-dots`} /></Motion>}
    </g>
  )
}

export function DatastoreTip({ d, servers }: { d: Datastore; servers: number }) {
  return (
    <>
      <div className="tt-title">K3S DATASTORE{d.name ? ` · ${d.name}` : ''}</div>
      <div className="tt-pod">PostgreSQL on Patroni, through kine</div>
      {d.members.map(m => (
        <div key={m.name} className="tt-row">
          <span>{m.name} · {m.address}</span>
          <b className={!m.state ? 'st-starting' : memberOK(m) ? '' : 'st-crash'}>
            {roleWord(m)}{m.state ? ` · ${m.state}` : ''}{!isPrimary(m) && m.lag !== undefined ? ` · ${lagWord(m.lag)}` : ''}
          </b>
        </div>
      ))}
      {d.error && <div className="tt-row"><span>error</span><b className="st-crash">{d.error}</b></div>}
      <div className="tt-hint">not in the cluster · {servers ? `the ${servers} k3s server${servers === 1 ? '' : 's'} keep the cluster here` : 'the k3s servers keep the cluster here'}</div>
    </>
  )
}

/** Where a host's cylinder tops out, for a link to it. */
export function memberTop(st: DatastorePlace, i: number): [number, number, number] {
  const h = st.hosts?.[i]
  if (h) return [h.x + h.w / 2, h.y + h.w / 2, SLAB_H + CYL_H]
  const gap = st.w / st.d.members.length
  return [st.x + gap * (i + 0.5), st.y + (st.depth ?? 2.4) / 2, 0.5 + HOST_H]
}

