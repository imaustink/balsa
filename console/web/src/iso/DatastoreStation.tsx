import type { Datastore } from '../lib/api'
import { isPrimary, lagWord, memberLine, memberOK, roleWord, storeHue, storeState } from '../lib/datastore'
import { faceMatrix, IsoCylinder, IsoSlab, LabelStack, P, pts } from './iso'

export interface DatastorePlace {
  d: Datastore; x: number; y: number; w: number; top: [number, number, number]
  inside?: boolean // on the nodes' network: on the plate, labelled over it
  depth?: number // along y; 2.4 unless given
}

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
      </g>
      {st.inside ? (
        // On the plate, among the nodes: named on its slab's front face, as a
        // node is; the rest in its tooltip.
        <g className="label-stack">
          <g transform={faceMatrix('left', st.x - 0.05, st.y + (st.depth ?? 2.4) + 0.3, 0.5 * 0.42)}>
            <text className="node-name">DATASTORE</text>
          </g>
          <g transform={faceMatrix('left', st.x - 0.05, st.y + (st.depth ?? 2.4) + 0.3, 0.5 * 0.08)}>
            <text className={`node-meta ${state === 'ok' ? '' : 'warn'}`}>
              {st.d.error ? 'no member answered' : `Patroni · ${st.d.members.length} host${st.d.members.length === 1 ? '' : 's'}`}
            </text>
          </g>
        </g>
      ) : <LabelStack x={st.x} y={st.y + 2.4} lines={[
        { text: 'K3S DATASTORE', className: 'zone-label' },
        { text: `${st.d.name ? st.d.name + ' · ' : ''}Patroni`, className: 'fwd-label' },
        ...(st.d.error
          ? [{ text: 'no member answered', className: 'fwd-label warn' }]
          : st.d.members.map(m => ({ key: m.name, text: memberLine(m), className: `fwd-label ${memberOK(m) ? '' : 'warn'}` }))),
      ]} />}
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
  const gap = st.w / st.d.members.length
  return [st.x + gap * (i + 0.5), st.y + (st.depth ?? 2.4) / 2, 0.5 + HOST_H]
}

