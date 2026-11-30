import type { ReactNode } from 'react'
import { Beam, IsoBox, IsoCylinder, IsoFloor, IsoLabel, IsoSlab, P } from '../iso/iso'
import { effHost, type Spec } from './spec'

/** What the app file will create, drawn as an isometric blueprint. */
export function Blueprint({ spec, domain, hue }: { spec: Spec; domain: string; hue: number }) {
  const name = spec.name.trim() || 'app'
  const web = spec.hostMode !== 'none'
  const fqdn = spec.hostMode === 'full' ? spec.hostname.trim() : effHost(spec) ? `${effHost(spec)}.${domain}` : ''
  const reps = Math.max(0, Math.min(spec.replicas, 8))
  const cols = reps > 4 ? 3 : 2
  const deck = { x: 6.2, y: 0, w: Math.max(2.4, cols * 0.9 + 0.6), d: Math.max(2.4, Math.ceil(Math.max(reps, 1) / cols) * 0.9 + 0.6) }
  const svc = { x: 3.2, y: 0.6 }
  const gate = { x: 0, y: 0.5 }
  const lbOn = spec.lb.enabled
  const lbPorts = spec.lb.ports.length ? spec.lb.ports : spec.ports.map(p => p.name)
  const lbList = [
    ...(spec.lb.ports.includes('http') ? [`${spec.port}/tcp`] : []),
    ...spec.ports.filter(p => lbPorts.includes(p.name)).map(p => `${p.servicePort || p.port}/${p.protocol.toLowerCase()}`),
  ]
  const dataX = deck.x + deck.w + 2

  const parts: ReactNode[] = []
  // floor
  parts.push(<IsoFloor key="floor" x0={-4} y0={-5} x1={14} y1={6} />)

  if (lbOn) {
    parts.push(
      <g key="lb" className="bp-in">
        <IsoBox x={svc.x + 0.35} y={-3.2} z={0} w={0.5} d={0.5} h={2.8} hue={hue} light={56} glow className="beacon" />
        <IsoLabel x={svc.x + 0.35} y={-3.2} z={3.2} dy={-6} className="lb-label">{spec.lb.address || 'auto · from pool'}</IsoLabel>
        <IsoLabel x={svc.x + 0.35} y={-3.2} z={3.2} dy={7} className="lb-sub">{lbList.join(' ') || 'no ports'}</IsoLabel>
        <IsoLabel x={svc.x + 0.6} y={-3.2} z={0} dx={14} dy={4} anchor="start" className="bp-tag">LOADBALANCER · METALLB</IsoLabel>
      </g>,
    )
  }

  if (web) {
    const lan = spec.exposure === 'lan'
    parts.push(
      <g key="wan" className="bp-in">
        <ellipse cx={P(gate.x - 1.6, gate.y + 0.6, 3.6)[0]} cy={P(gate.x - 1.6, gate.y + 0.6, 3.6)[1]} rx={34} ry={10} className={`wan-ring ${lan ? 'lan' : ''}`} />
        <IsoLabel x={gate.x - 1.6} y={gate.y + 0.6} z={3.6} dy={-16} className="zone-label">{lan ? 'LAN ONLY' : 'INTERNET'}</IsoLabel>
      </g>,
      <g key="gate" className="bp-in">
        <IsoBox x={gate.x} y={gate.y} w={0.35} d={0.35} h={1.9} hue={188} light={50} />
        <IsoBox x={gate.x} y={gate.y + 1.4} w={0.35} d={0.35} h={1.9} hue={188} light={50} />
        <IsoBox x={gate.x} y={gate.y} z={1.9} w={0.35} d={1.75} h={0.3} hue={188} light={62} glow />
        <IsoLabel x={gate.x + 0.2} y={gate.y + 1.75} z={0} dy={24} className="bp-name">{fqdn || '—'}</IsoLabel>
        <IsoLabel x={gate.x + 0.2} y={gate.y + 1.75} z={0} dy={38} className="bp-tag">
          INGRESS · TLS{lan ? ' · LAN' : ''}{spec.sso === 'proxy' ? ' · SSO PROXY' : spec.sso === 'oidc' ? ' · OIDC' : ''}
        </IsoLabel>
        {spec.sso !== 'none' && (
          <IsoBox x={gate.x + 0.02} y={gate.y + 0.68} z={2.3} w={0.32} d={0.32} h={0.32} hue={300} light={62} glow className="spin-slow" />
        )}
      </g>,
    )
  }

  parts.push(
    <g key="svc" className="bp-in">
      <IsoSlab x={svc.x} y={svc.y} w={1.2} d={1.2} h={0.22} hue={188} />
      <IsoBox x={svc.x + 0.35} y={svc.y + 0.35} z={0.22} w={0.5} d={0.5} h={0.18} hue={188} light={66} />
      <IsoLabel x={svc.x + 0.6} y={svc.y + 1.2} z={0} dy={22} className="bp-tag">SERVICE · :80{spec.ports.length ? ` +${spec.ports.length}` : ''}</IsoLabel>
    </g>,
  )

  const cubes: ReactNode[] = []
  for (let i = 0; i < reps; i++) {
    const c = i % cols, r = Math.floor(i / cols)
    cubes.push(<IsoBox key={i} className="bp-cube" x={deck.x + 0.4 + c * 0.9} y={deck.y + 0.4 + r * 0.9} z={0.4} w={0.62} d={0.62} h={1.05} hue={hue} light={58} glow />)
  }
  parts.push(
    <g key="deploy">
      <IsoSlab x={deck.x} y={deck.y} w={deck.w} d={deck.d} h={0.4} hue={hue} active />
      {cubes}
      {reps === 0 && <IsoLabel x={deck.x + deck.w / 2} y={deck.y + deck.d / 2} z={0.6} className="bp-tag">SCALED TO ZERO</IsoLabel>}
      <IsoLabel x={deck.x + deck.w} y={deck.y + deck.d} z={0} dx={10} dy={20} anchor="start" className="bp-name">{name}</IsoLabel>
      <IsoLabel x={deck.x + deck.w} y={deck.y + deck.d} z={0} dx={10} dy={34} anchor="start" className="bp-tag">
        DEPLOYMENT · {reps}× · :{spec.port || '?'}
      </IsoLabel>
    </g>,
  )

  let dy = 0
  if (spec.database.enabled) {
    const n = Math.max(1, Math.min(spec.database.instances, 3))
    parts.push(
      <g key="db" className="bp-in">
        {Array.from({ length: n }).map((_, i) => <IsoCylinder key={i} x={dataX + 0.4 + i * 0.95} y={0.5} r={0.36} h={1} hue={262} />)}
        <IsoLabel x={dataX + 0.4} y={0.5} z={1.4} dy={-10} className="bp-tag">POSTGRES · {spec.database.size}{n > 1 ? ` · ${n}×` : ''}</IsoLabel>
      </g>,
    )
    dy = 2
  }
  spec.volumes.forEach((v, i) => {
    parts.push(
      <g key={'v' + i} className="bp-in">
        <IsoCylinder x={dataX + 0.4} y={0.6 + dy + i * 1.3} r={0.42} h={0.22} hue={150} />
        <IsoLabel x={dataX + 0.9} y={0.6 + dy + i * 1.3} z={0.2} dx={14} anchor="start" className="bp-tag">{v.name || 'volume'} · {v.size} → {v.mountPath || '?'}</IsoLabel>
      </g>,
    )
  })

  const beams: ReactNode[] = []
  const svcTop: [number, number, number] = [svc.x + 0.6, svc.y + 0.6, 0.4]
  const deckTop: [number, number, number] = [deck.x + 0.7, deck.y + 0.7, 1.45]
  if (web) {
    beams.push(<Beam key="b1" from={[gate.x - 1.6, gate.y + 0.6, 3.6]} to={[gate.x + 0.17, gate.y + 0.87, 2.2]} lift={0.6} active />)
    beams.push(<Beam key="b2" from={[gate.x + 0.17, gate.y + 0.87, 2.2]} to={svcTop} lift={0.8} active />)
  }
  if (lbOn) beams.push(<Beam key="b3" from={[svc.x + 0.6, -2.95, 2.8]} to={svcTop} lift={0.6} hue={hue} active />)
  beams.push(<Beam key="b4" from={svcTop} to={deckTop} lift={1} hue={hue} active />)
  if (spec.database.enabled) beams.push(<Beam key="b5" from={deckTop} to={[dataX + 0.4, 0.5, 1]} lift={0.8} hue={262} active />)

  const corners = [P(-5, 2, 0), P(-1, 5, 0), P(gate.x, gate.y + 4.5, 0), P(14, 0, 0), P(dataX + 5, 6, 0), P(-2, -4, 4), P(svc.x, -4, 4.2), P(0, 6, 0), P(gate.x - 2, gate.y, 4.5)]
  const minX = Math.min(...corners.map(c => c[0])) - 50, maxX = Math.max(...corners.map(c => c[0])) + 60
  const minY = Math.min(...corners.map(c => c[1])) - 30, maxY = Math.max(...corners.map(c => c[1])) + 40

  return (
    <svg className="blueprint" viewBox={`${minX} ${minY} ${maxX - minX} ${maxY - minY}`} preserveAspectRatio="xMidYMid meet">
      {parts}
      <g className="beams">{beams}</g>
    </svg>
  )
}
