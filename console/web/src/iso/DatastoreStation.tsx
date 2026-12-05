import type { Datastore } from '../lib/api'
import { isPrimary, lagWord, memberLine, memberOK, roleWord, storeHue, storeState } from '../lib/datastore'
import { IsoCylinder, IsoSlab, LabelStack } from './iso'

export interface DatastorePlace { d: Datastore; x: number; y: number; w: number; top: [number, number, number] }

/** The database k3s keeps the cluster in (kine on Patroni), out past the
 *  network's edge: a pad with a cylinder per host. The primary stands
 *  taller; a host that's down or behind is drawn hollow. */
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
        <IsoSlab x={st.x - 0.3} y={st.y - 0.3} z={0} w={st.w + 0.6} d={2.4 + 0.6} h={0.5} hue={hue} active={lit} />
        {st.d.members.map((m, i) => {
          const ok = memberOK(m) && !st.d.error
          const primary = isPrimary(m)
          return (
            <g key={m.name} className={`ds-member ${primary ? 'primary' : ''} ${ok ? '' : 'bad'}`} data-member={m.name}>
              <IsoCylinder x={st.x + gap * (i + 0.5)} y={st.y + 1.2} z={0.5} r={Math.min(0.34, gap * 0.36)} h={primary ? 1.5 : 1.05}
                hue={ok ? hue : 352} variant={ok ? 'solid' : 'wire'} />
            </g>
          )
        })}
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
      <div className="tt-hint">outside the cluster · {servers ? `the ${servers} k3s server${servers === 1 ? '' : 's'} keep the cluster here` : 'the k3s servers keep the cluster here'}</div>
    </>
  )
}

/** Where a host's cylinder tops out, for a link to it. */
export function memberTop(st: DatastorePlace, i: number, primary: boolean): [number, number, number] {
  const gap = st.w / st.d.members.length
  return [st.x + gap * (i + 0.5), st.y + 1.2, 0.5 + (primary ? 1.5 : 1.05)]
}

