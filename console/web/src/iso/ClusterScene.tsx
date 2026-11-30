import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Node, Pod, Service, Snapshot } from '../lib/api'
import { fmtBytes, fmtCPU, type StagedApp, type Unit } from '../lib/model'
import { Beam, IsoBox, IsoCylinder, IsoFloor, IsoLabel, IsoSlab, P, faceMatrix } from './iso'
import { usePanZoom, type Bounds } from './usePanZoom'

const SLAB_H = 0.55
const PAD = 0.45
const CUBE = 0.64
const GAP = 2.8

export type Filter = 'all' | 'tenant' | 'platform'

interface Props {
  snap: Snapshot
  units: Unit[]
  staged: StagedApp[]
  focus?: string | null // unit id selected
  filter: Filter
  onSelect: (unitId: string | null) => void
  onSelectStaged: (s: StagedApp) => void
}

interface PodPlace { pod: Pod; unit: Unit; x: number; y: number; h: number; order: number }
interface NodePlace { node: Node; x: number; y: number; w: number; pods: PodPlace[] }

export function podHeight(p: Pod) {
  // Per-node agents (DaemonSets) are low stubs, so a drained node reads as
  // empty but for them.
  if (p.perNode) return 0.14
  if (p.memory <= 0) return p.status === 'running' ? 0.55 : 0.4
  const mib = p.memory / 2 ** 20
  return 0.38 + Math.min(1.9, Math.max(0, Math.log2(mib / 8) / 4.2))
}

function layout(snap: Snapshot, units: Unit[]) {
  const unitOf = new Map<string, Unit>()
  const unitIdx = new Map<string, number>()
  units.forEach((u, i) => { unitOf.set(u.id, u); unitIdx.set(u.id, i) })
  const nodes = snap.nodes ?? []
  const byNode = new Map<string, Pod[]>()
  for (const n of nodes) byNode.set(n.name, [])
  const unscheduled: Pod[] = []
  for (const u of units) for (const p of u.pods) {
    const list = byNode.get(p.node)
    if (list) list.push(p)
    else unscheduled.push(p)
  }
  const max = Math.max(4, ...[...byNode.values()].map(l => l.length))
  const side = Math.ceil(Math.sqrt(max))
  const w = side + PAD * 2
  const cols = nodes.length <= 2 ? nodes.length : Math.ceil(Math.sqrt(nodes.length))

  const place = (list: Pod[], x0: number, y0: number, sideN: number): PodPlace[] => {
    // Workloads first (at the back), per-node agents after them, in front.
    const sorted = [...list].sort((a, b) =>
      (Number(!!a.perNode) - Number(!!b.perNode)) ||
      (unitIdx.get(a.namespace)! - unitIdx.get(b.namespace)!) || a.name.localeCompare(b.name))
    return sorted.map((pod, i) => {
      const c = i % sideN, r = Math.floor(i / sideN)
      return {
        pod, unit: unitOf.get(pod.namespace)!, h: podHeight(pod), order: c + r,
        x: x0 + PAD + c + (1 - CUBE) / 2, y: y0 + PAD + r + (1 - CUBE) / 2,
      }
    }).sort((a, b) => a.order - b.order)
  }

  const placed: NodePlace[] = nodes.map((node, i) => {
    const col = i % cols, row = Math.floor(i / cols)
    const x = col * (w + GAP), y = row * (w + GAP)
    return { node, x, y, w, pods: place(byNode.get(node.name)!, x, y, side) }
  })
  const rows = Math.ceil(nodes.length / Math.max(cols, 1))
  const spanX = cols * (w + GAP) - GAP
  const spanY = rows * (w + GAP) - GAP
  let pending: NodePlace | null = null
  if (unscheduled.length) {
    const s = Math.max(2, Math.ceil(Math.sqrt(unscheduled.length)))
    const px = spanX + GAP, py = spanY / 2 - (s + PAD * 2) / 2
    pending = { node: { name: 'unscheduled' } as Node, x: px, y: py, w: s + PAD * 2, pods: place(unscheduled, px, py, s) }
  }
  return { placed, pending, spanX, spanY, w }
}

function statusClass(p: Pod) {
  return `pod s-${p.status}`
}

export function ClusterScene({ snap, units, staged, focus, filter, onSelect, onSelectStaged }: Props) {
  const [hover, setHover] = useState<{ pod?: PodPlace; staged?: StagedApp; unit?: string; x: number; y: number } | null>(null)
  const L = useMemo(() => layout(snap, units), [snap, units])
  const unitById = useMemo(() => new Map(units.map(u => [u.id, u])), [units])

  // Edge (ingress + load balancers) floats at the back left; staged changes
  // hover at the back right.
  const midY = L.spanY / 2, midX = L.spanX / 2
  const edge = { x: -6.2, y: midY - 1.6, z: 1.4, w: 3.2, d: 3.2 }
  const lbs = (snap.services ?? []).filter(s => s.type === 'LoadBalancer')
  const traefik = lbs.find(s => s.namespace === 'kube-system' && s.name === 'traefik')
  const otherLBs = lbs.filter(s => s !== traefik)
  const stagedNew = staged.filter(s => !s.deleting)
  const holo = { x: midX - Math.max(3, stagedNew.length * 1.6) / 2, y: -6.4, z: 1.2, w: Math.max(3.4, stagedNew.length * 1.9 + 0.6), d: 3 }

  const bounds: Bounds = useMemo(() => {
    const corners = [
      P(-9, midY - 4, 0), P(L.spanX + (L.pending ? L.pending.w + GAP : 0) + 1, 0, 0),
      P(0, L.spanY + 1, 0), P(L.spanX + 1, L.spanY + 1, 0), P(-1, -1, 0),
      P(holo.x, holo.y, 4), P(edge.x, edge.y, 6.5), P(holo.x + holo.w, holo.y, 3),
    ]
    return {
      minX: Math.min(...corners.map(c => c[0])) - 40, maxX: Math.max(...corners.map(c => c[0])) + 40,
      minY: Math.min(...corners.map(c => c[1])) - 60, maxY: Math.max(...corners.map(c => c[1])) + 30,
    }
  }, [L.spanX, L.spanY, L.pending, midY, holo.x, holo.y, holo.w, edge.x, edge.y])

  const pz = usePanZoom(bounds, 30, w => (w > 1100 ? { left: 270, right: 330, top: 10, bottom: 10 } : { left: 0, right: 0, top: 10, bottom: 10 }))
  const active = hover?.unit ?? focus ?? null
  const dimmed = (u: Unit) => (active ? u.id !== active : filter !== 'all' && (filter === 'tenant' ? u.kind !== 'tenant' : u.kind === 'tenant'))

  // Beams: ingress to units served through it, LB beacons to theirs.
  const anchorFor = (unitId: string) => {
    const out: [number, number, number][] = []
    for (const n of L.placed) {
      const p = n.pods.find(pp => pp.unit.id === unitId)
      if (p) out.push([p.x + CUBE / 2, p.y + CUBE / 2, SLAB_H + p.h])
    }
    return out
  }
  const ingressUnits = units.filter(u => u.ingresses.length > 0 && u.pods.length > 0)
  const edgeTop: [number, number, number] = [edge.x + edge.w / 2, edge.y + edge.d / 2, edge.z + 0.9]

  const tip = (e: React.PointerEvent, h: Omit<NonNullable<typeof hover>, 'x' | 'y'>) => {
    const r = pz.ref.current!.getBoundingClientRect()
    setHover({ ...h, x: e.clientX - r.left, y: e.clientY - r.top })
  }

  const renderNode = (n: NodePlace, pending = false): ReactNode => {
    const { node } = n
    // -1: unknown (no metrics-server)
    const cpu = node.cpu?.capacity && node.cpu.used >= 0 ? node.cpu.used / node.cpu.capacity : -1
    const mem = node.memory?.capacity && node.memory.used >= 0 ? node.memory.used / node.memory.capacity : -1
    // Long names (ferry-mac-…, k3s-worker-…) shrink to fit the face.
    const faceLen = (n.w - 0.5) * 30 // face-matrix text units are screen px
    const label = node.name.toUpperCase()
    const meta = `${node.arch} · ${fmtCPU(node.cpu.capacity)} · ${fmtBytes(node.memory.capacity)}${!node.ready ? ' · NOT READY' : node.unschedulable ? ' · CORDONED' : ''}`
    // A cordoned node: amber, with a sign saying how far its drain has got
    // (per-node agents stay; a drain skips them).
    const cordoned = !pending && node.unschedulable
    const toMove = n.pods.filter(pp => !pp.pod.perNode && pp.pod.status !== 'completed').length
    const agents = n.pods.length - toMove

    const hue = pending || cordoned ? 40 : !node.ready ? 350 : 190
    const barLen = n.w - 0.5
    return (
      <g key={node.name} className={cordoned ? 'node cordoned' : 'node'}>
        <IsoSlab x={n.x} y={n.y} w={n.w} d={n.w} h={SLAB_H} hue={hue} dashed={pending || node.unschedulable}
          active={!!active && n.pods.some(p => p.unit.id === active)} />
        {/* name and specs flat on the front-left face; a name too long for it
            (ferry-mac-…, ip-10-0-…) lies on the floor in front instead */}
        {label.length * 11.2 <= faceLen ? (
          <g transform={faceMatrix('left', n.x + 0.25, n.y + n.w, SLAB_H * 0.42)}>
            <FitText className="node-name" text={label} width={faceLen} title={node.name} />
          </g>
        ) : (
          <g transform={faceMatrix('top', n.x + 0.1, n.y + n.w + 0.8, 0)}>
            <FitText className="node-name" text={label} width={(n.w + GAP - 0.5) * 30} title={node.name} min={0.5} />
          </g>
        )}
        {!pending && (
          <g transform={faceMatrix('left', n.x + 0.25, n.y + n.w, SLAB_H * 0.08)}>
            <FitText className="node-meta" text={meta} width={faceLen - 4} min={0.5} />
          </g>
        )}
        {/* load bars on the right face */}
        {!pending && [['CPU', cpu, 0.36], ['MEM', mem, 0.13]].map(([label, v, z]) => {
          const val = v as number
          const k = val > 0.85 ? 350 : val > 0.65 ? 40 : 170
          return (
            <g key={label as string} transform={faceMatrix('right', n.x + n.w, n.y + n.w - 0.25, z as number)}>
              <rect x={0} y={-5} width={barLen * 30 * 0.866} height={4} fill="hsl(190 60% 20% / .6)" />
              {val >= 0 && <rect x={0} y={-5} width={barLen * 30 * 0.866 * Math.min(1, val)} height={4} fill={`hsl(${k} 100% 60%)`} className="loadbar" />}
              <text x={barLen * 30 * 0.866 + 4} y={-1} className="node-bar-label">{label as string} {val >= 0 ? `${Math.round(val * 100)}%` : '—'}</text>
            </g>
          )
        })}
        {n.pods.map(pp => {
          const p = pp.pod, u = pp.unit
          const isDim = dimmed(u)
          const bad = p.status === 'crash' || p.status === 'error'
          const wait = p.status === 'pending' || p.status === 'starting'
          return (
            <IsoBox
              key={p.namespace + '/' + p.name}
              className={statusClass(p) + (p.perNode ? ' per-node' : '') + (isDim ? ' dim' : '') + (active === u.id ? ' lit' : '')}
              x={pp.x} y={pp.y} z={SLAB_H} w={CUBE} d={CUBE} h={pp.h}
              hue={bad ? 352 : u.hue}
              sat={bad ? 92 : p.perNode ? 35 : u.kind === 'tenant' ? 92 : 70}
              light={bad ? 58 : p.perNode ? 42 : u.kind === 'tenant' ? 58 : 50}
              variant={p.status === 'pending' ? 'wire' : 'solid'} glow={active === u.id || bad}
              edge={wait ? 'hsl(42 100% 70%)' : undefined}
              onPointerEnter={e => tip(e, { pod: pp, unit: u.id })}
              onPointerMove={e => tip(e, { pod: pp, unit: u.id })}
              onPointerLeave={() => setHover(null)}
              onClick={e => { e.stopPropagation(); if (!pz.wasDrag()) onSelect(u.id) }}
            />
          )
        })}
        {cordoned && (
          <g className="cordon-sign">
            <IsoLabel x={n.x + n.w / 2} y={n.y + n.w / 2} z={SLAB_H + 2.5} className="cordon-title">
              {toMove === 0 ? 'DRAINED' : 'CORDONED'}
            </IsoLabel>
            <IsoLabel x={n.x + n.w / 2} y={n.y + n.w / 2} z={SLAB_H + 2.5} dy={16} className="cordon-sub">
              {toMove === 0
                ? `${agents} per-node pod${agents === 1 ? '' : 's'} left`
                : `${toMove} pod${toMove === 1 ? '' : 's'} to move${agents ? ` · ${agents} per-node` : ''}`}
            </IsoLabel>
          </g>
        )}
        {n.pods.filter(pp => (pp.pod.status === 'crash' || pp.pod.status === 'error') && !dimmed(pp.unit)).map(pp => {
          const [mx, my] = P(pp.x + CUBE / 2, pp.y + CUBE / 2, SLAB_H + pp.h + 0.55)
          return (
            <g key={'!' + pp.pod.name} className="alarm-mark">
              <polygon points={`${mx},${my - 9} ${mx + 8},${my + 5} ${mx - 8},${my + 5}`} />
              <text x={mx} y={my + 3.5}>!</text>
            </g>
          )
        })}
      </g>
    )
  }

  const order = [...L.placed].sort((a, b) => (a.x + a.y) - (b.x + b.y))

  return (
    <div className="scene" ref={pz.ref} {...pz.handlers} onClick={() => { if (!pz.wasDrag()) onSelect(null) }}>
      <svg width="100%" height="100%">
        <defs>
          <radialGradient id="floorFade" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="white" stopOpacity="1" />
            <stop offset="100%" stopColor="white" stopOpacity="0" />
          </radialGradient>
          <mask id="floorMask"><rect x={bounds.minX - 400} y={bounds.minY - 400} width={bounds.maxX - bounds.minX + 800} height={bounds.maxY - bounds.minY + 800} fill="url(#floorFade)" /></mask>
        </defs>
        <g transform={`translate(${pz.view.x},${pz.view.y}) scale(${pz.view.k})`}>
          <g mask="url(#floorMask)">
            <IsoFloor x0={-14} y0={-12} x1={L.spanX + 12} y1={L.spanY + 10} />
          </g>

          {/* staged changes: holograms at the back */}
          {staged.length > 0 && (
            <g className="holo-zone">
              <IsoSlab x={holo.x} y={holo.y} z={holo.z - 0.2} w={holo.w} d={holo.d} h={0.2} hue={275} dashed />
              <IsoLabel x={holo.x + holo.w} y={holo.y + holo.d} z={holo.z - 0.2} dy={22} className="zone-label holo-text">
                STAGED · {new Set(staged.map(s => s.proposal.number)).size} PR
              </IsoLabel>
              {stagedNew.map((s, i) => {
                const bx = holo.x + 0.5 + i * 1.9
                const n = Math.min(s.replicas, 4)
                return (
                  <g key={s.name + s.proposal.number} className="holo-app"
                    style={{ animationDelay: `${i * 0.4}s` }}
                    onPointerEnter={e => tip(e, { staged: s })} onPointerMove={e => tip(e, { staged: s })} onPointerLeave={() => setHover(null)}
                    onClick={e => { e.stopPropagation(); onSelectStaged(s) }}>
                    {Array.from({ length: n }).map((_, r) => (
                      <IsoBox key={r} x={bx + (r % 2) * 0.82} y={holo.y + 0.5 + Math.floor(r / 2) * 0.82} z={holo.z} w={0.7} d={0.7} h={1.15} hue={s.isNew ? 280 : 190} variant="holo" />
                    ))}
                    {s.db && <IsoCylinder x={bx + 0.55} y={holo.y + 2.3} z={holo.z} r={0.32} h={0.6} hue={280} variant="holo" />}
                    <IsoLabel x={bx + 0.35} y={holo.y + 0.85} z={holo.z + 1.8} className="holo-text small">
                      {s.isNew ? '+ ' : '~ '}{s.name}
                    </IsoLabel>
                  </g>
                )
              })}
              {staged.filter(s => s.deleting).length > 0 && (
                <IsoLabel x={holo.x + holo.w} y={holo.y + holo.d} z={holo.z} dx={10} anchor="start" className="holo-text small bad">
                  − {staged.filter(s => s.deleting).map(s => s.name).join(', ')}
                </IsoLabel>
              )}
            </g>
          )}

          {/* the edge: ingress controller and load balancers */}
          <g className="edge">
            <line x1={P(edgeTop[0], edgeTop[1], 5.2)[0]} y1={P(edgeTop[0], edgeTop[1], 5.2)[1]} x2={P(...edgeTop)[0]} y2={P(...edgeTop)[1]} className="wan-line" />
            <ellipse cx={P(edgeTop[0], edgeTop[1], 5.4)[0]} cy={P(edgeTop[0], edgeTop[1], 5.4)[1]} rx={46} ry={14} className="wan-ring" />
            <ellipse cx={P(edgeTop[0], edgeTop[1], 5.4)[0]} cy={P(edgeTop[0], edgeTop[1], 5.4)[1]} rx={28} ry={8} className="wan-ring inner" />
            <IsoLabel x={edgeTop[0]} y={edgeTop[1]} z={5.4} dy={-20} className="zone-label">WAN</IsoLabel>
            <IsoSlab x={edge.x} y={edge.y} z={edge.z} w={edge.w} d={edge.d} h={0.35} hue={188} active={!!active && ingressUnits.some(u => u.id === active)} />
            <IsoBox x={edge.x + 1.1} y={edge.y + 1.1} z={edge.z + 0.35} w={1} d={1} h={0.55} hue={188} light={60} glow />
            <IsoLabel x={edge.x + edge.w} y={edge.y + edge.d} z={edge.z} dy={22} className="zone-label">
              INGRESS{traefik ? ` · ${traefik.addresses?.[0] ?? 'pending'}` : ''}
            </IsoLabel>
            {otherLBs.map((s, i) => {
              const bx = edge.x + 0.9 + i * 1.4, by = edge.y - 2.8
              const u = unitById.get(s.namespace)
              const hue = u?.hue ?? 188
              return (
                <g key={s.namespace + s.name} className={u && dimmed(u) ? 'dim-soft' : ''}
                  onPointerEnter={e => tip(e, { unit: s.namespace })} onPointerLeave={() => setHover(null)}
                  onClick={e => { e.stopPropagation(); onSelect(s.namespace) }}>
                  <IsoBox x={bx} y={by} z={0.2} w={0.42} d={0.42} h={2.6} hue={hue} light={55} glow className="beacon" />
                  <IsoLabel x={bx} y={by} z={3.05} dy={-4} className="lb-label">{s.addresses?.[0] ?? 'pending…'}</IsoLabel>
                  <IsoLabel x={bx} y={by} z={3.05} dy={8} className="lb-sub">{lbPorts(s)}</IsoLabel>
                </g>
              )
            })}
          </g>

          {order.map(n => renderNode(n))}
          {L.pending && renderNode(L.pending, true)}

          {/* beams on top */}
          <g className="beams">
            {ingressUnits.flatMap(u => anchorFor(u.id).map((to, i) => (
              <Beam key={'i' + u.id + i} from={edgeTop} to={to} hue={u.kind === 'tenant' ? u.hue : 188} active={active === u.id} />
            )))}
            {otherLBs.flatMap((s, si) => {
              const from: [number, number, number] = [edge.x + 0.9 + si * 1.4 + 0.21, edge.y - 2.8 + 0.21, 2.8]
              const u = unitById.get(s.namespace)
              return anchorFor(s.namespace).map((to, i) => (
                <Beam key={'l' + s.name + i} from={from} to={to} hue={u?.hue ?? 188} lift={1.2} active={active === s.namespace} />
              ))
            })}
          </g>
        </g>
      </svg>

      <div className="scene-controls" onClick={e => e.stopPropagation()}>
        <button onClick={() => pz.zoom(1.25)} title="Zoom in">+</button>
        <button onClick={() => pz.zoom(0.8)} title="Zoom out">−</button>
        <button onClick={pz.reset} title="Fit">⤢</button>
      </div>

      {hover && (hover.pod || hover.staged) && (
        <div className="tooltip" style={{ left: hover.x + 16, top: hover.y + 12 }}>
          {hover.pod && <PodTip pp={hover.pod} />}
          {hover.staged && (
            <>
              <div className="tt-title holo-text">{hover.staged.isNew ? 'NEW' : 'CHANGED'} · {hover.staged.name}</div>
              <div className="tt-row"><span>PR</span><b>#{hover.staged.proposal.number}</b></div>
              <div className="tt-row"><span>title</span><b>{hover.staged.proposal.title}</b></div>
              <div className="tt-row"><span>checks</span><b>{hover.staged.proposal.checks ?? '—'}</b></div>
              <div className="tt-hint">waiting for merge · click to review</div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function lbPorts(s: Service) {
  return (s.ports ?? []).map(p => `${p.port}/${p.protocol.toLowerCase()}`).join(' ')
}

function PodTip({ pp }: { pp: PodPlace }) {
  const p = pp.pod
  return (
    <>
      <div className="tt-title" style={{ color: `hsl(${pp.unit.hue} 100% 72%)` }}>{pp.unit.label}</div>
      <div className="tt-pod">{p.name}</div>
      <div className="tt-row"><span>status</span><b className={`st-${p.status}`}>{p.status}{p.reason ? ` · ${p.reason}` : ''}</b></div>
      <div className="tt-row"><span>ready</span><b>{p.ready}{p.restarts ? ` · ${p.restarts} restarts` : ''}</b></div>
      <div className="tt-row"><span>node</span><b>{p.node || '—'}{p.perNode ? ' · one per node' : ''}</b></div>
      <div className="tt-row"><span>cpu / mem</span><b>{fmtCPU(p.cpu)} · {fmtBytes(p.memory)}</b></div>
      <div className="tt-row"><span>image</span><b className="mono-trunc">{p.image}</b></div>
    </>
  )
}

/** SVG text that shrinks to fit `width` (down to `min` of its size), then
 *  cuts the end with an ellipsis. Measured against a hidden copy, so it works
 *  for any font. */
function FitText({ text, width, className, title, min = 0.6 }: { text: string; width: number; className: string; title?: string; min?: number }) {
  const probe = useRef<SVGTextElement>(null)
  const [fit, setFit] = useState({ size: 0, shown: text })
  // Re-measure once the web fonts are in; the fallback is a different width.
  const [fonts, setFonts] = useState(0)
  useEffect(() => { document.fonts?.ready.then(() => setFonts(1)) }, [])
  useLayoutEffect(() => {
    const el = probe.current
    if (!el) return
    const full = el.getComputedTextLength()
    const base = parseFloat(getComputedStyle(el).fontSize)
    if (!full || full <= width) return setFit({ size: 0, shown: text })
    const k = Math.max(min, width / full)
    const perChar = (full / text.length) * k
    const n = Math.floor(width / perChar)
    setFit({ size: base * k, shown: n >= text.length ? text : text.slice(0, n - 1).replace(/[\s·-]+$/, '') + '…' })
  }, [text, width, min, fonts])
  return (
    <>
      <text ref={probe} className={className} x={0} y={0} visibility="hidden" aria-hidden>{text}</text>
      <text className={className} x={0} y={0} style={fit.size ? { fontSize: fit.size } : undefined}>
        {title && <title>{title}</title>}{fit.shown}
      </text>
    </>
  )
}
