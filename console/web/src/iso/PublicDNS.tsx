import type { ReactNode } from 'react'
import type { Rec } from '../lib/records'
import { P, T } from './iso'

// DNS: the records the cluster keeps, each column a signpost. A column is a
// record and every CNAME that ends at it (the CNAMEs stacked above it, wired
// to what they name), or several records that go to the same place. Where
// it stands says who can use it: records the internet reaches the router by
// (and names somewhere else) stand behind the router, on pads linked down to
// the internet; records for a LoadBalancer's LAN address stand on that gate,
// inside the network, since only the LAN can follow them.

// Unscaled pixels; drawn at the sites' scale.
export const REC_H = 13, REC_GAP = 4, REC_STEM = 12, REC_SPINE = 9, REC_COL_GAP = 18
const CHAR = 5.4, BADGE_CHAR = 4.4, AWAY_CHAR = 4.6

export type ColumnTo = { kind: 'wan' } | { kind: 'gate'; gate: string /* namespace/name */ } | { kind: 'away' }

export interface RecColumn {
  key: string
  recs: Rec[] // bottom first: what the others end at, then the CNAMEs
  to: ColumnTo
  w: number // unscaled px: the column's chips, wires and arrows
}

/** A record's name as shown: without the cluster's domain. */
export const recName = (name: string, domain?: string) =>
  domain && name.endsWith('.' + domain) ? name.slice(0, -domain.length - 1) : name

const badgeW = (type: string) => type.length * BADGE_CHAR + 6
export const chipW = (x: Rec, domain?: string) => recName(x.r.name, domain).length * CHAR + badgeW(x.r.type) + 12
const awayText = (x: Rec) => (x.goes.kind === 'away' ? '→ ' + x.goes.to : '')

/** The records in columns: each record some CNAMEs end at gets its own,
 *  the CNAMEs above it; the rest share one per place they go (the
 *  internet, a gate, away). */
export function recordColumns(recs: Rec[], domain?: string): RecColumn[] {
  const deps = new Map<string, Rec[]>()
  for (const x of recs) if (x.root !== x.r.name) deps.set(x.root, [...(deps.get(x.root) ?? []), x])
  const cols = new Map<string, RecColumn>()
  const toOf = (x: Rec): ColumnTo => x.goes.kind === 'wan' ? { kind: 'wan' }
    : x.goes.kind === 'gate' ? { kind: 'gate', gate: x.goes.service.namespace + '/' + x.goes.service.name } : { kind: 'away' }
  for (const x of recs.filter(x => x.root === x.r.name)) {
    const to = toOf(x)
    const key = deps.has(x.r.name) ? 'r:' + x.r.name : to.kind === 'gate' ? 'g:' + to.gate : to.kind
    const c = cols.get(key) ?? { key, recs: [], to, w: 0 }
    c.recs.push(x)
    cols.set(key, c)
  }
  // CNAMEs above what they end at: the nearest first, then by name.
  const depth = (x: Rec) => { let d = 0, at = x; while (at.goes.kind === 'record' && d < 20) { const to = at.goes.to; at = recs.find(y => y.r.name === to) ?? at; d++ } return d }
  for (const c of cols.values()) {
    if (!c.key.startsWith('r:')) continue
    const ds = (deps.get(c.key.slice(2)) ?? []).sort((a, b) => depth(a) - depth(b) || a.r.name.localeCompare(b.r.name))
    c.recs.push(...ds)
  }
  for (const c of cols.values()) {
    c.w = Math.max(...c.recs.map(x => chipW(x, domain) + (awayText(x) ? awayText(x).length * AWAY_CHAR + 10 : 0))) + REC_SPINE
  }
  return [...cols.values()]
}

/** Columns side by side, left to right as they come: each one's center, in
 *  unscaled px from the first one's. `centerOn`: that column at 0. */
export function columnOffsets(cols: RecColumn[], centerOn = -1): number[] {
  const out: number[] = []
  let x = 0
  cols.forEach((c, i) => { if (i) x += cols[i - 1].w / 2 + REC_COL_GAP + c.w / 2; out.push(x) })
  if (!out.length) return out
  const mid = centerOn >= 0 ? out[centerOn] : (out[0] + out[out.length - 1]) / 2
  return out.map(v => v - mid)
}

/** The height of a column, unscaled: stem (or lift) and chips. */
export const columnH = (c: RecColumn, lift = REC_STEM) => lift + c.recs.length * (REC_H + REC_GAP)

/** One column: its pad, its stem, and its chips, bottom up, the CNAMEs
 *  wired down their left side to what they name. */
export function RecordColumnView({ c, at, lift, title, scale, domain, lit, dimmed, onHover, onLeave, onClick }: {
  c: RecColumn; at: [number, number] | [number, number, number]; scale: number; domain?: string
  /** Standing on something (a gate): its chips start this far (unscaled
   *  px) above `at`, with no pad or stem. */
  lift?: number
  /** A heading over the top chip, and a line under it. */
  title?: [string, string]
  lit: (x: Rec) => boolean; dimmed: (x: Rec) => boolean
  onHover: (e: React.PointerEvent, x: Rec) => void; onLeave: () => void; onClick: (x: Rec) => void
}) {
  const [px, py] = P(at[0], at[1], at[2] ?? 0)
  const left = -c.w / 2 + REC_SPINE
  const base = lift ?? REC_STEM
  const rowY = (i: number) => -base - i * (REC_H + REC_GAP) // a chip's bottom
  const row = new Map(c.recs.map((x, i) => [x.r.name, i]))
  const rx = 0.3 * T * Math.SQRT2 * Math.cos(Math.PI / 6), ry = 0.3 * T * Math.SQRT2 * 0.5
  const wires: ReactNode[] = []
  c.recs.forEach((x, i) => {
    if (x.goes.kind !== 'record') return
    const j = row.get(x.goes.to)
    if (j === undefined) return
    const y0 = rowY(i) - REC_H / 2, y1 = rowY(j) - REC_H / 2, sx = left - 5
    const on = lit(x)
    wires.push(<path key={x.key} d={`M${left},${y0} H${sx} V${y1} H${left - 1}`} className={`rec-wire${on ? ' on' : ''}${dimmed(x) ? ' dim' : ''}`} />)
    wires.push(<path key={x.key + '>'} d={`M${left - 4},${y1 - 2} L${left - 1},${y1} L${left - 4},${y1 + 2}`} className={`rec-wire head${on ? ' on' : ''}${dimmed(x) ? ' dim' : ''}`} />)
  })
  const any = c.recs.some(lit)
  // The title, left of the chips, level with the top one; outside the
  // scaled group, so it reads like the scene's other labels.
  const tx = px + (left - 10) * scale, ty = py + (rowY(c.recs.length - 1) - REC_H) * scale
  return (
    <g className={`rec-col to-${c.to.kind}`}>
      {title && (
        <g className="label-stack rec-title">
          <text x={tx} y={ty + 8} textAnchor="end" className="zone-label">{title[0]}</text>
          <text x={tx} y={ty + 21} textAnchor="end" className="lb-sub start">{title[1]}</text>
        </g>
      )}
      {lift === undefined && <ellipse cx={px} cy={py} rx={rx} ry={ry} className={`rec-pad${any ? ' on' : ''}`} />}
      <g transform={`translate(${px.toFixed(1)},${py.toFixed(1)}) scale(${scale.toFixed(3)})`}>
        {lift === undefined && <line x1={0} y1={0} x2={0} y2={-REC_STEM} className="rec-stem" />}

        {wires}
        {c.recs.map((x, i) => {
          const w = chipW(x, domain), y = rowY(i) - REC_H, bw = badgeW(x.r.type)
          const kind = x.goes.kind === 'record' ? 'cname' : x.goes.kind
          const away = awayText(x)
          return (
            <g key={x.key} data-record={x.r.name} data-type={x.r.type}
              className={`rec ${kind}${x.r.synced ? '' : ' unsynced'}${lit(x) ? ' on' : ''}${dimmed(x) ? ' dim' : ''}`}
              onPointerEnter={e => onHover(e, x)} onPointerMove={e => onHover(e, x)} onPointerLeave={onLeave}
              onClick={e => { e.stopPropagation(); onClick(x) }}>
              <rect x={left} y={y} width={w} height={REC_H} rx={2} className="rec-plate" />
              <rect x={left + 2} y={y + 2} width={bw} height={REC_H - 4} rx={1.5} className="rec-badge" />
              <text x={left + 2 + bw / 2} y={y + REC_H / 2 + 2.4} className="rec-type">{x.r.type}</text>
              <text x={left + bw + 7} y={y + REC_H / 2 + 3.2} className="rec-text">{recName(x.r.name, domain)}</text>
              {away && (
                <g className="rec-away">
                  <path d={`M${left + w + 2},${y + REC_H / 2} h7 m-3,-2.5 l3,2.5 l-3,2.5`} />
                  <text x={left + w + 12} y={y + REC_H / 2 + 2.8}>{x.goes.kind === 'away' ? x.goes.to : ''}</text>
                </g>
              )}
            </g>
          )
        })}
      </g>
    </g>
  )
}
