import type { BackupJob, Snapshot } from '../lib/api'
import { controllerLabel, describeSchedule, jobState, jobWhat, jobWhere, stateWord, type BackupState } from '../lib/backups'
import { ago } from '../lib/model'
import { IconClose } from './icons'

interface Props {
  snap: Snapshot
  /** Tenant apps the forge can edit, by namespace: their backups get a
   *  Configure button. */
  editable: Map<string, string>
  onConfigure: (app: string) => void
  onClose: () => void
}

const stateColor = (s: BackupState) => (s === 'ok' ? 'var(--ok)' : s === 'failing' ? 'var(--bad)' : s === 'suspended' ? 'var(--dim)' : 'var(--warn)')

/** Every backup: where it goes, who copies it, and how the last run went. */
export function BackupsPanel({ snap, editable, onConfigure, onClose }: Props) {
  const b = snap.backups
  const now = Date.parse(snap.time)
  const jobs = b?.jobs ?? []
  const states = jobs.map(j => jobState(j, now))
  const bad = states.filter(s => s === 'failing').length
  const late = states.filter(s => s === 'late' || s === 'never').length
  const byController = new Map<string, BackupJob[]>()
  for (const j of jobs) byController.set(j.controller, [...(byController.get(j.controller) ?? []), j])

  return (
    <aside className="inspector backups-panel" style={{ '--hue': 152 } as React.CSSProperties}>
      <div className="insp-glow" />
      <header className="insp-head">
        <div>
          <div className="eyebrow">Backups{b?.targets.length ? ` · ${[...new Set(b.targets.map(t => t.provider))].join(', ')}` : ''}</div>
          <h2>{b?.targets.length === 1 ? `s3://${b.targets[0].bucket}` : 'Backups'}</h2>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconClose /></button>
      </header>

      {!b && (
        <p className="insp-note">
          No backup system found: neither Longhorn's recurring jobs, CloudNativePG, nor a CronJob marked as a backup
          (<span className="mono">balsa.imaustink.github.io/backup</span>).
        </p>
      )}

      {b && (
        <>
          <div className="insp-stats">
            <div><span>Backups</span><b>{jobs.length}</b></div>
            <div><span>Failing</span><b style={{ color: bad ? 'var(--bad)' : undefined }}>{bad}</b></div>
            <div><span>Late</span><b style={{ color: late ? 'var(--warn)' : undefined }}>{late}</b></div>
            <div><span>Buckets</span><b>{b.targets.length}</b></div>
          </div>

          <section className="insp-sec">
            <h3>Where they go <span>object storage</span></h3>
            {b.targets.map(t => (
              <div key={t.id} className="fw-row">
                <div className="grow">
                  <div className="fw-main"><b>{t.provider}</b><span className="mono">s3://{t.bucket}</span></div>
                  {t.endpoint && <div className="dim small mono">{t.endpoint}</div>}
                  {t.error && <div className="app-msg">{t.error}</div>}
                </div>
              </div>
            ))}
            {b.targets.length === 0 && <p className="insp-note">No bucket: set <span className="mono">backups.s3</span> in the cluster config.</p>}
          </section>

          {[...byController.entries()].map(([c, list]) => (
            <section key={c} className="insp-sec">
              <h3>{controllerLabel(c)} <span>{c === 'longhorn' ? 'volumes, by recurring job' : c === 'cloudnative-pg' ? 'base backups and WAL' : 'scheduled jobs'}</span></h3>
              {list.map(j => {
                const s = jobState(j, now)
                const app = editable.get(j.namespace)
                return (
                  <div key={j.namespace + '/' + j.name} className="fw-row bk-row" data-state={s}>
                    <div className="grow">
                      <div className="fw-main">
                        <b className="mono">{j.namespace}/{j.name}</b>
                        <span className="bk-state" style={{ color: stateColor(s) }}>{stateWord(s)}</span>
                      </div>
                      <div className="dim small">
                        {jobWhat(j)} · {describeSchedule(j.schedule ?? '')}{j.via ? ` (${j.via})` : ''}{j.continuous ? ' · WAL continuously' : ''}{j.retention ? ` · keeps ${j.retention}` : ''}
                      </div>
                      <div className="dim small mono">
                        {jobWhere(j, b.targets)} · {j.lastSuccess ? `last ${ago(j.lastSuccess, now)} ago` : 'none yet'}
                      </div>
                      {j.error && <div className="app-msg">{j.error}</div>}
                    </div>
                    {app && <button className="link" onClick={() => onConfigure(app)} title="Change it in the forge (a pull request)">Configure</button>}
                  </div>
                )
              })}
            </section>
          ))}

          <p className="insp-note">
            Apps choose what's backed up in the forge: a <b>Backup</b> on a Postgres database or a volume. A backup you
            haven't restored from isn't a backup: test restores now and then.
          </p>
        </>
      )}
    </aside>
  )
}
