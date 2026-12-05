import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RepoState, Snapshot } from '../lib/api'
import type { Firewall, Policy } from '../lib/api'
import { ingressAddress } from '../lib/dns'
import { evaluate, zoneNames, zoneOfIP, type PolicyDraft } from '../lib/firewall'
import { forwardTargets, typingID, type Proto } from '../lib/forwards'
import { IconTrash } from '../ui/icons'
import { KINDS } from './components'
import { Field } from './controls'
import { KindIcon } from './icons'
import { looseDest, looseIssues, replaces, withForwardID, withPolicyID, type Loose } from './loose'

interface Props {
  mode: 'add' | 'edit'
  item: Loose
  /** Every standalone component, this one's last version included. */
  all: Loose[]
  snap: Snapshot
  repo: RepoState | null
  onSave: (l: Loose) => void
  onCancel: () => void
  onRemove?: () => void
}

/** Sets up a component that stands on its own: a forward or a record. */
export function LoosePrompt({ mode, item, all, snap, repo, onSave, onCancel, onRemove }: Props) {
  const [l, setL] = useState<Loose>(item)
  const [tried, setTried] = useState(mode === 'edit')
  const [removing, setRemoving] = useState(false)
  const info = KINDS[l.kind]
  const issues = looseIssues([...all.filter(o => o.key !== l.key), l], snap).get(l.key) ?? []
  const attempt = () => { if (issues.length) setTried(true); else onSave(l) }
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }
    addEventListener('keydown', on, true)
    return () => removeEventListener('keydown', on, true)
  }, [onCancel])

  return createPortal(
    <div className="modal-back" onClick={onCancel}>
      <div className="modal prompt" style={{ '--hue': info.hue } as React.CSSProperties} onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') attempt() }}>
        <div className="prompt-head">
          <span className="prompt-icon"><KindIcon kind={l.kind} width={22} /></span>
          <div>
            <div className="eyebrow">{mode === 'add' ? 'Add' : 'Configure'} · {info.label} · {l.kind === 'policy' && l.on ? `on the ${l.on === 'lb' ? 'load balancer' : 'website'}` : 'on its own'}</div>
            <h2>{mode === 'add' ? `New ${info.label.toLowerCase()}` : l.kind === 'forward' ? `WAN :${l.d.wanPort}` : l.kind === 'policy' ? l.d.name || l.d.id : l.name}</h2>
            <div className="dim small">{l.kind === 'forward' ? 'the router sends a port from the internet to an address'
              : l.kind === 'policy' ? "the router's firewall, between the zones of your network"
                : 'a name Blocky answers on your LAN, and its subdomains'}</div>
          </div>
        </div>

        <div className="prompt-body">
          {l.kind === 'forward' ? <ForwardEditor l={l} setL={setL} snap={snap} />
            : l.kind === 'policy' ? <PolicyEditor l={l} setL={setL} fw={snap.router?.firewall} />
              : <RecordEditor l={l} setL={setL} snap={snap} repo={repo} />}
          {(tried ? issues : []).map(m => <div key={m} className="issue error">✕ {m}</div>)}
        </div>

        {removing && <div className="prompt-remove">Remove this {info.label.toLowerCase()}? It isn't staged yet: nothing changes in git.</div>}
        <div className="modal-actions">
          {onRemove && mode === 'edit' && (removing
            ? <button className="danger" onClick={onRemove}><IconTrash width={14} /> Remove it</button>
            : <button className="danger ghost" onClick={() => setRemoving(true)}><IconTrash width={14} /> Remove</button>)}
          <span className="grow" />
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" disabled={tried && issues.length > 0} onClick={attempt}>{mode === 'add' ? `Add ${info.label.toLowerCase()}` : 'Done'}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

type FwdLoose = Extract<Loose, { kind: 'forward' }>
type DNSLoose = Extract<Loose, { kind: 'dns' }>

function ForwardEditor({ l, setL, snap }: { l: FwdLoose; setL: (l: Loose) => void; snap: Snapshot }) {
  const targets = useMemo(() => forwardTargets(snap.services ?? [], snap.nodes ?? []), [snap.services, snap.nodes])
  const d = l.d
  const target = targets.find(t => t.ip === d.forwardIP)
  const [custom, setCustom] = useState(!!d.forwardIP && !target)
  const set = (p: Partial<FwdLoose['d']>) => {
    const n = { ...l, d: { ...d, ...p } }
    setL(withForwardID(n, targets.find(t => t.ip === n.d.forwardIP)?.label))
  }
  const dest = looseDest(l, snap)
  return (
    <>
      <Field label="To" hint="anything on your network: a load balancer, a node, or another address">
        <select aria-label="To" value={custom ? '__custom' : target ? d.forwardIP : ''} onChange={e => {
          const v = e.target.value
          setCustom(v === '__custom')
          const t = targets.find(x => x.ip === v)
          const p = t?.ports[0]
          set({ forwardIP: v === '__custom' ? '' : v, ...(p ? { wanPort: String(p.port), forwardPort: '', protocol: p.protocol.toLowerCase() === 'udp' ? 'udp' : 'tcp' } : {}) })
        }}>
          <option value="">pick where it goes…</option>
          {targets.map(t => <option key={t.ip + t.label} value={t.ip}>{t.label} · {t.ip}{t.ports.length ? ` · ${t.ports.map(p => p.port).join(', ')}` : ''}</option>)}
          <option value="__custom">another address…</option>
        </select>
      </Field>
      {custom && (
        <Field label="Address" hint="e.g. a NAS or a camera">
          <input autoFocus aria-label="Address" value={d.forwardIP} placeholder="192.0.2.50" onChange={e => set({ forwardIP: e.target.value.trim() })} />
        </Field>
      )}
      {target && target.ports.length > 1 && (
        <div className="chips">
          {target.ports.map(p => (
            <button key={p.port + p.protocol} className={`chip ${d.wanPort === String(p.port) ? 'on' : ''}`}
              onClick={() => set({ wanPort: String(p.port), forwardPort: '', protocol: p.protocol.toLowerCase() === 'udp' ? 'udp' : 'tcp' })}>
              {p.name ? `${p.name} ` : ''}{p.port}/{p.protocol.toLowerCase()}
            </button>
          ))}
        </div>
      )}
      <div className="row3">
        <Field label="WAN port" hint="or a range"><input aria-label="WAN port" value={d.wanPort} placeholder="8443" onChange={e => set({ wanPort: e.target.value.trim() })} /></Field>
        <Field label="To port" hint="empty: same"><input aria-label="To port" value={d.forwardPort} placeholder={d.wanPort || 'same'} onChange={e => set({ forwardPort: e.target.value.trim() })} /></Field>
        <Field label="Protocol">
          <select aria-label="Protocol" value={d.protocol} onChange={e => set({ protocol: e.target.value as Proto })}>
            <option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp_udp">TCP + UDP</option>
          </select>
        </Field>
      </div>
      <div className="row2">
        <Field label="Name" hint="as the router shows it"><input aria-label="Name" value={d.name} placeholder="NAS" onChange={e => set({ name: e.target.value })} /></Field>
        <Field label="Object name"><input aria-label="Object name" value={d.id} spellCheck={false} onChange={e => setL({ ...l, idTouched: true, d: { ...d, id: typingID(e.target.value) } })} /></Field>
      </div>
      <div className="route mono">
        <span className="hop inet">internet :{d.wanPort || '?'}</span><i>→</i><span className="hop">router</span><i>→</i>
        <span className="hop lan">{dest.title}</span><span className="dim">{dest.line}</span>
      </div>
    </>
  )
}

function RecordEditor({ l, setL, snap, repo }: { l: DNSLoose; setL: (l: Loose) => void; snap: Snapshot; repo: RepoState | null }) {
  const domain = snap.cluster.domain || 'example.com'
  const ingress = ingressAddress(snap)
  const was = replaces(l, repo)
  return (
    <>
      <Field label="Name" hint="it answers for its subdomains too">
        <input autoFocus aria-label="Name" value={l.name} placeholder={`nas.${domain}`} spellCheck={false} onChange={e => setL({ ...l, name: e.target.value.trim().toLowerCase() })} />
      </Field>
      <Field label="Answer" hint="addresses, comma-separated, or CNAME(other.name)">
        <input aria-label="Answer" value={l.value} placeholder="192.0.2.50" spellCheck={false} onChange={e => setL({ ...l, value: e.target.value })} />
      </Field>
      {ingress && (
        <div className="chips">
          <button className={`chip ${l.value.trim() === ingress ? 'on' : ''}`} onClick={() => setL({ ...l, value: ingress })}>the ingress · {ingress}</button>
        </div>
      )}
      {was !== undefined && <p className="sec-note">Blocky already has {l.name}: {was}. This replaces it.</p>}
      <p className="sec-note">In Blocky's values ({snap.cluster.repo.dnsFile}), for your LAN. Public DNS isn't changed.</p>
    </>
  )
}

type PolicyLoose = Extract<Loose, { kind: 'policy' }>

const asPolicy = (d: PolicyDraft): Policy => ({
  id: d.id || 'draft', name: d.name || 'this rule', enabled: true, action: d.action, protocol: d.protocol, ready: true,
  source: { zone: d.src.zone, ...(d.src.ips.trim() ? { ips: d.src.ips.split(/[\s,]+/).filter(Boolean) } : {}) },
  destination: { zone: d.dst.zone, ...(d.dst.ips.trim() ? { ips: d.dst.ips.split(/[\s,]+/).filter(Boolean) } : {}), ...(d.dst.port.trim() ? { port: d.dst.port.replace(/\s+/g, '') } : {}) },
})

/** What a rule changes: the zone's way to the first address and port it
 *  names, before it and with it. */
export function effect(fw: Firewall, d: PolicyDraft) {
  const ip = d.dst.ips.split(/[\s,]+/).find(Boolean)
  const port = Number(d.dst.port.split(/[,-]/)[0]) || undefined
  if (!d.src.zone || !d.dst.zone) return null
  const flow = { src: d.src.zone, dst: d.dst.zone, dstIP: ip, port, protocol: d.protocol === 'udp' ? 'udp' as const : d.protocol === 'icmp' ? 'icmp' as const : 'tcp' as const }
  const say = (r: ReturnType<typeof evaluate>) => r.verdict === 'allow' ? 'allowed' : r.verdict === 'block' ? 'blocked' : r.verdict === 'conflict' ? 'allowed and blocked' : r.fallback === 'allow' ? "allowed (UniFi's default)" : r.fallback === 'block' ? "blocked (UniFi's default)" : "up to UniFi's default"
  const now = evaluate(fw, flow), next = evaluate({ ...fw, policies: [...fw.policies, asPolicy(d)] }, flow)
  return { to: `${ip ?? d.dst.zone}${port ? ` :${port}` : ''}`, now: say(now), next: say(next), by: now.matches.map(m => m.name) }
}

function PolicyEditor({ l, setL, fw }: { l: PolicyLoose; setL: (l: Loose) => void; fw?: Firewall }) {
  const d = l.d
  const zones = fw ? zoneNames(fw) : []
  const set = (p: Partial<PolicyDraft>) => setL(withPolicyID({ ...l, d: { ...d, ...p } }))
  const ports = d.protocol !== 'all' && d.protocol !== 'icmp'
  const fx = fw ? effect(fw, d) : null
  return (
    <>
      <Field label="Do">
        <div className="seg">
          {(['ALLOW', 'BLOCK', 'REJECT'] as const).map(a => <button key={a} type="button" className={d.action === a ? 'on' : ''} onClick={() => set({ action: a })}>{a.toLowerCase()}</button>)}
        </div>
      </Field>
      <div className="row2">
        <Field label="From zone">
          <select aria-label="From zone" value={d.src.zone} onChange={e => set({ src: { ...d.src, zone: e.target.value } })}>
            <option value="">pick a zone…</option>
            {zones.map(z => <option key={z} value={z}>{z}</option>)}
          </select>
        </Field>
        <Field label="From addresses" hint="empty: the whole zone">
          <input aria-label="From addresses" value={d.src.ips} placeholder="any" spellCheck={false} onChange={e => set({ src: { ...d.src, ips: e.target.value } })} />
        </Field>
      </div>
      <div className="row2">
        <Field label="To addresses" hint="empty: the whole zone">
          <input aria-label="To addresses" value={d.dst.ips} placeholder="192.0.2.10" spellCheck={false} onChange={e => {
            const ips = e.target.value
            const first = ips.split(/[\s,]+/).find(Boolean)
            const z = fw && first ? zoneOfIP(fw, first) : undefined
            set({ dst: { ...d.dst, ips, zone: z ?? d.dst.zone } })
          }} />
        </Field>
        <Field label="To zone">
          <select aria-label="To zone" value={d.dst.zone} onChange={e => set({ dst: { ...d.dst, zone: e.target.value } })}>
            <option value="">pick a zone…</option>
            {zones.map(z => <option key={z} value={z}>{z}</option>)}
          </select>
        </Field>
      </div>
      <div className="row2">
        <Field label="Protocol">
          <select aria-label="Protocol" value={d.protocol} onChange={e => set({ protocol: e.target.value as PolicyDraft['protocol'] })}>
            <option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp_udp">TCP + UDP</option><option value="all">any</option><option value="icmp">ICMP (ping)</option>
          </select>
        </Field>
        <Field label="Ports" hint={ports ? 'empty: every port' : 'only with TCP or UDP'}>
          <input aria-label="Ports" value={d.dst.port} disabled={!ports} placeholder="443" onChange={e => set({ dst: { ...d.dst, port: e.target.value.trim() } })} />
        </Field>
      </div>
      <div className="row2">
        <Field label="Name" hint="as the router shows it"><input aria-label="Name" value={d.name} placeholder="IoT to Home Assistant" onChange={e => set({ name: e.target.value })} /></Field>
        <Field label="Object name"><input aria-label="Object name" value={d.id} spellCheck={false} onChange={e => setL({ ...l, idTouched: true, d: { ...d, id: typingID(e.target.value) } })} /></Field>
      </div>
      {fx && (
        <div className="route mono">
          <span className="hop lan">{d.src.zone}</span><i>→</i><span className="hop">{fx.to}</span>
          <span className="dim">now {fx.now}{fx.by.length ? ` by ${fx.by.join(', ')}` : ''}; with this rule {fx.next}</span>
        </div>
      )}
      {!fw && <p className="sec-note">The console can't read the router's firewall here: it can't say what this rule changes.</p>}
    </>
  )
}
