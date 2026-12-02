import type { AppFile, RepoState, Snapshot } from '../lib/api'
import { ago } from '../lib/model'
import { Diff } from '../ui/Diff'
import { Panel, Pill } from '../ui/hud'
import { IconExternal, IconGit } from '../ui/icons'

export function Staged({ snap, repo }: { snap: Snapshot; repo: RepoState | null }) {
  const all = [...(repo?.apps ?? []), ...(repo?.forwards ?? []), ...(repo?.policies ?? []), ...(repo?.dns ? [repo.dns] : [])]
  const files = new Map<string, AppFile>(all.map(f => [f.path, f]))
  const props = repo?.proposals ?? []
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">GitOps · {snap.cluster.repo.url.replace(/^https:\/\//, '')} → {snap.cluster.repo.branch}</div>
          <h1>Staged changes</h1>
          <p className="lede">Pull requests the console opened. Nothing reaches the cluster until one is merged: then Argo CD syncs it.</p>
        </div>
      </div>
      {repo?.error && <div className="err-line">Config repo: {repo.error}</div>}
      {props.length === 0 && (
        <Panel className="empty-panel">
          <div className="empty-icon"><IconGit width={40} /></div>
          <div>Nothing staged. Changes you make in the Forge show up here as pull requests.</div>
        </Panel>
      )}
      <div className="prs">
        {props.map(p => (
          <Panel key={p.number} tone="holo" className="pr" title={<><span className="holo-text">#{p.number}</span> {p.title}</>}
            right={<a className="icon-btn" href={p.url} target="_blank" rel="noreferrer" title="Open on GitHub"><IconExternal width={16} /></a>}>
            <div className="pr-meta">
              <span className="mono">{p.branch}</span>
              {p.author && <span>by {p.author}</span>}
              <span>{ago(p.created)} ago</span>
              {p.checks && <Pill tone={p.checks === 'success' ? 'ok' : p.checks === 'failure' ? 'bad' : 'warn'}>checks: {p.checks}</Pill>}
            </div>
            {p.changes.map(c => {
              const cur = files.get(c.path)?.content ?? ''
              return <Diff key={c.path} path={c.path + (c.delete ? ' (deleted)' : !cur ? ' (new)' : '')} before={cur} after={c.delete ? '' : c.content ?? ''} />
            })}
          </Panel>
        ))}
      </div>
    </div>
  )
}
