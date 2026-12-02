import { useMemo, useState } from 'react'
import type { Pod, Snapshot } from '../lib/api'
import { fmtBytes, fmtCPU, type Unit } from '../lib/model'
import { newestKernels, nodeUpdate, toneHue } from '../lib/nodes'
import type { Filter } from '../iso/ClusterScene'
import { siteChecks } from '../lib/network'
import { chainDown, classifyRecords, goesLabel, type Rec } from '../lib/records'
import { recName } from '../iso/PublicDNS'
import { Dot, SiteLight } from '../ui/hud'

export type ListBy = 'node' | 'app'

interface Props {
  snap: Snapshot
  units: Unit[]
  focus: string | null
  filter: Filter
  by: ListBy
  onSelect: (unitId: string | null) => void
  onOpenNode?: (name: string) => void
  pickedNode?: string | null
}

const inFilter = (u: Unit, f: Filter) => f === 'all' || (f === 'tenant' ? u.kind === 'tenant' : u.kind !== 'tenant')

/** The grid's topology, as lists: the cluster as a rack, a unit per node
 *  with its pods slotted in, or each app traced from the way traffic comes
 *  in to the nodes its pods run on. Hover lights an app everywhere it
 *  appears; a click opens it (or the node). */
export function Topology({ snap, units, focus, filter, by, onSelect, onOpenNode, pickedNode }: Props) {
  const [hot, setHot] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const lit = hot ?? focus
  const byPod = useMemo(() => {
    const m = new Map<string, Unit>()
    for (const u of units) for (const p of u.pods) m.set(p.namespace + '/' + p.name, u)
    // A pod no app counts (a finished Job's) still belongs to its namespace's.
    const byNs = new Map(units.map(u => [u.id, u]))
    for (const p of snap.pods ?? []) if (!m.has(p.namespace + '/' + p.name) && byNs.has(p.namespace)) m.set(p.namespace + '/' + p.name, byNs.get(p.namespace)!)
    return m
  }, [units, snap.pods])
  const needle = q.trim().toLowerCase()
  const match = (u: Unit) => inFilter(u, filter) && (!needle || u.label.toLowerCase().includes(needle) || u.id.includes(needle) ||
    u.ingresses.some(i => i.hosts?.some(h => h.includes(needle))) || u.services.some(s => s.addresses?.some(a => a.includes(needle))))

  return (
    <div className="topo" onClick={() => onSelect(null)}>
      <div className="topo-tools" onClick={e => e.stopPropagation()}>
        <input type="search" className="apps-search" placeholder="Search apps, hosts, addresses"
          value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ('') } }} />
      </div>
      {by === 'node'
        ? <Rack snap={snap} byPod={byPod} lit={lit} match={match} needle={needle} onHot={setHot} onSelect={onSelect} onOpenNode={onOpenNode} pickedNode={pickedNode} />
        : <Flows snap={snap} units={units.filter(match)} lit={lit} onHot={setHot} onSelect={onSelect} onOpenNode={onOpenNode} />}
    </div>
  )
}

interface RackProps {
  snap: Snapshot
  byPod: Map<string, Unit>
  lit: string | null
  match: (u: Unit) => boolean
  needle: string
  onHot: (id: string | null) => void
  onSelect: (id: string | null) => void
  onOpenNode?: (name: string) => void
  pickedNode?: string | null
}

/** The rack: a unit per node, its bezel (update light, name, what it
 *  runs), a bay of pods sized by memory, and its load. */
function Rack({ snap, byPod, lit, match, needle, onHot, onSelect, onOpenNode, pickedNode }: RackProps) {
  const nodes = snap.nodes ?? []
  const newest = useMemo(() => newestKernels(nodes), [nodes])
  const pods = snap.pods ?? []
  const vols = new Map((snap.volumes ?? []).map(v => [v.namespace + '/' + v.name, v]))
  // The biggest pod sets the scale: a module's width is its memory's share.
  const maxMem = Math.max(1, ...pods.map(p => p.memory))
  return (
    <div className="rack">
      <i className="rail l" /><i className="rail r" />
      {nodes.map((n, i) => {
        const up = nodeUpdate(n, newest)
        const mine = pods.filter(p => p.node === n.name)
        const work = mine.filter(p => !p.perNode), agents = mine.filter(p => p.perNode)
        const state = !n.ready ? 'down' : n.unschedulable ? 'cordoned' : 'up'
        return (
          <div key={n.name} className={`ru ${state}${pickedNode === n.name ? ' picked' : ''}`}>
            <span className="u-num">{String(i + 1).padStart(2, '0')}</span>
            <button className="bezel" onClick={e => { e.stopPropagation(); onOpenNode?.(n.name) }} title={`${n.name}: open\n${up.detail.join('\n')}`}>
              <i className={`led t-${up.tone}`} style={{ '--hue': toneHue[up.tone] } as React.CSSProperties} />
              <span className="ru-name">{n.name}</span>
              <span className="ru-meta">{up.os} · {n.arch}{n.roles?.includes('control-plane') ? ' · control plane' : ''}</span>
              <span className="ru-meta dim">{n.ip} · {up.label}{state !== 'up' ? ` · ${state === 'down' ? 'not ready' : 'cordoned'}` : ''}</span>
            </button>
            <div className="bay">
              {work.map(p => <Module key={p.namespace + p.name} p={p} u={byPod.get(p.namespace + '/' + p.name)} maxMem={maxMem}
                lit={lit} match={match} needle={needle} onHot={onHot} onSelect={onSelect}
                vols={(p.volumes ?? []).map(v => vols.get(p.namespace + '/' + v)?.size ?? '')} />)}
              {work.length === 0 && <span className="bay-empty">{state === 'cordoned' ? 'drained' : 'no workloads'}</span>}
              {agents.length > 0 && (
                <span className="agents" title={`per-node pods (left behind by a drain):\n${agents.map(a => `${a.namespace}/${a.name}`).join('\n')}`}>
                  {agents.map(a => <i key={a.namespace + a.name} className={`agent s-${a.status}`} />)}
                </span>
              )}
            </div>
            <div className="ru-load">
              <Load label="CPU" used={n.cpu.used} cap={n.cpu.capacity} text={fmtCPU(n.cpu.capacity)} />
              <Load label="Mem" used={n.memory.used} cap={n.memory.capacity} text={fmtBytes(n.memory.capacity)} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Load({ label, used, cap, text }: { label: string; used: number; cap: number; text: string }) {
  const f = used >= 0 && cap ? Math.min(1, used / cap) : -1
  return (
    <div className="load" title={`${label}: ${f < 0 ? 'unknown' : Math.round(f * 100) + '%'} of ${text}`}>
      <span>{label}</span>
      <i><b style={{ width: `${Math.max(0, f) * 100}%`, '--hue': f > 0.85 ? 352 : f > 0.65 ? 40 : 170 } as React.CSSProperties} /></i>
      <em>{f < 0 ? '—' : Math.round(f * 100) + '%'}</em>
    </div>
  )
}

/** A pod in its bay: as wide as its memory, its app's color, a stripe for
 *  its state, a notch per container, a drum per volume. */
function Module({ p, u, maxMem, lit, match, needle, vols, onHot, onSelect }: {
  p: Pod; u?: Unit; maxMem: number; lit: string | null; match: (u: Unit) => boolean; needle: string; vols: string[]
  onHot: (id: string | null) => void; onSelect: (id: string | null) => void
}) {
  // As wide as its memory, but never narrower than its name: a label you
  // can't read tells you nothing. (11px mono is about 6.6px a character.)
  const name = u?.label ?? p.app
  const w = Math.min(180, Math.max(name.length * 6.6 + 20, 32 + Math.sqrt(Math.max(0, p.memory) / maxMem) * 88))
  const off = u ? !match(u) : !!needle
  const dim = off || (lit !== null && u?.id !== lit)
  const cs = p.containers ?? []
  return (
    <button className={`mod s-${p.status}${dim ? ' dim' : ''}${u && u.id === lit ? ' lit' : ''}${u?.kind === 'tenant' ? ' tenant' : ''}`}
      style={{ '--hue': u?.hue ?? 200, width: w } as React.CSSProperties}
      onPointerEnter={() => onHot(u?.id ?? null)} onPointerLeave={() => onHot(null)}
      onClick={e => { e.stopPropagation(); if (u) onSelect(u.id) }}
      title={`${p.namespace}/${p.name}\n${p.status}${p.reason ? ` (${p.reason})` : ''} · ${p.ready} ready${p.restarts ? ` · ${p.restarts} restarts` : ''}\n${p.memory >= 0 ? fmtBytes(p.memory) : '?'} · ${p.cpu >= 0 ? fmtCPU(p.cpu) : '?'}${cs.length > 1 ? `\ncontainers: ${cs.map(c => c.name).join(', ')}` : ''}${vols.length ? `\nvolumes: ${(p.volumes ?? []).join(', ')}` : ''}`}>
      <span className="mod-name">{name}</span>
      {cs.length > 1 && <span className="notches">{cs.map(c => <i key={c.name} className={c.ready ? '' : 'off'} />)}</span>}
      {vols.length > 0 && <span className="drums">{vols.map((_, i) => <i key={i} />)}</span>}
    </button>
  )
}

/** Each app, traced: how traffic comes in (an internet or LAN site, its
 *  own address), the app, and its pods on their nodes. */
function Flows({ snap, units, lit, onHot, onSelect, onOpenNode }: {
  snap: Snapshot; units: Unit[]; lit: string | null
  onHot: (id: string | null) => void; onSelect: (id: string | null) => void; onOpenNode?: (name: string) => void
}) {
  const order = [...units].sort((a, b) => Number(a.kind !== 'tenant') - Number(b.kind !== 'tenant') || b.rps - a.rps || a.label.localeCompare(b.label))
  const nodes = snap.nodes ?? []
  const checks = siteChecks(snap)
  const recs = useMemo(() => classifyRecords(snap.records ?? [], {
    wanIP: snap.network?.wan?.ip, lbs: (snap.services ?? []).filter(s => s.type === 'LoadBalancer'), lanCIDRs: snap.cluster.lanCIDRs,
  }), [snap.records, snap.network?.wan?.ip, snap.services, snap.cluster.lanCIDRs])
  return (
    <div className="flows">
      <div className="flow head"><span>Way in</span><span>App</span><span>Pods, by node</span></div>
      {order.map(u => {
        // A host once, however many Ingresses name it (TLS if any does).
        const hostMap = new Map<string, { h: string; lan: boolean; tls: boolean }>()
        for (const i of u.ingresses) for (const h of i.hosts ?? []) {
          const was = hostMap.get(h)
          hostMap.set(h, { h, lan: was ? was.lan && i.lan : i.lan, tls: !!was?.tls || i.tls })
        }
        const hosts = [...hostMap.values()]
        const lbs = u.services.filter(s => s.type === 'LoadBalancer' && s.addresses?.length)
        const byNode = new Map<string, Pod[]>()
        for (const p of u.pods) byNode.set(p.node || '(unscheduled)', [...(byNode.get(p.node || '(unscheduled)') ?? []), p])
        const dim = lit !== null && lit !== u.id
        return (
          <div key={u.id} className={`flow${dim ? ' dim' : ''}${lit === u.id ? ' lit' : ''}`} style={{ '--hue': u.hue } as React.CSSProperties}
            onPointerEnter={() => onHot(u.id)} onPointerLeave={() => onHot(null)}>
            <div className="ways">
              {hosts.map(x => {
                const site = (
                  <span key={x.h} className={`way site ${x.lan ? 'lan' : 'wan'}`} title={`${x.tls ? 'https' : 'http'}://${x.h} · ${x.lan ? 'LAN only' : 'from the internet'}`}>
                    <em>{x.lan ? 'lan' : 'www'}</em>{x.tls && <i className="lock" />}{x.h}<SiteLight check={checks.get(x.h)} />
                  </span>
                )
                // Its public DNS record first, if the cluster keeps one.
                const chain = chainDown(recs, x.h)
                if (!chain.length) return site
                return (
                  <span key={x.h} className="way-hop">
                    <RecordWay chain={chain} recs={recs} domain={snap.cluster.domain} />
                    <i className="hop" aria-hidden>→</i>
                    {site}
                  </span>
                )
              })}
              {lbs.map(s => (
                <span key={s.name} className="way lb" title={`${s.namespace}/${s.name}: LoadBalancer`}>
                  <em>ip</em>{s.addresses![0]}{s.ports?.length ? <b>:{s.ports.slice(0, 2).map(p => p.port).join(',')}{s.ports.length > 2 ? '…' : ''}</b> : null}
                </span>
              ))}
              {!hosts.length && !lbs.length && <span className="way none">inside only</span>}
            </div>
            <button className="flow-app" onClick={e => { e.stopPropagation(); onSelect(u.id) }}>
              <i className="swatch" /><span className="flow-name"><b>{u.label}</b><Dot health={u.health} /></span>
              <span className="mono dim">{u.kind}{u.rps > 0 ? ` · ${u.rps >= 10 ? u.rps.toFixed(0) : u.rps.toFixed(1)}/s` : ''}{u.volumes.length ? ` · ${u.volumes.length} vol` : ''}</span>
            </button>
            <div className="placed">
              {[...byNode].sort(([a], [b]) => a.localeCompare(b)).map(([node, ps]) => {
                const n = nodes.find(x => x.name === node)
                return (
                  <button key={node} className={`on-node${n && !n.ready ? ' down' : n?.unschedulable ? ' cordoned' : ''}`}
                    onClick={e => { e.stopPropagation(); if (n) onOpenNode?.(node) }} title={`${node}: ${ps.map(p => `${p.name} (${p.status})`).join(', ')}`}>
                    {ps.map(p => <i key={p.name} className={`pip s-${p.status}`} />)}
                    <span>{node}</span>
                  </button>
                )
              })}
              {u.pods.length === 0 && <span className="dim small">no pods</span>}
            </div>
          </div>
        )
      })}
      {order.length === 0 && <div className="dim small flow-none">Nothing matches.</div>}
    </div>
  )
}

/** A site's public DNS record, as the first hop of its way in: the record
 *  a CNAME goes through, or its type; the whole chain in its title. */
function RecordWay({ chain, recs, domain }: { chain: Rec[]; recs: Rec[]; domain?: string }) {
  const first = chain[0]
  const via = [...new Set(chain.slice(1).filter(x => x.r.name !== first.r.name).map(x => recName(x.r.name, domain)))]
  const unsynced = chain.some(x => !x.r.synced)
  const title = 'public DNS:\n' + chain.map(x => `${x.r.name} ${x.r.type} ${(x.r.targets ?? []).join(' ')}${x.r.synced ? '' : ' (not synced yet)'}`).join('\n') +
    `\nthen ${goesLabel(recs, first)} · kept in ${first.r.endpoint}`
  return (
    <span className={`way rec${unsynced ? ' warn' : ''}${first.goes.kind === 'gate' ? ' lan' : ''}`} title={title} data-record={first.r.name}>
      <em>dns</em>{via.length ? via.join(' → ') : first.r.type}
    </span>
  )
}
