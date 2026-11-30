import { useState } from 'react'
import type { Sample, Snapshot } from '../lib/api'
import { ago, fmtBytes, type StagedApp, type Unit } from '../lib/model'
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
}

export function Grid({ snap, units, staged, history, focus, onSelect, onOpenStaged }: Props) {
  const [filter, setFilter] = useState<Filter>('all')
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
  const attention = units.filter(u => u.health === 'degraded' || u.health === 'progressing')
  const tenants = units.filter(u => u.kind === 'tenant')
  const prs = new Set(staged.map(s => s.proposal.number)).size

  return (
    <div className="grid-view">
      <ClusterScene snap={snap} units={units} staged={staged} focus={focus} filter={filter} onSelect={onSelect}
        onSelectStaged={() => onOpenStaged()} />

      <div className="hud hud-left">
        <Panel className="hud-cluster">
          <div className="eyebrow">CLUSTER</div>
          <div className="cluster-name">{snap.cluster.domain || 'balsa'}</div>
          <div className="cluster-sub mono">{snap.cluster.version} · {nodes.length} nodes · {nodes.filter(n => n.ready).length} ready</div>
          {nodes.some(n => n.unschedulable) && (
            <div className="cluster-sub mono warn-text">{nodes.filter(n => n.unschedulable).length} cordoned: {nodes.filter(n => n.unschedulable).map(n => n.name).join(', ')}</div>
          )}
          <div className="gauges">
            <Gauge value={cap && cpuKnown ? used / cap : null} label="CPU" sub={`${cpuKnown ? (used / 1000).toFixed(1) : '?'} / ${Math.round(cap / 1000)} cores`} />
            <Gauge value={mcap && memKnown ? mused / mcap : null} label="MEMORY" sub={`${memKnown ? fmtBytes(mused) : '?'} / ${fmtBytes(mcap)}`} />
          </div>
          <div className="spark-row"><span>cpu</span><Sparkline data={history} k="cpu" w={196} h={30} /></div>
          <div className="spark-row"><span>mem</span><Sparkline data={history} k="mem" w={196} h={30} hue={300} /></div>
          <div className="counters">
            <div><b>{running}</b><span>/{pods.length} pods</span></div>
            <div><b>{healthy}</b><span>/{apps.length} apps synced</span></div>
            <div><b>{tenants.length}</b><span>tenant apps</span></div>
          </div>
        </Panel>

        <Panel className="hud-filter">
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
          </div>
          <div className="legend-hint">tower height · memory · drag to pan · scroll to zoom</div>
        </Panel>
      </div>

      <div className="hud hud-right">
        {attention.length > 0 && (
          <Panel tone="bad" title={<><IconWarn width={14} /> NEEDS ATTENTION</>}>
            {attention.map(u => (
              <button key={u.id} className="attn" onClick={() => onSelect(u.id)}>
                <Dot health={u.health} />
                <b>{u.label}</b>
                <span>{u.apps.find(a => a.message)?.message ?? u.pods.find(p => p.reason)?.reason ?? u.health}</span>
              </button>
            ))}
          </Panel>
        )}
        {prs > 0 && (
          <Panel tone="holo" title="STAGED CHANGES">
            <button className="staged-chip" onClick={onOpenStaged}>
              <span className="holo-text big">{prs}</span>
              <span>pull request{prs > 1 ? 's' : ''} waiting to merge<br /><em>{staged.map(s => (s.deleting ? '−' : s.isNew ? '+' : '~') + s.name).join('  ')}</em></span>
            </button>
          </Panel>
        )}
        <Panel title="TENANT APPS" className="hud-tenants">
          {tenants.map(u => (
            <button key={u.id} className={`tenant-row ${focus === u.id ? 'on' : ''}`} onClick={() => onSelect(u.id)} style={{ '--hue': u.hue } as React.CSSProperties}>
              <i className="swatch" />
              <b>{u.label}</b>
              <span className="mono">{u.ingresses[0]?.hosts?.[0]?.split('.')[0] ?? u.services.find(s => s.type === 'LoadBalancer')?.addresses?.[0] ?? ''}</span>
              <Dot health={u.health} />
            </button>
          ))}
          {tenants.length === 0 && <div className="dim small">None yet. Forge one.</div>}
        </Panel>
        <Panel title="SIGNALS" className="hud-events">
          <div className="events">
            {(snap.events ?? []).slice(0, 9).map((e, i) => (
              <div key={i} className={`ev ${e.type === 'Warning' ? 'warn' : ''}`}>
                <span className="ev-t mono">{ago(e.time)}</span>
                <div><b>{e.reason}</b> <span className="dim">{e.object}</span><div className="ev-m">{e.message}</div></div>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  )
}
