import type { BackupTarget } from '../lib/api'
import { ago } from '../lib/model'
import { controllerLabel, describeSchedule, jobState, jobWhat, lastSuccess, stateHue, stateWord, worst, type Uplink } from '../lib/backups'
import { arcPath, IsoCloud, IsoSlab, LabelStack, Motion, P, wirePath } from './iso'

export interface StationPlace { t: BackupTarget; x: number; y: number; w: number; top: [number, number, number] }

/** A bucket at a provider, outside the plate: stacked disks on a pad, lit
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
        <IsoCloud x={cx} y={cy} hue={hue}>
          {/* a bucket */}
          <g fill="none" stroke="#fff" strokeOpacity={0.85} strokeWidth={1.3} strokeLinejoin="round">
            <ellipse cx={0} cy={-6} rx={7} ry={2.2} />
            <path d="M-7,-6 L-5,7 Q0,9.2 5,7 L7,-6" />
          </g>
        </IsoCloud>
        {[0, 1, 2].map(i => {
          const [lx, ly] = P(st.x + 0.55 + i * 0.4, st.y + st.w - 0.2, 0.3)
          return <circle key={i} cx={lx} cy={ly} r={1.5} className={`bk-led ${i === 0 && state !== 'ok' ? 'warn' : ''}`} style={{ animationDelay: `${i * 0.41}s` }} />
        })}
      </g>
      <LabelStack x={st.x} y={st.y + st.w} lines={[
        { text: `BACKUPS · ${st.t.provider.toUpperCase()}`, className: 'zone-label' },
        { text: `s3://${st.t.bucket}`, className: 'fwd-label' },
        ...(st.t.error ? [{ text: st.t.error, className: 'fwd-label warn' }] : []),
        ...links.map(l => {
          const last = lastSuccess(l.jobs)
          return {
            key: l.key, className: `fwd-label ${l.state === 'failing' ? 'warn' : l.state === 'ok' ? '' : 'late'}`,
            text: `${l.controller === 'cronjob' ? l.jobs[0].name : controllerLabel(l.controller)} · ${count(l)}${last ? ` · ${ago(last, now)} ago` : ''}${l.state !== 'ok' ? ` · ${stateWord(l.state)}` : ''}`,
          }
        }),
      ]} />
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
export function BackupLink({ from, to, state, active, feed, lift = 1.2, hue: ownHue, className = '', wire }: {
  from: [number, number, number]; to: [number, number, number]; state: ReturnType<typeof jobState>; active?: boolean; feed?: boolean; lift?: number
  /** A color of its own while it's fine (a provider's). */
  hue?: number; className?: string; wire?: 'x' | 'y'
}) {
  const b = P(...to)
  const d = wire ? wirePath(from, to, wire) : arcPath(from, to, lift)
  const hue = state === 'ok' && ownHue !== undefined ? ownHue : stateHue(state)
  return (
    <g className={`bk-link ${feed ? 'feed' : 'up'} ${active ? 'active' : ''} bk-${state} ${wire ? 'wire' : ''} ${className}`}>
      {state === 'failing'
        ? <path d={d} fill="none" stroke={`hsl(${hue} 90% 70%)`} strokeLinejoin="round" className="bk-flow" />
        : <Motion><g className={`bk-motion ${feed ? 'feed' : 'up'} ${active ? 'active' : ''} bk-${state} ${wire ? 'wire' : ''}`}><path d={d} fill="none" stroke={`hsl(${hue} 90% 70%)`} strokeLinejoin="round" className="bk-flow" /></g></Motion>}
      {(active || !wire) && <circle cx={b[0]} cy={b[1]} r={active ? 2.6 : 1.8} fill={`hsl(${hue} 100% 78%)`} />}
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
