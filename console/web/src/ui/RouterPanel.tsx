import { useMemo, useState } from 'react'
import type { Forward, RepoState, Snapshot } from '../lib/api'
import {
  canWriteForwards, forwardFile, forwardIssues, forwardPath, forwardTargets, forwardYAML, fwdTargetLabel,
  slugID, stagedForwards, typingID, type ForwardDraft, type Proto,
} from '../lib/forwards'
import { fmtRate } from '../lib/network'
import { StageModal } from '../ui/StageModal'
import { Pill } from './hud'
import { IconClose, IconPlus, IconTrash } from './icons'

interface Props {
  snap: Snapshot
  repo: RepoState | null
  onClose: () => void
  onStaged: () => void
}

type Stage = { title: string; body: string; changes: { path: string; content?: string; delete?: boolean; before?: string }[]; danger?: boolean }

/** The router: its port forwards, and a way to add or remove one through a
 *  pull request, like everything else. */
export function RouterPanel({ snap, repo, onClose, onStaged }: Props) {
  const router = snap.router
  const wan = snap.network?.wan
  const targets = useMemo(() => forwardTargets(snap.services ?? [], snap.nodes ?? []), [snap.services, snap.nodes])
  const writable = canWriteForwards(snap.cluster.repo, router)
  const staged = stagedForwards(repo?.proposals ?? [], snap.cluster.repo)
  const [adding, setAdding] = useState(false)
  const [stage, setStage] = useState<Stage | null>(null)

  const remove = (f: Forward) => {
    const file = forwardFile(repo, f.id)!
    setStage({
      danger: true,
      title: `Remove port forward ${f.name}`,
      body: `Removes the router's port forward **${f.name}**: WAN :${f.wanPort}/${f.protocol} to ${f.forwardIP}${f.forwardPort ? ':' + f.forwardPort : ''}.\n\nOnce merged, the operator removes it from the router, closing the port.`,
      changes: [{ path: file.path, delete: true, before: file.content }],
    })
  }

  return (
    <aside className="inspector router-panel" style={{ '--hue': 200 } as React.CSSProperties}>
      <div className="insp-glow" />
      <header className="insp-head">
        <div>
          <div className="eyebrow">Router{router?.address ? ` · ${router.address.replace(/^https?:\/\//, '')}` : ''}</div>
          <h2>{router?.name ?? 'Router'}</h2>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconClose /></button>
      </header>

      {!router && (
        <p className="insp-note">
          The console doesn't know this router's port forwards: they aren't kept in the cluster, or it isn't pointed at them
          (<span className="mono">BALSA_ROUTER_FORWARDS</span>). Websites come in through the ingress; other ports need forwarding on the router by hand.
        </p>
      )}

      {router && (
        <>
          <div className="insp-stats">
            <div><span>Status</span><b style={{ color: router.ready ? 'var(--ok)' : 'var(--warn)' }}>{router.ready ? 'in sync' : 'not ready'}</b></div>
            <div><span>Forwards</span><b>{router.forwards.length}</b></div>
            <div><span>Version</span><b>{router.version ?? '—'}</b></div>
            <div><span>Staged</span><b>{staged.length}</b></div>
          </div>
          {wan && (
            <div className="kv wan-line">
              <span>Internet</span>
              <b>
                <span style={{ color: wan.up ? 'var(--ok)' : 'var(--bad)' }}>{wan.up ? 'up' : 'down'}</span>
                <span className="mono dim"> · ↓{fmtRate(wan.downloadBps)} ↑{fmtRate(wan.uploadBps)}{wan.latencyMs !== undefined ? ` · ${wan.latencyMs} ms` : ''}{wan.isp ? ` · ${wan.isp}` : ''}</span>
                {' '}<a href="#/network">network</a>
              </b>
            </div>
          )}

          <section className="insp-sec">
            <h3>Port forwards <span>from the internet</span></h3>
            {router.forwards.map(f => {
              const file = forwardFile(repo, f.id)
              const removing = staged.some(s => s.id === f.id && s.deleting)
              return (
                <div key={f.id} className={`fw-row ${!f.enabled ? 'off' : ''}`}>
                  <div className="grow">
                    <div className="fw-main">
                      <b className="mono">:{f.wanPort}{f.forwardPort ? `→${f.forwardPort}` : ''}</b>
                      <span className="mono dim">{f.protocol.replace('tcp_udp', 'tcp+udp')}</span>
                      <span className="arrow">⟶</span>
                      <span className="mono">{f.forwardIP}</span>
                    </div>
                    <div className="dim small">
                      {f.name} · {fwdTargetLabel(f, targets)} · {file ? 'staged by the console' : 'kept elsewhere in git'}
                    </div>
                    {f.message && <div className="app-msg">{f.message}</div>}
                  </div>
                  {removing ? <Pill tone="holo">removing</Pill>
                    : !f.enabled ? <Pill tone="dim">off</Pill>
                      : f.ready ? <Pill tone="ok">live</Pill> : <Pill tone="warn">not applied</Pill>}
                  {file && writable && !removing && (
                    <button className="icon-btn" title="Remove this forward (a pull request)" onClick={() => remove(f)}><IconTrash width={15} /></button>
                  )}
                </div>
              )
            })}
            {staged.filter(s => !s.deleting && !router.forwards.some(f => f.id === s.id)).map(s => (
              <div key={s.id} className="fw-row staged">
                <div className="grow">
                  <div className="fw-main"><b className="mono">:{s.wanPort ?? '?'}</b><span className="arrow">⟶</span><span className="mono">{s.forwardIP ?? '?'}</span></div>
                  <div className="dim small">{s.id} · waiting for PR <a href={s.proposal.url} target="_blank" rel="noreferrer">#{s.proposal.number}</a></div>
                </div>
                <Pill tone="holo">staged</Pill>
              </div>
            ))}
          </section>

          {writable ? (
            adding
              ? <ForwardForm snap={snap} onCancel={() => setAdding(false)} onStage={(d, why) => setStage({
                  title: `Forward :${d.wanPort} to ${d.forwardIP}`,
                  body: `Adds a router port forward, **${d.name || d.id}**: WAN :${d.wanPort}/${d.protocol} to ${d.forwardIP}:${d.forwardPort || d.wanPort}${why ? ` (${why})` : ''}.\n\nOnce merged, the operator applies it to the router: it's reachable from the internet.`,
                  changes: [{ path: forwardPath(snap.cluster.repo, d.id), content: forwardYAML(router, d, why ? `For ${why}.` : '') }],
                })} />
              : <button className="primary" onClick={() => setAdding(true)}><IconPlus width={15} /> New port forward</button>
          ) : (
            <p className="insp-note">
              {!snap.cluster.repo.writable ? `Read-only: ${snap.cluster.repo.readOnly ?? 'the console can\'t stage changes'}.`
                : !router.template ? 'No forwards yet to copy settings from.'
                  : <>To add forwards here, give the console a folder for them in the config repo (<span className="mono">BALSA_ROUTER_FORWARDS_PATH</span>).</>}
            </p>
          )}
        </>
      )}

      {stage && (
        <StageModal title={stage.title} body={stage.body} changes={stage.changes} danger={stage.danger} demo={snap.cluster.demo}
          onClose={() => { setStage(null) }} onDone={() => { setAdding(false); onStaged() }} />
      )}
    </aside>
  )
}

function ForwardForm({ snap, onCancel, onStage }: { snap: Snapshot; onCancel: () => void; onStage: (d: ForwardDraft, why: string) => void }) {
  const targets = useMemo(() => forwardTargets(snap.services ?? [], snap.nodes ?? []), [snap.services, snap.nodes])
  const [d, setD] = useState<ForwardDraft>({ id: '', name: '', protocol: 'tcp', wanPort: '', forwardIP: '', forwardPort: '' })
  const [idTouched, setIdTouched] = useState(false)
  const [custom, setCustom] = useState(false)
  const target = targets.find(t => t.ip === d.forwardIP)
  const set = (p: Partial<ForwardDraft>) => setD(x => {
    const n = { ...x, ...p }
    // The target as it is after this change, not before it.
    const t = targets.find(x => x.ip === n.forwardIP)
    if (!idTouched) n.id = slugID(`${n.name || t?.label.split('/').pop() || 'forward'}-${n.wanPort}`)
    return n
  })
  const issues = d.wanPort || d.forwardIP ? forwardIssues(d, snap.router) : []
  return (
    <div className="fw-form">
      <div className="sub-head">New port forward <span>a pull request; reachable once merged</span></div>
      <label className="field"><span className="f-label">To<i>a LoadBalancer or node, or any LAN address</i></span>
        <select value={custom ? '__custom' : target ? d.forwardIP : ''} onChange={e => {
          setCustom(e.target.value === '__custom')
          const t = targets.find(x => x.ip === e.target.value)
          const p = t?.ports[0]
          set({ forwardIP: e.target.value === '__custom' ? '' : e.target.value, ...(p ? { wanPort: String(p.port), protocol: p.protocol.toLowerCase() === 'udp' ? 'udp' : 'tcp' } : {}) })
        }}>
          <option value="">pick a target…</option>
          {targets.map(t => <option key={t.ip + t.label} value={t.ip}>{t.label} · {t.ip}{t.ports.length ? ` · ${t.ports.map(p => p.port).join(', ')}` : ''}</option>)}
          <option value="__custom">another address…</option>
        </select>
      </label>
      {custom && <label className="field"><span className="f-label">Address</span><input value={d.forwardIP} placeholder="192.0.2.50" onChange={e => set({ forwardIP: e.target.value.trim() })} /></label>}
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
        <label className="field"><span className="f-label">WAN port</span><input value={d.wanPort} placeholder="25565" onChange={e => set({ wanPort: e.target.value.trim() })} /></label>
        <label className="field"><span className="f-label">To port<i>empty: same</i></span><input value={d.forwardPort} placeholder={d.wanPort || 'same'} onChange={e => set({ forwardPort: e.target.value.trim() })} /></label>
        <label className="field"><span className="f-label">Protocol</span>
          <select value={d.protocol} onChange={e => set({ protocol: e.target.value as Proto })}>
            <option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp_udp">TCP + UDP</option>
          </select>
        </label>
      </div>
      <div className="row2">
        <label className="field"><span className="f-label">Name<i>as the router shows it</i></span><input value={d.name} placeholder="Minecraft" onChange={e => set({ name: e.target.value })} /></label>
        <label className="field"><span className="f-label">Object name</span><input value={d.id} spellCheck={false} onChange={e => { setIdTouched(true); setD(x => ({ ...x, id: typingID(e.target.value) })) }} /></label>
      </div>
      {issues.map(i => <div key={i} className="issue error">✕ {i}</div>)}
      <div className="modal-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!d.wanPort || !d.forwardIP || issues.length > 0} onClick={() => onStage(d, target?.label ?? '')}>Stage pull request</button>
      </div>
    </div>
  )
}
