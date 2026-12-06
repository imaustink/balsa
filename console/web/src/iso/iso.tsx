import { createContext, useContext, useId, useState, type CSSProperties, type ReactNode, type SVGProps } from 'react'
import { createPortal } from 'react-dom'

/** Where moving things are drawn: layers of their own over the still
 *  scene, so a dot sliding along a wire repaints only the dots and not the
 *  whole scene under it. `under` sits between the floor (wires, stations)
 *  and the nodes; `over` above everything. Unset (tests, a lone component):
 *  drawn in place. */
export const MotionLayers = createContext<{ under: Element | null; over: Element | null }>({ under: null, over: null })

/** Its children, in a motion layer. */
export function Motion({ layer = 'under', children }: { layer?: 'under' | 'over'; children: ReactNode }) {
  const target = useContext(MotionLayers)[layer]
  return target ? createPortal(children, target) : <>{children}</>
}

// Isometric projection: world x runs to the lower right, y to the lower
// left, z up. One world unit is T pixels along an axis.
export const T = 30
const C = Math.cos(Math.PI / 6)
const S = 0.5

export type XY = [number, number]

export function P(x: number, y: number, z = 0): XY {
  return [(x - y) * C * T, (x + y) * S * T - z * T]
}

export const pts = (list: XY[]) => list.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')

export function boxFaces(x: number, y: number, z: number, w: number, d: number, h: number) {
  return {
    top: pts([P(x, y, z + h), P(x + w, y, z + h), P(x + w, y + d, z + h), P(x, y + d, z + h)]),
    left: pts([P(x, y + d, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x, y + d, z + h)]),
    right: pts([P(x + w, y, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x + w, y, z + h)]),
    // The silhouette: for hit-testing and glow outlines.
    hull: pts([P(x, y, z + h), P(x + w, y, z + h), P(x + w, y, z), P(x + w, y + d, z), P(x, y + d, z), P(x, y + d, z + h)]),
  }
}

/** The transform that lays text flat on a face. */
export function faceMatrix(face: 'left' | 'right' | 'top', x: number, y: number, z: number, scale = 1) {
  const [tx, ty] = P(x, y, z)
  const k = scale
  switch (face) {
    case 'left': return `matrix(${C * k},${S * k},0,${k},${tx},${ty})` // along +x
    case 'right': return `matrix(${C * k},${-S * k},0,${k},${tx},${ty})` // along -y
    case 'top': return `matrix(${C * k},${S * k},${-C * k},${S * k},${tx},${ty})`
  }
}

export type BoxStyle = 'solid' | 'wire' | 'holo'

export interface BoxProps extends Omit<SVGProps<SVGGElement>, 'style' | 'x' | 'y' | 'z' | 'd' | 'h' | 'w'> {
  x: number; y: number; z?: number; w: number; d: number; h: number
  hue: number
  sat?: number
  light?: number
  variant?: BoxStyle
  glow?: boolean
  edge?: string
  style?: CSSProperties
  children?: ReactNode
}

/** A box with three shaded faces and lit edges. */
export function IsoBox({ x, y, z = 0, w, d, h, hue, sat = 90, light = 56, variant = 'solid', glow, edge, children, style, ...rest }: BoxProps) {
  const f = boxFaces(x, y, z, w, d, h)
  const stroke = edge ?? `hsl(${hue} 80% ${Math.min(light + 24, 86)}%)`
  if (variant !== 'solid') {
    const holo = variant === 'holo'
    return (
      <g style={style} {...rest}>
        <polygon points={f.left} fill={`hsl(${hue} 100% 60% / ${holo ? 0.08 : 0.04})`} stroke={stroke} strokeWidth={1} strokeDasharray={holo ? '3 3' : undefined} />
        <polygon points={f.right} fill={`hsl(${hue} 100% 50% / ${holo ? 0.05 : 0.02})`} stroke={stroke} strokeWidth={1} strokeDasharray={holo ? '3 3' : undefined} />
        <polygon points={f.top} fill={`hsl(${hue} 100% 70% / ${holo ? 0.14 : 0.06})`} stroke={stroke} strokeWidth={1.2} />
        {children}
      </g>
    )
  }
  return (
    <g style={style} {...rest}>
      {glow && <polygon points={f.hull} fill="none" stroke={stroke} strokeWidth={3} opacity={0.2} strokeLinejoin="round" />}
      <polygon points={f.left} fill={`hsl(${hue} ${sat}% ${light * 0.52}%)`} />
      <polygon points={f.right} fill={`hsl(${hue} ${sat}% ${light * 0.34}%)`} />
      <polygon points={f.top} fill={`hsl(${hue} ${sat}% ${light}%)`} />
      <polyline points={pts([P(x, y + d, z + h), P(x + w, y + d, z + h), P(x + w, y, z + h)])} fill="none" stroke={stroke} strokeWidth={1} opacity={0.9} />
      <line x1={P(x + w, y + d, z + h)[0]} y1={P(x + w, y + d, z + h)[1]} x2={P(x + w, y + d, z)[0]} y2={P(x + w, y + d, z)[1]} stroke={stroke} strokeWidth={0.8} opacity={0.55} />
      {children}
    </g>
  )
}

/** A platform: a dark slab with a glowing rim and a tile grid on top. */
export function IsoSlab({ x, y, z = 0, w, d, h, hue, active, dashed, children }: {
  x: number; y: number; z?: number; w: number; d: number; h: number; hue: number; active?: boolean; dashed?: boolean; children?: ReactNode
}) {
  const f = boxFaces(x, y, z, w, d, h)
  const rim = `hsl(${hue} 70% 64%)`
  const grid: ReactNode[] = []
  for (let i = 1; i < Math.floor(w); i++) {
    const a = P(x + i, y, z + h), b = P(x + i, y + d, z + h)
    grid.push(<line key={`gx${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)
  }
  for (let j = 1; j < Math.floor(d); j++) {
    const a = P(x, y + j, z + h), b = P(x + w, y + j, z + h)
    grid.push(<line key={`gy${j}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)
  }
  return (
    <g className={active ? 'slab active' : 'slab'}>
      {active && <polygon points={f.hull} fill="none" stroke={rim} strokeWidth={5} opacity={0.14} strokeLinejoin="round" />}
      <polygon points={f.left} fill={`hsl(${hue} 60% 9%)`} stroke={rim} strokeOpacity={0.35} strokeWidth={1} strokeDasharray={dashed ? '4 4' : undefined} />
      <polygon points={f.right} fill={`hsl(${hue} 60% 6%)`} stroke={rim} strokeOpacity={0.25} strokeWidth={1} strokeDasharray={dashed ? '4 4' : undefined} />
      <polygon points={f.top} fill={`hsl(${hue} 70% 8% / 0.92)`} stroke={rim} strokeWidth={1.4} strokeOpacity={active ? 1 : 0.7} strokeDasharray={dashed ? '6 4' : undefined} />
      <g stroke={rim} strokeOpacity={0.05} strokeWidth={1}>{grid}</g>
      {children}
    </g>
  )
}

/** A vertical cylinder: databases. */
export function IsoCylinder({ x, y, z = 0, r, h, hue, variant = 'solid' }: { x: number; y: number; z?: number; r: number; h: number; hue: number; variant?: BoxStyle }) {
  const [cx, cyTop] = P(x, y, z + h)
  const [, cyBot] = P(x, y, z)
  const rx = r * T * Math.SQRT2 * C
  const ry = r * T * Math.SQRT2 * S
  const stroke = `hsl(${hue} 100% 74%)`
  const solid = variant === 'solid'
  return (
    <g>
      <path
        d={`M${cx - rx},${cyTop} L${cx - rx},${cyBot} A${rx},${ry} 0 0 0 ${cx + rx},${cyBot} L${cx + rx},${cyTop} Z`}
        fill={solid ? `hsl(${hue} 80% 22%)` : `hsl(${hue} 100% 60% / 0.06)`}
        stroke={stroke} strokeWidth={1} strokeDasharray={solid ? undefined : '3 3'}
      />
      {[0.33, 0.66].map(k => (
        <path key={k} d={`M${cx - rx},${cyTop + (cyBot - cyTop) * k} A${rx},${ry} 0 0 0 ${cx + rx},${cyTop + (cyBot - cyTop) * k}`} fill="none" stroke={stroke} strokeOpacity={0.35} />
      ))}
      <ellipse cx={cx} cy={cyTop} rx={rx} ry={ry} fill={solid ? `hsl(${hue} 90% 52%)` : `hsl(${hue} 100% 70% / 0.12)`} stroke={stroke} strokeWidth={1.2} />
    </g>
  )
}

// A cloud's puffs, in pixels around its center: [dx, dy, r]. The base is
// flat, from BASE[0] to BASE[1] across and BASE[2] to BASE[3] down.
const PUFFS: [number, number, number][] = [[-21, 5, 10], [-7, -5, 15], [11, -1, 12], [24, 6, 8]]
const BASE = [-31, 32, 3, 15] as const
/** How high a cloud floats over its pad: its center, in world units. Links
 *  end at CLOUD_Z - 0.5, its underside. */
export const CLOUD_Z = 2

// The puffs and base as bare shapes: a <clipPath> takes no <g>.
function cloudShapes(dy: number) {
  return [
    ...PUFFS.map(([x, y, r], i) => <circle key={i} cx={x} cy={y + dy} r={r} />),
    <rect key="base" x={BASE[0]} y={BASE[2] + dy} width={BASE[1] - BASE[0]} height={BASE[3] - BASE[2]} rx={6} />,
  ]
}
const cloudShape = (dy: number, props: SVGProps<SVGGElement>) => <g {...props}>{cloudShapes(dy)}</g>

/** A cloud floating over a point: something outside the cluster. A flat
 *  hologram with an extruded underside, scanlines and a few traces in it,
 *  tethered by light to the pad below. `children` are drawn on its face, in
 *  pixels around its center. */
export function IsoCloud({ x, y, z = CLOUD_Z, pad = 0.5, hue, scale = 1.4, children }: {
  x: number; y: number; z?: number; pad?: number; hue: number; scale?: number; children?: ReactNode
}) {
  const id = useId().replace(/:/g, '')
  const [cx, cy] = P(x, y, z)
  const [, py] = P(x, y, pad)
  const lit = `hsl(${hue} 100% 72%)`
  const depth = 6
  return (
    <g className="cloud">
      {/* its light on the pad, and tethers up to it */}
      <ellipse cx={cx} cy={py} rx={30 * scale} ry={15 * scale} fill={`hsl(${hue} 100% 60% / 0.12)`} stroke={lit} strokeOpacity={0.3} strokeDasharray="2 3" />
      {[-18, 0, 18].map(dx => (
        <Motion key={dx}><line x1={cx + dx * scale} y1={py} x2={cx + dx * scale} y2={cy + (BASE[3] + depth - 2) * scale} className="cloud-tether" stroke={lit} /></Motion>
      ))}
      <g className="cloud-float">
      <g transform={`translate(${cx.toFixed(1)},${cy.toFixed(1)}) scale(${scale})`}>
        <defs>
          <clipPath id={`${id}c`}>{cloudShapes(0)}</clipPath>
          <linearGradient id={`${id}g`} gradientUnits="userSpaceOnUse" x1="0" y1="-20" x2="0" y2={BASE[3]}>
            <stop offset="0" stopColor={`hsl(${hue} 95% 46%)`} />
            <stop offset="1" stopColor={`hsl(${hue} 90% 16%)`} />
          </linearGradient>
        </defs>
        {/* the underside: an outline of the union, then its fill over the strokes inside */}
        {cloudShape(depth, { fill: 'none', stroke: lit, strokeWidth: 2, strokeOpacity: 0.5 })}
        {cloudShape(depth, { fill: `hsl(${hue} 80% 10%)` })}
        {cloudShape(0, { fill: 'none', stroke: lit, strokeWidth: 2.4 })}
        {cloudShape(0, { fill: `url(#${id}g)` })}
        <g clipPath={`url(#${id}c)`}>
          {Array.from({ length: 13 }, (_, i) => -20 + i * 3).map(sy => (
            <line key={sy} x1={-34} x2={34} y1={sy} y2={sy} stroke="#000" strokeOpacity={0.28} strokeWidth={1} />
          ))}
          <path d="M-24,10 h10 l4,-5 h9 M8,11 h7 l4,-6 h8" fill="none" stroke={lit} strokeOpacity={0.55} strokeWidth={1} />
          {[[-24, 10], [-1, 5], [8, 11], [27, 5]].map(([tx, ty]) => <circle key={tx} cx={tx} cy={ty} r={1.3} fill={lit} />)}
          <rect className="cloud-scan" x={-34} y={-22} width={68} height={5} fill={`hsl(${hue} 100% 80% / 0.18)`} />
        </g>
        {/* a highlight along the top */}
        <path d="M-18.3,-9.1 A12,12 0 0 1 -4.9,-16.8" fill="none" stroke="#fff" strokeOpacity={0.55} strokeWidth={1.4} strokeLinecap="round" />
        {children}
      </g>
      </g>
    </g>
  )
}

/** Text in screen space, anchored at a world point. */
export function IsoLabel({ x, y, z = 0, children, className, dx = 0, dy = 0, anchor = 'middle' }: {
  x: number; y: number; z?: number; children: ReactNode; className?: string; dx?: number; dy?: number; anchor?: 'start' | 'middle' | 'end'
}) {
  const [sx, sy] = P(x, y, z)
  return <text x={sx + dx} y={sy + dy} textAnchor={anchor} className={className}>{children}</text>
}

/** Lines of text left (or right) of a world point, stacked upward from it,
 *  the first on top: a station's name and what it says, clear of what's
 *  below it. */
export function LabelStack({ x, y, z = 0, lines, side = 'left' }: {
  x: number; y: number; z?: number; lines: { text: ReactNode; className: string; key?: string }[]; side?: 'left' | 'right'
}) {
  const [sx, sy] = P(x, y, z)
  const n = lines.length
  const anchor = side === 'left' ? 'end' : 'start'
  return (
    <g className="label-stack">
      {lines.map((l, i) => (
        <text key={l.key ?? i} x={side === 'left' ? sx - 14 : sx + 14} y={sy - 6 - 13 * (n - 1 - i) - (i === 0 ? 3 : 0)} textAnchor={anchor}
          style={side === 'right' ? { textAnchor: anchor } : undefined} className={l.className}>{l.text}</text>
      ))}
    </g>
  )
}

type W3 = [number, number, number]

/** A wire between two world points along the floor plan's axes: down to
 *  height `z`, along x (or y, `first`), then the other axis, then up to its
 *  end. Drawn under the nodes, the rises are hidden by what they reach. */
export function wirePath(from: W3, to: W3, first: 'x' | 'y' = 'x', z = 0, lane?: number) {
  // Along the first axis as far as the lane (or all the way), across, then on.
  const l = lane ?? (first === 'x' ? to[0] : to[1])
  const knees: W3[] = first === 'x' ? [[l, from[1], z], [l, to[1], z]] : [[from[0], l, z], [to[0], l, z]]
  const list = [from, [from[0], from[1], z] as W3, ...knees, [to[0], to[1], z] as W3, to].map(w => P(...w))
  return list.filter((p, i) => i === 0 || Math.hypot(p[0] - list[i - 1][0], p[1] - list[i - 1][1]) > 0.05)
    .map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')
}

/** An arc between two world points, `lift` over the higher end. */
export function arcPath(from: W3, to: W3, lift: number) {
  const a = P(...from), b = P(...to)
  const mid = P((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, Math.max(from[2], to[2]) + lift)
  return `M${a[0].toFixed(1)},${a[1].toFixed(1)} Q${mid[0].toFixed(1)},${mid[1].toFixed(1)} ${b[0].toFixed(1)},${b[1].toFixed(1)}`
}

/** A beam between two world points: an arc, or a wire along the floor
 *  (`wire`, the axis it runs along first). Active beams flow; `rps`
 *  (requests per second) sends requests along it (see trafficStyle). Idle
 *  beams are still and faint, which keeps a big scene calm and cheap. */
export function Beam({ from, to, hue = 188, lift = 2.5, active, rps = 0, id, wire, lane }: {
  from: W3; to: W3; hue?: number; lift?: number; active?: boolean; rps?: number; id?: string; wire?: 'x' | 'y'
  lane?: number // a wire: where it turns across, along its first axis
}) {
  const b = P(...to)
  const d = wire ? wirePath(from, to, wire, 0, lane) : arcPath(from, to, lift)
  const [seed] = useState(Math.random)
  const t = rps > 0 ? trafficStyle(rps, seed) : null
  return (
    <g className={`beam${active ? ' active' : ''}${wire ? ' wire' : ''}`} data-id={id}>
      {active
        ? <Motion><path d={d} fill="none" stroke={`hsl(${hue} 90% 72%)`} strokeWidth={1.6} strokeLinejoin="round" className="beam-flow" /></Motion>
        : <path d={d} fill="none" stroke={`hsl(${hue} 90% 72%)`} strokeWidth={1} strokeLinejoin="round" className="beam-idle" />}
      {t && <Motion><path d={d} pathLength={100} stroke={`hsl(${hue} 100% 82%)`} {...t} /></Motion>}
      {(active || !wire) && <circle cx={b[0]} cy={b[1]} r={active ? 2.6 : 2} fill={`hsl(${hue} 100% 80%)`} opacity={active ? 1 : 0.45} />}
    </g>
  )
}

/** Requests along a path (drawn with pathLength 100): one pulse per request
 *  when they're few, so a quiet beam fires now and then; as they come
 *  faster the pulses overlap into a stream of dots, and the stream speeds
 *  up with the traffic. All CSS: a dash pattern whose period is the gap
 *  between requests, sliding at the travel speed. `seed` (0..1) sets the
 *  phase, so beams don't fire in step. */
export function trafficStyle(rps: number, seed = 0): { className: string; style: CSSProperties } {
  // Steps of √2, so the pattern only changes (and jumps) when the rate
  // really does.
  const r = Math.pow(2, Math.round(Math.log2(Math.max(rps, 0.02)) * 2) / 2)
  const travel = 1.5 / (1 + 0.3 * Math.log2(1 + r)) // seconds end to end
  const speed = 100 / travel
  // No more than 12 dots a second: closer than that and the frames can't
  // keep up, and the stream flickers or seems to crawl backward.
  const shown = Math.min(r, 12)
  const period = 1 / shown
  const cycle = speed * period // pattern length: one dot and its gap
  const stream = shown * travel > 2.5 // several dots on the beam at once
  const dot = stream ? 0.1 : 3.5 // a dot in a stream, a streak alone
  return {
    className: `beam-dots ${stream ? (r >= 24 ? 'stream busy' : 'stream') : 'pulse'}`,
    style: {
      strokeDasharray: `${dot} ${(cycle - dot).toFixed(2)}`,
      ['--cycle' as string]: `${(-cycle).toFixed(2)}`,
      animationDuration: `${period.toFixed(3)}s`,
      animationDelay: `${(-seed * period).toFixed(3)}s`,
    },
  }
}

/** A floor of faint isometric grid lines. */
export function IsoFloor({ x0, y0, x1, y1, step = 1 }: { x0: number; y0: number; x1: number; y1: number; step?: number }) {
  const lines: ReactNode[] = []
  for (let x = Math.ceil(x0); x <= x1; x += step) {
    const a = P(x, y0), b = P(x, y1)
    lines.push(<line key={`x${x}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)
  }
  for (let y = Math.ceil(y0); y <= y1; y += step) {
    const a = P(x0, y), b = P(x1, y)
    lines.push(<line key={`y${y}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)
  }
  return <g className="floor">{lines}</g>
}
