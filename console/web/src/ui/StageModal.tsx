import { useState } from 'react'
import { createPortal } from 'react-dom'
import { propose, type ProposeResult } from '../lib/api'
import { Diff } from './Diff'
import { IconBolt, IconExternal, IconGit, IconWarn } from './icons'

export interface StageChange { path: string; content?: string; delete?: boolean; before?: string }

/** Confirms a change and opens its pull request. */
export function StageModal({ title: t0, body: b0, changes, before, demo, onClose, onDone, danger }: {
  title: string; body: string; changes: StageChange[]; before?: string
  demo: boolean; onClose: () => void; onDone: (r: ProposeResult) => void; danger?: boolean
}) {
  const [title, setTitle] = useState(t0)
  const [body, setBody] = useState(b0)
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle')
  const [err, setErr] = useState('')
  const [res, setRes] = useState<ProposeResult | null>(null)
  const go = async () => {
    setState('sending')
    try {
      const [r] = await Promise.all([propose(title, body, changes), new Promise(ok => setTimeout(ok, 1100))])
      setRes(r); setState('done'); onDone(r)
    } catch (e) { setErr((e as Error).message); setState('error') }
  }
  // On the page itself: a panel with a backdrop filter would otherwise hold
  // this fixed overlay inside it.
  return createPortal(
    <div className="modal-back" onClick={state === 'sending' ? undefined : onClose}>
      <div className={`modal ${state}`} onClick={e => e.stopPropagation()}>
        <i className="corner tl" /><i className="corner tr" /><i className="corner bl" /><i className="corner br" />
        {state === 'done' && res ? (
          <div className="sent">
            <div className="sent-icon"><IconBolt width={34} /></div>
            <div className="eyebrow">TRANSMITTED</div>
            <h2>Pull request #{res.number} is staged</h2>
            <p>It's waiting for review on <span className="mono">{res.branch}</span>. Once you merge it, Argo CD syncs it within a few minutes and it shows up in the grid.</p>
            {demo && <p className="holo-text">Demo: it merges itself in about 45 seconds. Watch the grid.</p>}
            <div className="modal-actions">
              <a className="primary" href={res.url} target="_blank" rel="noreferrer"><IconExternal width={16} /> Open on GitHub</a>
              <button onClick={onClose}>Close</button>
            </div>
          </div>
        ) : (
          <>
            <div className="eyebrow">{danger ? 'REMOVE' : 'STAGE CHANGE'} · {changes.length} file{changes.length > 1 ? 's' : ''}</div>
            <label className="field"><span className="f-label">Title</span><input value={title} onChange={e => setTitle(e.target.value)} /></label>
            <label className="field"><span className="f-label">Description</span><textarea rows={6} value={body} onChange={e => setBody(e.target.value)} /></label>
            <div className="modal-diff">
              {changes.map(c => <Diff key={c.path} path={c.path + (c.delete ? ' (deleted)' : '')} before={c.before ?? (changes.length === 1 ? before ?? '' : '')} after={c.delete ? '' : c.content ?? ''} />)}
            </div>
            {state === 'error' && <div className="err-line"><IconWarn width={15} /> {err}</div>}
            <div className="modal-actions">
              <button onClick={onClose} disabled={state === 'sending'}>Cancel</button>
              <button className={danger ? 'danger' : 'primary'} onClick={go} disabled={state === 'sending' || !title.trim()}>
                {state === 'sending' ? <><span className="spinner" /> Transmitting…</> : <><IconGit width={16} /> {danger ? 'Stage removal' : 'Open pull request'}</>}
              </button>
            </div>
            {state === 'sending' && <div className="transmit"><i /></div>}
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
