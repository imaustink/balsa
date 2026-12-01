import type { BackupTarget } from '../lib/api'
import { ago } from '../lib/model'
import { controllerLabel, describeSchedule, jobState, jobWhat, lastSuccess, stateHue, stateWord, worst, type Uplink } from '../lib/backups'
import { IsoCylinder, IsoLabel, IsoSlab, P } from './iso'

export interface StationPlace { t: BackupTarget; x: number; y: number; w: number; top: [number, number, number] }

/** A bucket at a provider, out past the ring: stacked disks on a pad, lit
 *  by how its backups are doing, and a line per controller that writes to it. */
export function BackupStation({ st, links, now, onHover, onLeave, onClick }: {
  st: StationPlace; links: Uplink[]; now: number
  onHover: (e: React.PointerEvent) => void; onLeave: () => void; onClick: () => void
}) {
  const state = st.t.error ? 'failing' : worst(links.map(l => l.state))
  const hue = stateHue(state)
  const cx = st.x + st.w / 2, cy = st.y + st.w / 2
  return (
    <g className={`backup-station bk-${state}`}>
      <g className="backup-box" onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave}
        onClick={e => { e.stopPropagation(); onClick() }}>
        <IsoSlab x={st.x - 0.3} y={st.y - 0.3} z={0} w={st.w + 0.6} d={st.w + 0.6} h={0.5} hue={hue} />
        {[0, 1, 2].map(i => <IsoCylinder key={i} x={cx} y={cy} z={0.5 + i * 0.42} r={0.78} h={0.32} hue={hue} />)}
        {[0, 1, 2].map(i => {
          const [lx, ly] = P(cx + 0.2, cy + 0.78, 0.66 + i * 0.42)
          return <circle key={i} cx={lx} cy={ly} r={1.5} className={`bk-led ${i === 0 && state !== 'ok' ? 'warn' : ''}`} style={{ animationDelay: `${i * 0.41}s` }} />
        })}
      </g>
      <IsoLabel x={st.x} y={st.y + st.w} z={0} dx={-14} dy={18} anchor="end" className="zone-label">
        BACKUPS · {st.t.provider.toUpperCase()}
      </IsoLabel>
      <IsoLabel x={st.x} y={st.y + st.w} z={0} dx={-14} dy={31} anchor="end" className="fwd-label">s3://{st.t.bucket}</IsoLabel>
      {st.t.error && (
        <IsoLabel x={st.x} y={st.y + st.w} z={0} dx={-14} dy={44} anchor="end" className="fwd-label warn">{st.t.error}</IsoLabel>
      )}
      {links.map((l, i) => {
        const last = lastSuccess(l.jobs)
        return (
          <IsoLabel key={l.key} x={st.x} y={st.y + st.w} z={0} dx={-14} dy={(st.t.error ? 57 : 44) + i * 13} anchor="end"
            className={`fwd-label ${l.state === 'failing' ? 'warn' : l.state === 'ok' ? '' : 'late'}`}>
            {l.controller === 'cronjob' ? l.jobs[0].name : controllerLabel(l.controller)} · {count(l)}{last ? ` · ${ago(last, now)} ago` : ''}{l.state !== 'ok' ? ` · ${stateWord(l.state)}` : ''}
          </IsoLabel>
        )
      })}
    </g>
  )
}

function count(l: Uplink) {
  const n = l.jobs.length
  const kinds = new Set(l.jobs.map(j => j.kind))
  if (kinds.size === 1) {
    const k = l.jobs[0].kind
    if (k === 'database') return `${n} database${n === 1 ? '' : 's'}`
    if (k === 'volume') return `${n} volume${n === 1 ? '' : 's'}`
    if (k === 'snapshot') return describeSchedule(l.jobs[0].schedule ?? '')
  }
  return `${n} backups`
}

/** A link a backup travels along: dashes flowing toward the bucket. A feed
 *  (data to its controller) is fainter than an uplink (controller out). */
export function BackupLink({ from, to, state, active, feed, lift = 1.2 }: {
  from: [number, number, number]; to: [number, number, number]; state: ReturnType<typeof jobState>; active?: boolean; feed?: boolean; lift?: number
}) {
  const a = P(...from), b = P(...to)
  const mid = P((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, Math.max(from[2], to[2]) + lift)
  const d = `M${a[0].toFixed(1)},${a[1].toFixed(1)} Q${mid[0].toFixed(1)},${mid[1].toFixed(1)} ${b[0].toFixed(1)},${b[1].toFixed(1)}`
  const hue = stateHue(state)
  return (
    <g className={`bk-link ${feed ? 'feed' : 'up'} ${active ? 'active' : ''} bk-${state}`}>
      {active && <path d={d} fill="none" stroke={`hsl(${hue} 100% 60%)`} strokeWidth={5} opacity={0.16} />}
      <path d={d} fill="none" stroke={`hsl(${hue} 100% 70%)`} className="bk-flow" />
      <circle cx={b[0]} cy={b[1]} r={active ? 2.6 : 1.8} fill={`hsl(${hue} 100% 78%)`} />
    </g>
  )
}

export function BackupTip({ t, links, now }: { t: BackupTarget; links: Uplink[]; now: number }) {
  const jobs = links.flatMap(l => l.jobs)
  return (
    <>
      <div className="tt-title">BACKUPS · {t.provider}</div>
      <div className="tt-pod">s3://{t.bucket}{t.endpoint ? ` · ${t.endpoint.replace(/^https?:\/\//, '')}` : ''}</div>
      {t.error && <div className="tt-row"><span>error</span><b className="st-crash">{t.error}</b></div>}
      {jobs.slice(0, 10).map(j => {
        const s = jobState(j, now)
        return (
          <div key={j.controller + j.namespace + j.name} className="tt-row">
            <span>{jobWhat(j)}</span>
            <b className={s === 'failing' ? 'st-crash' : s === 'ok' ? '' : 'st-starting'}>
              {j.lastSuccess ? `${ago(j.lastSuccess, now)} ago` : stateWord(s)}{s !== 'ok' && j.lastSuccess ? ` · ${stateWord(s)}` : ''}
            </b>
          </div>
        )
      })}
      {jobs.length > 10 && <div className="tt-hint">and {jobs.length - 10} more</div>}
      <div className="tt-hint">through {[...new Set(links.map(l => controllerLabel(l.controller)))].join(', ')} · click for every backup</div>
    </>
  )
}
