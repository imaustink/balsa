import type { CSSProperties, ReactNode, SVGProps } from 'react'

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
  const stroke = edge ?? `hsl(${hue} 100% ${Math.min(light + 26, 88)}%)`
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
      {glow && <polygon points={f.hull} fill="none" stroke={stroke} strokeWidth={6} opacity={0.22} strokeLinejoin="round" />}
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
  const rim = `hsl(${hue} 100% 66%)`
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
      <polygon points={f.hull} fill="none" stroke={rim} strokeWidth={10} opacity={active ? 0.16 : 0.06} strokeLinejoin="round" />
      <polygon points={f.left} fill={`hsl(${hue} 60% 9%)`} stroke={rim} strokeOpacity={0.35} strokeWidth={1} strokeDasharray={dashed ? '4 4' : undefined} />
      <polygon points={f.right} fill={`hsl(${hue} 60% 6%)`} stroke={rim} strokeOpacity={0.25} strokeWidth={1} strokeDasharray={dashed ? '4 4' : undefined} />
      <polygon points={f.top} fill={`hsl(${hue} 70% 8% / 0.92)`} stroke={rim} strokeWidth={1.4} strokeOpacity={active ? 1 : 0.7} strokeDasharray={dashed ? '6 4' : undefined} />
      <g stroke={rim} strokeOpacity={0.09} strokeWidth={1}>{grid}</g>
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

/** Text in screen space, anchored at a world point. */
export function IsoLabel({ x, y, z = 0, children, className, dx = 0, dy = 0, anchor = 'middle' }: {
  x: number; y: number; z?: number; children: ReactNode; className?: string; dx?: number; dy?: number; anchor?: 'start' | 'middle' | 'end'
}) {
  const [sx, sy] = P(x, y, z)
  return <text x={sx + dx} y={sy + dy} textAnchor={anchor} className={className}>{children}</text>
}

/** A beam of light between two world points, arcing upward. Active beams
 *  flow; `rps` (requests per second) sends dots along it, more and faster
 *  with more traffic. Idle beams are still, which keeps a big scene cheap. */
export function Beam({ from, to, hue = 188, lift = 2.5, active, rps = 0, id }: {
  from: [number, number, number]; to: [number, number, number]; hue?: number; lift?: number; active?: boolean; rps?: number; id?: string
}) {
  const a = P(...from), b = P(...to)
  const mid = P((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, Math.max(from[2], to[2]) + lift)
  const d = `M${a[0].toFixed(1)},${a[1].toFixed(1)} Q${mid[0].toFixed(1)},${mid[1].toFixed(1)} ${b[0].toFixed(1)},${b[1].toFixed(1)}`
  return (
    <g className={active ? 'beam active' : 'beam'} data-id={id}>
      {active && <path d={d} fill="none" stroke={`hsl(${hue} 100% 65%)`} strokeWidth={5} opacity={0.18} />}
      <path d={d} fill="none" stroke={`hsl(${hue} 100% 75%)`} strokeWidth={active ? 1.6 : 1} className={active ? 'beam-flow' : undefined} opacity={active ? 1 : 0.22} />
      {rps > 0 && <path d={d} fill="none" stroke={`hsl(${hue} 100% 82%)`} className={`beam-dots ${trafficClass(rps)}`} />}
      <circle cx={b[0]} cy={b[1]} r={active ? 3 : 2} fill={`hsl(${hue} 100% 80%)`} opacity={active ? 1 : 0.45} />
    </g>
  )
}

/** Three steps of traffic: a trickle, steady, busy. */
export function trafficClass(rps: number) {
  return rps < 0.5 ? 'rps-1' : rps < 5 ? 'rps-2' : 'rps-3'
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
