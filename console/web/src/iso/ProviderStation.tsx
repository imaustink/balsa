import type { Provider } from '../lib/api'
import { linkLabel, linkOK, providerHue, providerOK } from '../lib/providers'
import { IsoCylinder, IsoSlab, LabelStack, P } from './iso'

export interface ProviderPlace { p: Provider; x: number; y: number; w: number; top: [number, number, number] }

/** A service outside the cluster: a cloud on a pad, in its brand's color,
 *  with a line per controller that talks to it. */
export function ProviderStation({ st, onHover, onLeave, onClick }: {
  st: ProviderPlace; onHover: (e: React.PointerEvent) => void; onLeave: () => void; onClick: () => void
}) {
  const ok = providerOK(st.p)
  const hue = providerHue(st.p.id)
  const cx = st.x + st.w / 2, cy = st.y + st.w / 2
  return (
    <g className={`provider-station ${ok ? '' : 'bad'}`} data-provider={st.p.id}>
      <g className="provider-box" onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave}
        onClick={e => { e.stopPropagation(); onClick() }}>
        <IsoSlab x={st.x - 0.3} y={st.y - 0.3} z={0} w={st.w + 0.6} d={st.w + 0.6} h={0.5} hue={ok ? hue : 352} />
        {/* a cloud: puffs at different heights */}
        <IsoCylinder x={cx - 0.45} y={cy + 0.35} z={0.9} r={0.5} h={0.34} hue={hue} />
        <IsoCylinder x={cx + 0.4} y={cy - 0.3} z={0.95} r={0.55} h={0.4} hue={hue} />
        <IsoCylinder x={cx} y={cy} z={1.05} r={0.72} h={0.46} hue={hue} />
        {[0, 1, 2].map(i => {
          const [lx, ly] = P(st.x + 0.55 + i * 0.4, st.y + st.w - 0.2, 0.3)
          return <circle key={i} cx={lx} cy={ly} r={1.5} className={`prov-led ${!ok && i === 0 ? 'bad' : ''}`} style={{ animationDelay: `${i * 0.33}s`, fill: ok || i ? `hsl(${hue} 100% 66%)` : undefined }} />
        })}
      </g>
      <LabelStack x={st.x} y={st.y + st.w} lines={[
        { text: st.p.name.toUpperCase(), className: 'zone-label' },
        ...st.p.links.map(l => ({ key: l.namespace + l.controller + l.service, text: `${linkLabel(l)}${linkOK(l) ? '' : ' · failing'}`, className: `fwd-label ${linkOK(l) ? '' : 'warn'}` })),
      ]} />
    </g>
  )
}

export function ProviderTip({ p }: { p: Provider }) {
  return (
    <>
      <div className="tt-title" style={{ color: `hsl(${providerHue(p.id)} 100% 72%)` }}>{p.name}</div>
      {p.links.map(l => (
        <div key={l.namespace + l.controller + l.service} className="tt-row">
          <span>{l.service} · {l.controller}</span>
          <b className={linkOK(l) ? '' : 'st-crash'}>{linkOK(l) ? l.what || 'in use' : l.error || 'not ready'}</b>
        </div>
      ))}
      <div className="tt-hint">outside the cluster · click for every connection</div>
    </>
  )
}
