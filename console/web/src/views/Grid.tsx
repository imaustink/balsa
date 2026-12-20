import { useEffect, useState, type ReactNode } from 'react'
import type { Sample, Snapshot } from '../lib/api'
import { ago, fmtBytes, issues, type StagedApp, type Unit } from '../lib/model'
import { ClusterScene, type Filter } from '../iso/ClusterScene'
import { Dot, Gauge, Panel, Sparkline } from '../ui/hud'
import { IconWarn } from '../ui/icons'
import { dedicatedBy, summarizeUpdates, workloadNodes } from '../lib/nodes'
import { Topology } from './Topology'

type Mode = 'map' | 'rack' | 'trace'
const MODES: [Mode, string, string][] = [
  ['map', 'Map', 'The cluster, isometric'],
  ['rack', 'Rack', 'By node: each node a rack unit, its pods slotted in'],
  ['trace', 'Trace', 'By app: the way in, the app, its pods on their nodes'],
]
const MODE_KEY = 'balsa.grid.mode'

interface Props {
  snap: Snapshot
  units: Unit[]
  staged: StagedApp[]
  history: Sample[]
  focus: string | null
  onSelect: (id: string | null) => void
  onOpenStaged: () => void
  onOpenRouter: () => void
  onOpenBackups?: () => void
  onOpenProviders?: () => void
  onOpenNode?: (name: string) => void
  pickedNode?: string | null
}

/** True on a phone-sized screen, where the panels fold into a sheet. */
export function useNarrow(px = 760) {
  const q = `(max-width: ${px}px)`
  const [narrow, setNarrow] = useState(() => matchMedia(q).matches)
  useEffect(() => {
    const m = matchMedia(q)
    const on = () => setNarrow(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [q])
  return narrow
}

export function Grid({ snap, units, staged, history, focus, onSelect, onOpenStaged, onOpenRouter, onOpenBackups, onOpenProviders, onOpenNode, pickedNode }: Props) {
  const [filter, setFilter] = useState<Filter>('all')
  const [mode, setModeRaw] = useState<Mode>(() => {
    try { const m = localStorage.getItem(MODE_KEY); return MODES.some(([x]) => x === m) ? m as Mode : 'map' } catch { return 'map' }
  })
  const setMode = (m: Mode) => { setModeRaw(m); try { localStorage.setItem(MODE_KEY, m) } catch { /* private window */ } }
  const [sheet, setSheet] = useState(false)
  const narrow = useNarrow()
  const nodes = snap.nodes ?? []
  const { counted, left: dedicated } = workloadNodes(nodes)
  const cap = counted.reduce((a, n) => a + n.cpu.capacity, 0)
  const used = counted.reduce((a, n) => a + Math.max(0, n.cpu.used), 0)
  const mcap = counted.reduce((a, n) => a + n.memory.capacity, 0)
  const mused = counted.reduce((a, n) => a + Math.max(0, n.memory.used), 0)
  const cpuKnown = counted.some(n => n.cpu.used >= 0), memKnown = counted.some(n => n.memory.used >= 0)
  const pods = units.flatMap(u => u.pods)
  const running = pods.filter(p => p.status === 'running').length
  const apps = (snap.apps ?? []).filter(a => a.kind !== 'root')
  const healthy = apps.filter(a => a.health === 'Healthy' && a.sync === 'Synced').length
  const { list: attention, busy } = issues(units, Date.parse(snap.time), snap.backups, snap.providers)
  const tenants = units.filter(u => u.kind === 'tenant')
  const prs = new Set(staged.map(s => s.proposal.number)).size
  const cordoned = nodes.filter(n => n.unschedulable)
  const updates = summarizeUpdates(nodes)
  const select = (id: string | null) => { onSelect(id); if (narrow) setSheet(false) }

  const cluster = (
    <Panel className="hud-cluster" key="cluster">
      <div className="eyebrow">Cluster</div>
      <div className="cluster-name">{snap.cluster.domain || 'balsa'}</div>
      <div className="cluster-sub">{snap.cluster.version} · {readyLine(nodes.length, nodes.filter(n => n.ready).length)}</div>
      {cordoned.length > 0 && <div className="cluster-sub mono warn-text">{cordoned.length} cordoned: {cordoned.map(n => n.name).join(', ')}</div>}
      {updates.known > 0 && (
        <button className="cluster-sub mono updates-line" onClick={() => updates.first && onOpenNode?.(updates.first)}
          title={updates.lines.join('\n') || 'every node has had the latest upgrade runs'}>
          <i className={`dot t-${updates.tone}`} />
          {updates.lines.length ? updates.lines.join(' · ') : `${updates.current}/${updates.known} nodes up to date`}
        </button>
      )}
      <div className="gauges">
        <Gauge value={cap && cpuKnown ? used / cap : null} label="CPU" sub={`${cpuKnown ? (used / 1000).toFixed(1) : '?'} / ${Math.round(cap / 1000)} cores`} />
        <Gauge value={mcap && memKnown ? mused / mcap : null} label="Memory" sub={`${memKnown ? fmtBytes(mused) : '?'} / ${fmtBytes(mcap)}`} />
      </div>
      {dedicated.length > 0 && (
        <div className="cluster-sub mono" title={dedicated.map(n => `${n.name}: ${dedicatedBy(n)}`).join('\n') + '\nTainted to keep ordinary pods off, so their CPU and memory aren\'t counted.'}>
          not counted: {dedicated.map(n => n.name).join(', ')}
        </div>
      )}
      <div className="spark-row"><span>CPU</span><Sparkline data={history} k="cpu" w={196} h={30} /></div>
      <div className="spark-row"><span>Mem</span><Sparkline data={history} k="mem" w={196} h={30} hue={300} /></div>
      <div className="counters">
        <div><b>{running}</b><span>/{pods.length} pods</span></div>
        <div><b>{healthy}</b><span>/{apps.length} apps synced</span></div>
        <div><b>{snap.traffic ? fmtRPS(snap.traffic.rps) : tenants.length}</b><span>{snap.traffic ? 'req/s in' : 'tenant apps'}</span></div>
      </div>
    </Panel>
  )
  const legend = (
    <Panel className="hud-filter" key="filter">
      <div className="seg small">
        {(['all', 'tenant', 'platform'] as Filter[]).map(f => (
          <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'tenant' ? 'Tenants' : f === 'all' ? 'All' : 'Platform'}</button>
        ))}
      </div>
      <div className="legend">
        <span><i className="lg st-bg-running" />Running</span>
        <span><i className="lg st-bg-starting" />Starting</span>
        <span><i className="lg st-bg-crash" />Failing</span>
        <span><i className="lg holo" />Staged</span>
        <span><i className="lg cage" />Memory limit</span>
        <span><i className="lg cpu" />CPU of limit</span>
      </div>
      <div className="legend-hint">A pod's height is its memory. Its tile holds its other containers and volumes; moving dots are requests.</div>
    </Panel>
  )
  const attn = (attention.length > 0 || busy.length > 0) && (
    <Panel key="attn" tone={attention.length ? 'bad' : undefined} title={attention.length ? <><IconWarn width={14} /> Needs attention</> : 'Rolling out'}>
      {attention.map(i => (
        <button key={i.unit.id} className="attn" onClick={() => select(i.unit.id)} title={i.what}>
          <Dot health={i.level === 'bad' ? 'degraded' : 'progressing'} />
          <b>{i.unit.label}</b>
          <span>{i.what}</span>
        </button>
      ))}
      {busy.length > 0 && (
        <div className="busy">
          <Dot health="progressing" pulse />
          <span>{busy.length} rolling out: {busy.map(u => (
            <button key={u.id} className="link" onClick={() => select(u.id)}>{u.label}</button>
          )).reduce<ReactNode[]>((a, b, i) => (i ? [...a, ', ', b] : [b]), [])}</span>
        </div>
      )}
    </Panel>
  )
  const stagedPanel = prs > 0 && (
    <Panel key="staged" tone="holo" title="Staged changes">
      <button className="staged-chip" onClick={onOpenStaged}>
        <span className="holo-text big">{prs}</span>
        <span>pull request{prs > 1 ? 's' : ''} waiting to merge<br /><em>{staged.map(s => (s.deleting ? '−' : s.isNew ? '+' : '~') + s.name).join('  ')}</em></span>
      </button>
    </Panel>
  )
  const tenantPanel = <AppsPanel key="apps" units={units} focus={focus} filter={filter} onSelect={select} />
  const events = (
    <Panel key="events" title="Events" className="hud-events">
      {/* scrolls on its own; the panels above it stay put */}
      <div className="events">
        {(snap.events ?? []).map((e, i) => (
          <div key={i} className={`ev ${e.type === 'Warning' ? 'warn' : ''}`}>
            <span className="ev-t mono">{ago(e.time)}</span>
            <div>
              <div className="ev-h" title={`${e.reason} ${e.namespace ? e.namespace + '/' : ''}${e.object}`}><b>{e.reason}</b> <span className="dim">{e.object}</span></div>
              <div className="ev-m" title={e.message}>{e.message}</div>
            </div>
          </div>
        ))}
        {(snap.events ?? []).length === 0 && <div className="dim small">Nothing lately.</div>}
      </div>
    </Panel>
  )

  return (
    <div className={`grid-view mode-${mode}`}>
      {mode === 'map'
        ? <ClusterScene snap={snap} units={units} staged={staged} focus={focus} filter={filter} onSelect={select}
          onSelectStaged={() => onOpenStaged()} onSelectRouter={onOpenRouter} onSelectBackups={onOpenBackups} onSelectProviders={onOpenProviders}
          onSelectNode={onOpenNode} pickedNode={pickedNode} />
        : <Topology snap={snap} units={units} focus={focus} filter={filter} by={mode === 'rack' ? 'node' : 'app'}
          onSelect={select} onOpenNode={onOpenNode} pickedNode={pickedNode} />}

      {/* the same cluster, three ways: the map, the rack (by node), the trace (by app) */}
      <div className="seg small mode-switch" role="tablist" aria-label="View">
        {MODES.map(([m, label, hint]) => (
          <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} title={hint} onClick={() => setMode(m)}>{label}</button>
        ))}
      </div>

      {narrow ? (
        <>
          {/* one line on top; the panels in a sheet when asked for */}
          <button className={`mini-hud ${sheet ? 'on' : ''}`} onClick={() => setSheet(s => !s)}>
            <b>{snap.cluster.domain || 'balsa'}</b>
            <span className="mono">cpu {cap && cpuKnown ? Math.round((used / cap) * 100) : '—'}% · mem {mcap && memKnown ? Math.round((mused / mcap) * 100) : '—'}%</span>
            {attention.length > 0 && <em className="bad"><IconWarn width={12} /> {attention.length}</em>}
            {prs > 0 && <em className="holo">{prs} PR</em>}
            <i className="chev">{sheet ? '▴' : '▾'}</i>
          </button>
          {sheet && (
            <div className="sheet" onClick={e => e.stopPropagation()}>
              {attn}{stagedPanel}{cluster}{tenantPanel}{legend}{events}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="hud hud-left">{cluster}{legend}</div>
          <div className="hud hud-right">{attn}{stagedPanel}{tenantPanel}{events}</div>
        </>
      )}
    </div>
  )
}

type Tab = 'tenant' | 'platform'
/** Past this many, a list scrolls and offers a search. */
const LONG = 9
const sick = (u: Unit) => u.health === 'degraded'

/** The apps, one kind at a time: tenants, or the platform under them.
 *  Picking a kind in the scene's filter shows that kind here too; picking
 *  one here doesn't dim the scene. */
export function AppsPanel({ units, focus, filter, onSelect }: { units: Unit[]; focus: string | null; filter: Filter; onSelect: (id: string) => void }) {
  const focused = units.find(u => u.id === focus)
  const [tab, setTab] = useState<Tab>(filter !== 'all' ? filter : focused && focused.kind !== 'tenant' ? 'platform' : 'tenant')
  const [q, setQ] = useState('')
  useEffect(() => { if (filter !== 'all') setTab(filter) }, [filter])
  // Something picked in the scene shows up in its list.
  useEffect(() => { if (focused) setTab(focused.kind === 'tenant' ? 'tenant' : 'platform') }, [focused?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setQ(''), [tab])

  const lists: Record<Tab, Unit[]> = {
    tenant: units.filter(u => u.kind === 'tenant'),
    platform: units.filter(u => u.kind !== 'tenant').sort((a, b) => a.label.localeCompare(b.label)),
  }
  const all = lists[tab]
  const needle = q.trim().toLowerCase()
  const shown = needle ? all.filter(u => u.label.toLowerCase().includes(needle) || u.component?.toLowerCase().includes(needle)) : all
  const tabs = (
    <div className="seg small apps-tabs" role="tablist">
      {(['tenant', 'platform'] as Tab[]).map(t => (
        <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
          {t === 'tenant' ? 'Tenants' : 'Platform'} <span className="n">{lists[t].length}</span>
          {tab !== t && lists[t].some(sick) && <i className="tab-alert" title="something here needs attention" />}
        </button>
      ))}
    </div>
  )
  return (
    <Panel title="Apps" right={tabs} className="hud-tenants">
      {all.length > LONG && (
        <input className="apps-search" type="search" placeholder={`Filter ${all.length} ${tab === 'tenant' ? 'tenants' : 'platform apps'}`}
          value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ('') } }} />
      )}
      <div className={`apps-list ${all.length > LONG ? 'long' : ''}`}>
        {shown.map(u => (
          <button key={u.id} className={`tenant-row ${focus === u.id ? 'on' : ''} ${u.kind === 'system' ? 'system' : ''}`} onClick={() => onSelect(u.id)} style={{ '--hue': u.hue } as React.CSSProperties}>
            <i className="swatch" />
            <b>{u.label}</b>
            <span className="mono">{u.rps > 0 ? `${fmtRPS(u.rps)}/s · ` : ''}{u.ingresses[0]?.hosts?.[0]?.split('.')[0] ?? u.services.find(s => s.type === 'LoadBalancer')?.addresses?.[0] ?? ''}</span>
            <Dot health={u.health} />
          </button>
        ))}
        {all.length === 0 && <div className="dim small">{tab === 'tenant' ? 'None yet. Forge one.' : 'None found.'}</div>}
        {all.length > 0 && shown.length === 0 && <div className="dim small">Nothing matches “{q}”.</div>}
      </div>
    </Panel>
  )
}

/** "10 nodes, all ready" or "8 of 10 nodes ready". */
function readyLine(total: number, ready: number) {
  return ready === total ? `${total} node${total === 1 ? '' : 's'}, all ready` : `${ready} of ${total} nodes ready`
}

function fmtRPS(r: number) {
  return r >= 100 ? Math.round(r).toString() : r >= 10 ? r.toFixed(0) : r.toFixed(1)
}
