import { useMemo, useState } from 'react'
import type { Firewall as FW, Policy, RepoState, Snapshot } from '../lib/api'
import {
  between, canWritePolicies, defaultVerdict, describeEndpoint, draftFrom, emptyDraft, evaluate, isCustomZone, networkOf,
  networkZone, policyFile, policyIssues, policyPath, policyYAML, setPolicyEnabled, stagedPolicies, zoneNames, zoneOfIP,
  type Flow, type PolicyDraft,
} from '../lib/firewall'
import { forwardTargets, slugID, typingID } from '../lib/forwards'
import { StageModal } from '../ui/StageModal'
import { Panel, Pill } from '../ui/hud'
import { IconClose, IconEdit, IconPlus, IconShield, IconTrash } from '../ui/icons'

type Stage = { title: string; body: string; changes: { path: string; content?: string; delete?: boolean; before?: string }[]; danger?: boolean }

const actionTone = (a: string) => (a === 'ALLOW' ? 'ok' : 'bad') as 'ok' | 'bad'

/** The router's zone-based firewall: which zone reaches which, the policies
 *  that say so, a check for one connection, and policies of the console's
 *  own, each a file and a pull request. */
export function Firewall({ snap, repo, onStaged }: { snap: Snapshot; repo: RepoState | null; onStaged: () => void }) {
  const fw = snap.router?.firewall
  const [cell, setCell] = useState<[string, string] | null>(null)
  const [form, setForm] = useState<null | { draft: PolicyDraft; editing?: string }>(null)
  const [stage, setStage] = useState<Stage | null>(null)

  if (!fw) {
    return (
      <div className="page">
        <div className="page-head"><div><div className="eyebrow">FIREWALL</div><h1>Firewall</h1></div></div>
        <Panel className="empty-panel">
          <div className="empty-icon"><IconShield width={40} /></div>
          <div>
            The console doesn't know this router's firewall: its zones and policies aren't kept in the cluster, or it isn't pointed at them
            (<span className="mono">BALSA_ROUTER_POLICIES</span>, <span className="mono">BALSA_ROUTER_ZONES</span>, <span className="mono">BALSA_ROUTER_NETWORKS</span>;
            see the console's README).
          </div>
        </Panel>
      </div>
    )
  }

  const writable = canWritePolicies(snap.cluster.repo, fw)
  const staged = stagedPolicies(repo?.proposals ?? [], snap.cluster.repo)

  const remove = (p: Policy) => {
    const file = policyFile(repo, p.id)!
    setStage({
      danger: true, title: `Firewall: remove ${p.name}`,
      body: `Removes the firewall policy **${p.name}**: ${p.action} ${p.protocol} from ${describeEndpoint(p.source)} to ${describeEndpoint(p.destination)}.\n\nOnce merged, the operator removes it from the router${p.action === 'ALLOW' ? ', and that traffic falls back to the other policies and the zone defaults' : ''}.`,
      changes: [{ path: file.path, delete: true, before: file.content }],
    })
  }
  const toggle = (p: Policy) => {
    const file = policyFile(repo, p.id)!
    setStage({
      title: `Firewall: ${p.enabled ? 'turn off' : 'turn on'} ${p.name}`,
      body: `${p.enabled ? 'Turns off' : 'Turns on'} the firewall policy **${p.name}** (${p.action} from ${describeEndpoint(p.source)} to ${describeEndpoint(p.destination)}). It stays in git${p.enabled ? '; turn it back on from the console' : ''}.`,
      changes: [{ path: file.path, content: setPolicyEnabled(file.content, !p.enabled), before: file.content }],
    })
  }
  const save = (d: PolicyDraft, editing?: string) => {
    const file = editing ? policyFile(repo, editing) : undefined
    const verb = d.action === 'ALLOW' ? 'allow' : d.action === 'BLOCK' ? 'block' : 'reject'
    const desc = `${verb} ${d.protocol === 'all' ? 'all traffic' : d.protocol.replace('tcp_udp', 'TCP and UDP').toUpperCase()} from ${d.src.zone}${d.src.ips ? ` (${d.src.ips})` : ''} to ${d.dst.zone}${d.dst.ips ? ` (${d.dst.ips})` : ''}${d.dst.port ? ` on ${d.dst.port}` : ''}`
    setStage({
      title: `Firewall: ${desc}`,
      body: `${editing ? 'Changes' : 'Adds'} the firewall policy **${d.name || d.id}**: ${desc}.\n\nOnce merged, the operator applies it to the router. UniFi numbers custom policies in the order they're created and the API can't reorder them: if an ALLOW and a BLOCK both match, check the order in UniFi's policy table.`,
      changes: [{ path: policyPath(snap.cluster.repo, d.id), content: policyYAML(fw, d, ''), before: file?.content }],
    })
  }

  const zones = shownZones(fw)
  const shown = cell ? between(fw, cell[0], cell[1]) : fw.policies

  return (
    <div className="page fw-page">
      <div className="page-head">
        <div>
          <div className="eyebrow">FIREWALL · {snap.router?.name ?? 'router'} · {fw.policies.length} policies · {fw.zones.length} custom zone{fw.zones.length === 1 ? '' : 's'}</div>
          <h1>Firewall</h1>
          <p className="lede">The router's zone-based firewall: networks grouped into zones, and policies that let one zone reach another. Policies the console adds are pull requests, one file each.</p>
        </div>
        <div className="page-tools">
          <button className="primary" disabled={!writable} title={writable ? '' : !snap.cluster.repo.writable ? snap.cluster.repo.readOnly : 'needs BALSA_ROUTER_FORWARDS_PATH and an existing policy to copy'}
            onClick={() => setForm({ draft: emptyDraft() })}><IconPlus width={15} /> New policy</button>
        </div>
      </div>

      <div className="zones">
        {zones.map(z => {
          const nets = fw.networks.filter(n => networkZone(fw, n) === z)
          const custom = fw.zones.find(x => x.name === z)
          return (
            <div key={z} className={`zone-card ${custom ? 'custom' : ''}`}>
              <div className="zone-name">{z}{custom && !custom.ready && <Pill tone="warn" title={custom.message}>not ready</Pill>}</div>
              <div className="dim small">{custom ? 'custom zone' : zoneBlurb(z)}</div>
              {nets.map(n => <div key={n.id} className="mono small">{n.name}{n.vlan ? ` · VLAN ${n.vlan}` : ''}{n.subnet ? ` · ${n.subnet}` : ''}</div>)}
            </div>
          )
        })}
      </div>

      <div className="fw-grid">
        <Panel title={<>Who reaches whom <span className="dim">from ↓ to →</span></>} className="fw-matrix-panel">
          <div className="fw-matrix" style={{ gridTemplateColumns: `minmax(90px, auto) repeat(${zones.length}, minmax(72px, 1fr))` }}>
            <span />
            {zones.map(z => <span key={z} className="mx-col">{z}</span>)}
            {zones.map(src => (
              <Row key={src} fw={fw} src={src} zones={zones} cell={cell} onCell={c => setCell(cell && cell[0] === c[0] && cell[1] === c[1] ? null : c)} />
            ))}
          </div>
          <div className="mx-legend dim small">
            <span><i className="sw ok" /> allowed by a policy</span><span><i className="sw bad" /> blocked by one</span>
            <span><i className="sw def" /> UniFi's default (≈, not read from the router)</span><span>click a cell for its policies</span>
          </div>
        </Panel>

        <CheckAccess snap={snap} fw={fw} zones={zones} />
      </div>

      {form && (
        <PolicyForm snap={snap} fw={fw} init={form.draft} editing={form.editing} zones={zoneNames(fw)}
          onCancel={() => setForm(null)} onSave={d => save(d, form.editing)} />
      )}

      <Panel title={<>{cell ? <>Policies from {cell[0]} to {cell[1]}</> : 'Policies'} <em className="count">{shown.length}</em></>} className="fw-policies"
        right={cell ? <button className="link" onClick={() => setCell(null)}>show all</button> : undefined}>
        {shown.map(p => {
          const file = policyFile(repo, p.id)
          const pending = staged.find(s => s.id === p.id)
          return (
            <div key={p.id} className={`fw-row pol ${!p.enabled ? 'off' : ''}`}>
              <Pill tone={actionTone(p.action)}>{p.action.toLowerCase()}</Pill>
              <div className="grow">
                <div className="fw-main">
                  <b>{p.name}</b>
                  <span className="mono dim">{p.protocol === 'all' ? 'all' : p.protocol.replace('tcp_udp', 'tcp+udp')}</span>
                </div>
                <div className="mono small pol-path">
                  <span>{describeEndpoint(p.source)}</span><span className="arrow">⟶</span><span>{describeEndpoint(p.destination)}</span>
                </div>
                <div className="dim small">{p.id} · {file ? 'staged by the console' : 'kept elsewhere in git'}{p.mode === 'Observe' ? ' · observed only' : ''}{p.logging ? ' · logged' : ''}</div>
                {p.message && <div className="app-msg">{p.message}</div>}
              </div>
              {pending ? <Pill tone="holo">{pending.deleting ? 'removing' : 'changing'}</Pill>
                : !p.enabled ? <Pill tone="dim">off</Pill>
                  : p.mode === 'Observe' ? <Pill tone="dim" title="The operator reports on it but doesn't apply it">observe</Pill>
                    : p.ready ? <Pill tone="ok">live</Pill> : <Pill tone="warn">not applied</Pill>}
              {file && writable && !pending && <>
                <button className="link" onClick={() => toggle(p)}>{p.enabled ? 'turn off' : 'turn on'}</button>
                <button className="icon-btn" title="Edit" onClick={() => setForm({ draft: draftFrom(p), editing: p.id })}><IconEdit width={14} /></button>
                <button className="icon-btn" title="Remove (a pull request)" onClick={() => remove(p)}><IconTrash width={15} /></button>
              </>}
            </div>
          )
        })}
        {staged.filter(s => !s.deleting && !fw.policies.some(p => p.id === s.id)).map(s => (
          <div key={s.id} className="fw-row staged">
            <Pill tone="holo">new</Pill>
            <div className="grow">
              <div className="fw-main"><b>{s.id}</b></div>
              <div className="dim small">waiting for PR <a href={s.proposal.url} target="_blank" rel="noreferrer">#{s.proposal.number}</a></div>
            </div>
            <Pill tone="holo">staged</Pill>
          </div>
        ))}
        {!shown.length && (
          <div className="empty">
            {cell ? <>No policies: {(() => { const d = defaultVerdict(fw, cell[0], cell[1]); return d ? `UniFi's default ${d}s it.` : 'UniFi\'s default decides.' })()}</> : 'No policies.'}
            {cell && writable && <> <button className="link" onClick={() => setForm({ draft: { ...emptyDraft(), src: { zone: cell[0], ips: '' }, dst: { zone: cell[1], ips: '', port: '' } } })}>add one</button></>}
          </div>
        )}
        {!writable && (
          <p className="insp-note">
            {!snap.cluster.repo.writable ? `Read-only: ${snap.cluster.repo.readOnly ?? "the console can't stage changes"}.`
              : !fw.template ? 'No policies yet to copy settings from.'
                : <>To add policies here, give the console a folder for router objects in the config repo (<span className="mono">BALSA_ROUTER_FORWARDS_PATH</span>).</>}
          </p>
        )}
      </Panel>

      {stage && (
        <StageModal title={stage.title} body={stage.body} changes={stage.changes} danger={stage.danger} demo={snap.cluster.demo}
          before={stage.changes[0].before}
          onClose={() => setStage(null)} onDone={() => { setForm(null); onStaged() }} />
      )}
    </div>
  )
}

/** The zones worth a row: the custom ones, the ones with networks or
 *  policies, and the internet. */
function shownZones(fw: FW): string[] {
  const used = new Set<string>(['Internal', 'External', 'Gateway'])
  for (const z of fw.zones) used.add(z.name)
  for (const n of fw.networks) used.add(networkZone(fw, n))
  for (const p of fw.policies) { used.add(p.source.zone); used.add(p.destination.zone) }
  return zoneNames(fw).filter(z => used.has(z))
}

const zoneBlurb = (z: string) => ({
  Internal: 'LANs not in a custom zone', External: 'the internet', Gateway: 'the router itself',
  Vpn: 'VPN clients', Hotspot: 'guest networks', Dmz: 'DMZ',
} as Record<string, string>)[z] ?? 'zone'

function Row({ fw, src, zones, cell, onCell }: { fw: FW; src: string; zones: string[]; cell: [string, string] | null; onCell: (c: [string, string]) => void }) {
  return (
    <>
      <span className="mx-row">{src}</span>
      {zones.map(dst => {
        const ps = between(fw, src, dst).filter(p => p.enabled)
        const allow = ps.filter(p => p.action === 'ALLOW').length, block = ps.length - allow
        const def = defaultVerdict(fw, src, dst)
        const on = cell && cell[0] === src && cell[1] === dst
        const narrow = ps.length > 0 && ps.every(p => p.destination.ips?.length || p.destination.port || p.source.ips?.length)
        return (
          <button key={dst} className={`mx-cell ${on ? 'on' : ''} ${allow && !block ? 'allow' : block && !allow ? 'block' : allow ? 'mixed' : 'def-' + (def ?? 'unknown')}`}
            title={`${src} → ${dst}: ${ps.length ? `${ps.length} polic${ps.length > 1 ? 'ies' : 'y'}${narrow ? ', for some addresses or ports' : ''}` : 'no policy'}; UniFi's default: ${def ?? 'unknown'}`}
            aria-label={`${src} to ${dst}`} aria-pressed={!!on} onClick={() => onCell([src, dst])}>
            {ps.length ? <>
              {allow > 0 && <b className="ok">{allow}</b>}{block > 0 && <b className="bad">{block}</b>}
              {narrow && <i className="narrow" title="only some addresses or ports">◐</i>}
            </> : <em>{def === 'allow' ? '≈ allow' : def === 'block' ? '≈ block' : '·'}</em>}
          </button>
        )
      })}
    </>
  )
}

/** Can this reach that? Which policies decide it. */
function CheckAccess({ snap, fw, zones }: { snap: Snapshot; fw: FW; zones: string[] }) {
  const [from, setFrom] = useState('Internal')
  const [to, setTo] = useState('')
  const [port, setPort] = useState('443')
  const [proto, setProto] = useState<Flow['protocol']>('tcp')
  const targets = useMemo(() => forwardTargets(snap.services ?? [], snap.nodes ?? []), [snap.services, snap.nodes])
  const resolve = (s: string) => {
    s = s.trim()
    if (zones.includes(s)) return { zone: s }
    const zone = zoneOfIP(fw, s)
    return zone ? { zone, ip: s } : null
  }
  const a = resolve(from), b = resolve(to)
  const flow: Flow | null = a && b ? { src: a.zone, srcIP: a.ip, dst: b.zone, dstIP: b.ip, port: proto === 'icmp' || !port ? undefined : Number(port), protocol: proto } : null
  const res = flow ? evaluate(fw, flow) : null
  return (
    <Panel title="Check a connection" className="fw-check">
      <div className="row2">
        <label className="field"><span className="f-label">From<i>a zone or an address</i></span>
          <input list="fw-zones" value={from} spellCheck={false} onChange={e => setFrom(e.target.value)} />
        </label>
        <label className="field"><span className="f-label">To<i>a zone or an address</i></span>
          <input list="fw-targets" value={to} placeholder={targets[0]?.ip ?? '192.0.2.10'} spellCheck={false} onChange={e => setTo(e.target.value)} />
        </label>
      </div>
      <datalist id="fw-zones">{zones.map(z => <option key={z} value={z} />)}</datalist>
      <datalist id="fw-targets">
        {zones.map(z => <option key={z} value={z} />)}
        {targets.map(t => <option key={t.ip + t.label} value={t.ip}>{t.label}</option>)}
      </datalist>
      <div className="row2">
        <label className="field"><span className="f-label">Port</span><input value={port} disabled={proto === 'icmp'} onChange={e => setPort(e.target.value.replace(/\D/g, ''))} /></label>
        <label className="field"><span className="f-label">Protocol</span>
          <select value={proto} onChange={e => setProto(e.target.value as Flow['protocol'])}>
            <option value="tcp">TCP</option><option value="udp">UDP</option><option value="icmp">ICMP (ping)</option>
          </select>
        </label>
      </div>
      {to && !b && <div className="issue warn">{to}: not a zone, and not on a network the console knows</div>}
      {res && flow && (
        <div className={`verdict v-${res.verdict === 'default' ? res.fallback ?? 'unknown' : res.verdict}`}>
          <div className="v-head">
            {res.verdict === 'allow' && 'Allowed'}
            {res.verdict === 'block' && 'Blocked'}
            {res.verdict === 'conflict' && 'Allowed and blocked: the policies\' order decides'}
            {res.verdict === 'default' && (res.fallback ? `No policy: UniFi's default ${res.fallback}s it` : 'No policy: UniFi\'s default decides')}
          </div>
          <div className="dim small mono">
            {where(fw, flow.src, flow.srcIP)} → {where(fw, flow.dst, flow.dstIP)}{flow.port ? ` :${flow.port}` : ''}/{flow.protocol}
          </div>
          {flow.src === flow.dst && !isCustomZone(fw, flow.src) && flow.srcIP && flow.dstIP && networkOf(fw, flow.srcIP)?.id === networkOf(fw, flow.dstIP)?.id && (
            <div className="dim small">Same network: this traffic doesn't pass through the router's firewall at all.</div>
          )}
          {res.matches.map(p => <div key={p.id} className="small"><Pill tone={actionTone(p.action)}>{p.action.toLowerCase()}</Pill> {p.name}</div>)}
        </div>
      )}
    </Panel>
  )
}

/** An address and where it is: "192.0.2.11 (Servers)", or the zone. */
function where(fw: FW, zone: string, ip?: string) {
  if (!ip) return zone
  const n = networkOf(fw, ip)
  return `${ip} (${[zone, n && n.name !== zone ? `network ${n.name}` : ''].filter(Boolean).join(', ')})`
}

function PolicyForm({ snap, fw, init, editing, zones, onCancel, onSave }: {
  snap: Snapshot; fw: FW; init: PolicyDraft; editing?: string; zones: string[]; onCancel: () => void; onSave: (d: PolicyDraft) => void
}) {
  const [d, setD] = useState(init)
  const [idTouched, setIdTouched] = useState(!!editing)
  const targets = useMemo(() => forwardTargets(snap.services ?? [], snap.nodes ?? []), [snap.services, snap.nodes])
  const set = (p: Partial<PolicyDraft>) => setD(x => {
    const n = { ...x, ...p }
    if (!idTouched) n.id = slugID(n.name || `${n.src.zone}-to-${n.dst.zone || 'x'}${n.dst.port ? '-' + n.dst.port.split(/[,-]/)[0] : ''}`)
    return n
  })
  const issues = d.dst.zone ? policyIssues(d, fw, editing) : []
  const addIP = (ip: string) => {
    const z = zoneOfIP(fw, ip)
    const cur = d.dst.ips.split(/[\s,]+/).filter(Boolean)
    set({ dst: { ...d.dst, zone: d.dst.zone || z || '', ips: cur.includes(ip) ? cur.filter(x => x !== ip).join(', ') : [...cur, ip].join(', ') } })
  }
  return (
    <Panel tone="holo" title={editing ? `Change ${editing}` : 'New firewall policy'} className="fw-form-panel"
      right={<button className="icon-btn" onClick={onCancel} title="Cancel"><IconClose width={15} /></button>}>
      <div className="seg">
        {(['ALLOW', 'BLOCK', 'REJECT'] as const).map(a => <button key={a} className={d.action === a ? 'on' : ''} onClick={() => set({ action: a })}>{a.toLowerCase()}</button>)}
      </div>
      <div className="fw-form-grid">
        <div>
          <div className="sub-head">From</div>
          <label className="field"><span className="f-label">Zone</span>
            <select value={d.src.zone} onChange={e => set({ src: { ...d.src, zone: e.target.value } })}>
              {zones.map(z => <option key={z} value={z}>{z}</option>)}
            </select>
          </label>
          <label className="field"><span className="f-label">Addresses<i>empty: the whole zone</i></span>
            <input value={d.src.ips} placeholder="192.0.2.29, 192.0.2.0/28" spellCheck={false} onChange={e => set({ src: { ...d.src, ips: e.target.value } })} />
          </label>
        </div>
        <div>
          <div className="sub-head">To</div>
          <label className="field"><span className="f-label">Zone</span>
            <select value={d.dst.zone} onChange={e => set({ dst: { ...d.dst, zone: e.target.value } })}>
              <option value="">pick a zone…</option>
              {zones.map(z => <option key={z} value={z}>{z}</option>)}
            </select>
          </label>
          <label className="field"><span className="f-label">Addresses<i>empty: the whole zone</i></span>
            <input value={d.dst.ips} placeholder="192.0.2.43" spellCheck={false} onChange={e => set({ dst: { ...d.dst, ips: e.target.value } })} />
          </label>
        </div>
      </div>
      {targets.length > 0 && (
        <div className="chips">
          {targets.map(t => (
            <button key={t.ip + t.label} className={`chip ${d.dst.ips.split(/[\s,]+/).includes(t.ip) ? 'on' : ''}`} onClick={() => addIP(t.ip)}>{t.label} · {t.ip}</button>
          ))}
        </div>
      )}
      <div className="row3">
        <label className="field"><span className="f-label">Protocol</span>
          <select value={d.protocol} onChange={e => set({ protocol: e.target.value as PolicyDraft['protocol'] })}>
            <option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp_udp">TCP + UDP</option><option value="icmp">ICMP</option><option value="all">all</option>
          </select>
        </label>
        <label className="field"><span className="f-label">Ports<i>80,443 or 8000-8010</i></span>
          <input value={d.dst.port} disabled={d.protocol === 'all' || d.protocol === 'icmp'} placeholder="any" onChange={e => set({ dst: { ...d.dst, port: e.target.value } })} />
        </label>
        <label className="field"><span className="f-label">Log it</span>
          <select value={d.logging ? 'yes' : 'no'} onChange={e => set({ logging: e.target.value === 'yes' })}><option value="no">no</option><option value="yes">yes, to syslog</option></select>
        </label>
      </div>
      <div className="row2">
        <label className="field"><span className="f-label">Name<i>as the router shows it</i></span><input value={d.name} placeholder="lan-to-nas" onChange={e => set({ name: e.target.value })} /></label>
        <label className="field"><span className="f-label">Object name</span>
          <input value={d.id} disabled={!!editing} spellCheck={false} onChange={e => { setIdTouched(true); setD(x => ({ ...x, id: typingID(e.target.value) })) }} />
        </label>
      </div>
      {d.src.zone && d.dst.zone && (() => {
        const def = defaultVerdict(fw, d.src.zone, d.dst.zone)
        const others = between(fw, d.src.zone, d.dst.zone).filter(p => p.id !== editing && p.enabled)
        return (
          <div className="dim small">
            {d.src.zone} → {d.dst.zone}: UniFi's default {def ? `${def}s` : 'decides'}
            {others.length ? `; ${others.length} other polic${others.length > 1 ? 'ies' : 'y'} here (${others.map(p => p.name).join(', ')})` : ''}.
            {d.action === 'ALLOW' && def === 'allow' && !d.src.ips && !d.dst.ips && !d.dst.port ? ' This changes nothing on its own.' : ''}
          </div>
        )
      })()}
      {issues.map(i => <div key={i} className="issue error">✕ {i}</div>)}
      <div className="modal-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!d.dst.zone || !d.id || issues.length > 0} onClick={() => onSave(d)}>Stage pull request</button>
      </div>
    </Panel>
  )
}
