import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { faceMatrix, IsoSlab, Motion } from './iso'

// A server is a 2U chassis: tall enough for its name and spec on the front
// and a few lines on its side. Nodes and datastore hosts both.
export const SLAB_H = 1.35
export const FACE_H = SLAB_H * 30 // face units (screen px)
const EAR = 5 // rack ears
const BAY_W = 9, BAY_H = 7, BAYS_W = BAY_W * 2 + 2
const NAME_MIN = 0.72 // a name shrinks this far on the front, then goes on the floor

export type Power = 'on' | 'held' | 'down'

/** A server on the plan at (x, y), w on a side: its front (rack ears, a
 *  bezel, its name and spec, drive bays, a power light and whatever light
 *  `led` draws), and on its side whatever `side` draws, in face units W wide
 *  and FACE_H tall. `plain` is a bare slab with only its name (the
 *  unscheduled tile). */
export function Server({ x, y, w, hue, dashed, active, name, title, spec, power = 'on', plain, led, side }: {
  x: number; y: number; w: number; hue: number; dashed?: boolean; active?: boolean
  name: string; title?: string; spec?: string; power?: Power; plain?: boolean
  led?: (cx: number, cy: number) => ReactNode
  side?: (W: number) => ReactNode
}) {
  const W = w * 30
  const bays = W - EAR - 4 - BAYS_W
  const textX = EAR + 8
  const faceLen = (plain ? W - 8 : bays) - textX - 6
  const onFront = name.length * 11.2 * NAME_MIN <= faceLen
  return (
    <>
      <g className="node-slab">
        <IsoSlab x={x} y={y} w={w} d={w} h={SLAB_H} hue={hue} dashed={dashed} active={active} />
      </g>
      <g className="chassis-front" transform={faceMatrix('left', x, y + w, SLAB_H)} style={{ '--hue': hue } as CSSProperties}>
        {!plain && <>
          <rect className="chassis-ear" x={0} y={0} width={EAR} height={FACE_H} />
          <rect className="chassis-ear" x={W - EAR} y={0} width={EAR} height={FACE_H} />
          {[EAR / 2, W - EAR / 2].flatMap(sx => [6, FACE_H - 6].map(sy => <circle key={`${sx},${sy}`} className="chassis-screw" cx={sx} cy={sy} r={1} />))}
          <rect className="chassis-bezel" x={EAR + 2} y={3} width={W - EAR * 2 - 4} height={FACE_H - 6} rx={1.5} />
          {Array.from({ length: 4 }, (_, i) => {
            const bx = bays + (i % 2) * (BAY_W + 2), by = 7 + Math.floor(i / 2) * (BAY_H + 2)
            return (
              <g key={i} className="chassis-bay">
                <rect x={bx} y={by} width={BAY_W} height={BAY_H} rx={0.8} />
                <rect className={`bay-led${power !== 'down' ? ' on' : ''}`} x={bx + BAY_W - 2.6} y={by + 1.4} width={1.4} height={1.4} />
              </g>
            )
          })}
          <circle className={`power-led ${power}`} cx={bays + 3} cy={FACE_H - 8} r={1.8}>
            <title>{power === 'down' ? 'not ready' : power === 'held' ? 'cordoned' : 'ready'}</title>
          </circle>
        </>}
        {onFront && (
          <g transform={`translate(${textX}, ${plain ? FACE_H / 2 + 5 : 16})`}>
            <FitText className="node-name" text={name} width={faceLen} title={title} min={NAME_MIN} />
          </g>
        )}
        {!plain && spec && (
          <g transform={`translate(${textX}, 30)`}>
            <FitText className="node-meta" text={spec} width={faceLen} min={0.6} />
          </g>
        )}
      </g>
      {!plain && led && <Motion layer="over"><g transform={faceMatrix('left', x, y + w, SLAB_H)}>{led(bays + 12, FACE_H - 8)}</g></Motion>}
      {!onFront && (
        <g transform={faceMatrix('top', x + 0.1, y + w + 0.8, 0)}>
          <FitText className="node-name" text={name} width={(w + 2) * 30} title={title} min={0.5} />
        </g>
      )}
      {!plain && side && (
        <g className="chassis-side" transform={faceMatrix('right', x + w, y + w, SLAB_H)}>{side(W)}</g>
      )}
    </>
  )
}

/** Text shrunk to fit `width`, then cut short with an ellipsis. */
export function FitText({ text, width, className, title, min = 0.6 }: { text: string; width: number; className: string; title?: string; min?: number }) {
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

/** A meter on a server's side: a label, a bar filled to `val` (0..1, or
 *  -1 unknown), and its percent. */
export function SideMeter({ W, y, name, val }: { W: number; y: number; name: string; val: number }) {
  const bx = 32, bw = W - bx - 34
  return (
    <g>
      <text x={8} y={y} className="node-bar-label">{name}</text>
      <rect x={bx} y={y - 6} width={bw} height={5} rx={1} className="loadbar-track" />
      {val >= 0 && <rect x={bx} y={y - 6} width={bw * Math.min(1, val)} height={5} rx={1} fill={`hsl(${val > 0.85 ? 350 : val > 0.65 ? 40 : 170} 100% 60%)`} className="loadbar" />}
      <text x={W - 8} y={y} className="node-bar-label" style={{ textAnchor: 'end' }}>{val >= 0 ? `${Math.round(val * 100)}%` : '—'}</text>
    </g>
  )
}
