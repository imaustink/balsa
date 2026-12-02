import { useState } from 'react'
import type { Snapshot } from '../lib/api'
import { fmtBytes, fmtCPU, type Unit } from '../lib/model'
import { siteChecks } from '../lib/network'
import { Dot, Pill, PodBar, SiteLight } from '../ui/hud'
import { IconPlus, IconSearch } from '../ui/icons'

export function Apps({ snap, units, onSelect, onNew }: { snap: Snapshot; units: Unit[]; onSelect: (id: string) => void; onNew: () => void }) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<'all' | 'tenant' | 'platform'>('all')
  const checks = siteChecks(snap)
  const shown = units.filter(u =>
    (kind === 'all' || (kind === 'tenant' ? u.kind === 'tenant' : u.kind !== 'tenant')) &&
    (!q || (u.label + ' ' + u.id + ' ' + u.ingresses.flatMap(i => i.hosts ?? []).join(' ')).toLowerCase().includes(q.toLowerCase())))
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Inventory · {units.length} namespaces · {(snap.apps ?? []).length} applications</div>
          <h1>Apps</h1>
        </div>
        <div className="page-tools">
          <div className="search"><IconSearch width={16} /><input placeholder="Filter by name or host" value={q} onChange={e => setQ(e.target.value)} /></div>
          <div className="seg small">
            {(['all', 'tenant', 'platform'] as const).map(k => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k === 'tenant' ? 'Tenants' : k === 'all' ? 'All' : 'Platform'}</button>)}
          </div>
          <button className="primary" onClick={onNew} disabled={!snap.cluster.repo.writable}><IconPlus width={15} /> New app</button>
        </div>
      </div>
      <div className="app-table">
        <div className="at-head">
          <span /><span>Name</span><span>Sync · health</span><span>Endpoints</span><span>Pods</span><span className="r">CPU</span><span className="r">Mem</span>
        </div>
        {shown.map((u, i) => {
          const a = u.apps.find(x => x.kind !== 'root') ?? u.apps[0]
          const lbs = u.services.filter(s => s.type === 'LoadBalancer')
          return (
            <button key={u.id} className="at-row" onClick={() => onSelect(u.id)} style={{ '--hue': u.hue, animationDelay: `${Math.min(i, 30) * 18}ms` } as React.CSSProperties}>
              <i className="swatch" />
              <span className="at-name">
                <b>{u.label}</b>
                <em>{u.kind === 'tenant' ? 'tenant' : u.kind}{u.label !== u.id ? ` · ns/${u.id}` : ''}{u.apps.length > 1 ? ` · ${u.apps.length} apps` : ''}</em>
              </span>
              <span className="at-status">
                <Dot health={u.health} />
                {a ? <><Pill tone={a.sync === 'Synced' ? 'ok' : 'warn'}>{a.sync}</Pill><Pill tone={a.health === 'Healthy' ? 'ok' : a.health === 'Degraded' ? 'bad' : 'warn'}>{a.health}</Pill></> : <span className="dim">unmanaged</span>}
              </span>
              <span className="at-ep">
                {u.ingresses.flatMap(x => x.hosts ?? []).slice(0, 2).map(h => <span key={h} className="mono">{h} <SiteLight check={checks.get(h)} /></span>)}
                {lbs.map(s => <span key={s.name} className="mono lbip">{s.addresses?.[0] ?? 'pending'} · {(s.ports ?? []).map(p => p.port).join(',')}</span>)}
              </span>
              <span><PodBar statuses={u.pods.map(p => p.status)} /></span>
              <span className="r mono">{fmtCPU(u.cpu)}</span>
              <span className="r mono">{fmtBytes(u.memory)}</span>
            </button>
          )
        })}
        {shown.length === 0 && <div className="empty">Nothing matches.</div>}
      </div>
    </div>
  )
}
