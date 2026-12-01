import { useEffect, useState, type ReactNode } from 'react'
import type { Sample, Snapshot } from '../lib/api'
import { ago, fmtBytes, issues, type StagedApp, type Unit } from '../lib/model'
import { ClusterScene, type Filter } from '../iso/ClusterScene'
import { Dot, Gauge, Panel, Sparkline } from '../ui/hud'
import { IconWarn } from '../ui/icons'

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

export function Grid({ snap, units, staged, history, focus, onSelect, onOpenStaged, onOpenRouter, onOpenBackups, onOpenProviders }: Props) {
  const [filter, setFilter] = useState<Filter>('all')
  const [sheet, setSheet] = useState(false)
  const narrow = useNarrow()
  const nodes = snap.nodes ?? []
  const cap = nodes.reduce((a, n) => a + n.cpu.capacity, 0)
  const used = nodes.reduce((a, n) => a + Math.max(0, n.cpu.used), 0)
  const mcap = nodes.reduce((a, n) => a + n.memory.capacity, 0)
  const mused = nodes.reduce((a, n) => a + Math.max(0, n.memory.used), 0)
  const cpuKnown = nodes.some(n => n.cpu.used >= 0), memKnown = nodes.some(n => n.memory.used >= 0)
  const pods = units.flatMap(u => u.pods)
  const running = pods.filter(p => p.status === 'running').length
  const apps = (snap.apps ?? []).filter(a => a.kind !== 'root')
  const healthy = apps.filter(a => a.health === 'Healthy' && a.sync === 'Synced').length
  const { list: attention, busy } = issues(units, Date.parse(snap.time), snap.backups, snap.providers)
  const tenants = units.filter(u => u.kind === 'tenant')
  const prs = new Set(staged.map(s => s.proposal.number)).size
  const cordoned = nodes.filter(n => n.unschedulable)
  const select = (id: string | null) => { onSelect(id); if (narrow) setSheet(false) }

  const cluster = (
    <Panel className="hud-cluster" key="cluster">
      <div className="eyebrow">CLUSTER</div>
      <div className="cluster-name">{snap.cluster.domain || 'balsa'}</div>
      <div className="cluster-sub mono">{snap.cluster.version} · {nodes.length} nodes · {nodes.filter(n => n.ready).length} ready</div>
      {cordoned.length > 0 && <div className="cluster-sub mono warn-text">{cordoned.length} cordoned: {cordoned.map(n => n.name).join(', ')}</div>}
      <div className="gauges">
        <Gauge value={cap && cpuKnown ? used / cap : null} label="CPU" sub={`${cpuKnown ? (used / 1000).toFixed(1) : '?'} / ${Math.round(cap / 1000)} cores`} />
        <Gauge value={mcap && memKnown ? mused / mcap : null} label="MEMORY" sub={`${memKnown ? fmtBytes(mused) : '?'} / ${fmtBytes(mcap)}`} />
      </div>
      <div className="spark-row"><span>cpu</span><Sparkline data={history} k="cpu" w={196} h={30} /></div>
      <div className="spark-row"><span>mem</span><Sparkline data={history} k="mem" w={196} h={30} hue={300} /></div>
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
          <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'tenant' ? 'tenants' : f}</button>
        ))}
      </div>
      <div className="legend">
        <span><i className="lg st-bg-running" />running</span>
        <span><i className="lg st-bg-starting" />starting</span>
        <span><i className="lg st-bg-crash" />failing</span>
        <span><i className="lg holo" />staged</span>
        <span><i className="lg cage" />memory limit</span>
        <span><i className="lg cpu" />cpu of limit</span>
      </div>
      <div className="legend-hint">height · memory, bands · containers, dots · requests</div>
    </Panel>
  )
  const attn = (attention.length > 0 || busy.length > 0) && (
    <Panel key="attn" tone={attention.length ? 'bad' : undefined} title={attention.length ? <><IconWarn width={14} /> NEEDS ATTENTION</> : 'ROLLING OUT'}>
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
    <Panel key="staged" tone="holo" title="STAGED CHANGES">
      <button className="staged-chip" onClick={onOpenStaged}>
        <span className="holo-text big">{prs}</span>
        <span>pull request{prs > 1 ? 's' : ''} waiting to merge<br /><em>{staged.map(s => (s.deleting ? '−' : s.isNew ? '+' : '~') + s.name).join('  ')}</em></span>
      </button>
    </Panel>
  )
  const tenantPanel = (
    <Panel key="tenants" title="TENANT APPS" className="hud-tenants">
      {tenants.map(u => (
        <button key={u.id} className={`tenant-row ${focus === u.id ? 'on' : ''}`} onClick={() => select(u.id)} style={{ '--hue': u.hue } as React.CSSProperties}>
          <i className="swatch" />
          <b>{u.label}</b>
          <span className="mono">{u.rps > 0 ? `${fmtRPS(u.rps)}/s · ` : ''}{u.ingresses[0]?.hosts?.[0]?.split('.')[0] ?? u.services.find(s => s.type === 'LoadBalancer')?.addresses?.[0] ?? ''}</span>
          <Dot health={u.health} />
        </button>
      ))}
      {tenants.length === 0 && <div className="dim small">None yet. Forge one.</div>}
    </Panel>
  )
  const events = (
    <Panel key="events" title="SIGNALS" className="hud-events">
      <div className="events">
        {(snap.events ?? []).slice(0, 9).map((e, i) => (
          <div key={i} className={`ev ${e.type === 'Warning' ? 'warn' : ''}`}>
            <span className="ev-t mono">{ago(e.time)}</span>
            <div><b>{e.reason}</b> <span className="dim">{e.object}</span><div className="ev-m">{e.message}</div></div>
          </div>
        ))}
      </div>
    </Panel>
  )

  return (
    <div className="grid-view">
      <ClusterScene snap={snap} units={units} staged={staged} focus={focus} filter={filter} onSelect={select}
        onSelectStaged={() => onOpenStaged()} onSelectRouter={onOpenRouter} onSelectBackups={onOpenBackups} onSelectProviders={onOpenProviders} />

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

function fmtRPS(r: number) {
  return r >= 100 ? Math.round(r).toString() : r >= 10 ? r.toFixed(0) : r.toFixed(1)
}
