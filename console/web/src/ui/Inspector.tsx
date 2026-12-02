import type { Snapshot } from '../lib/api'
import { ago, appHealth, fileShape, fmtBytes, fmtCPU, forwards, healthColor, type Unit } from '../lib/model'
import { controllerLabel, describeSchedule, jobState, jobsIn, jobWhat, jobWhere, stateWord } from '../lib/backups'
import { linkOK, linksFrom, providerHue } from '../lib/providers'
import { YamlView } from './Diff'
import { siteChecks, siteLine } from '../lib/network'
import { Copy, Dot, Pill, PodBar, SiteLight } from './hud'
import { IconClose, IconEdit, IconExternal, IconPort, IconTrash } from './icons'

interface Props {
  unit: Unit
  snap: Snapshot
  onClose: () => void
  onEdit: (section?: string) => void
  onDecommission: () => void
}

export function Inspector({ unit: u, snap, onClose, onEdit, onDecommission }: Props) {
  const argo = snap.cluster.argocdURL
  const fw = forwards(u.services)
  // Forwards the router really has (kept in git), to this app's addresses.
  const addrs = new Set(u.services.flatMap(s => s.type === 'LoadBalancer' ? s.addresses ?? [] : []))
  const routed = (snap.router?.forwards ?? []).filter(f => addrs.has(f.forwardIP))
  const lbs = u.services.filter(s => s.type === 'LoadBalancer')
  const checks = siteChecks(snap)
  const tenant = u.kind === 'tenant'
  const byo = !!u.file && fileShape(u.file).byo
  const canWrite = snap.cluster.repo.writable && !!u.file
  const canEdit = canWrite && !byo
  const statuses = [...u.pods].sort((a, b) => a.name.localeCompare(b.name)).map(p => p.status)
  return (
    <aside className="inspector" style={{ '--hue': u.hue } as React.CSSProperties}>
      <div className="insp-glow" />
      <header className="insp-head">
        <div>
          <div className="eyebrow">{u.kind === 'tenant' ? 'Tenant app' : u.kind === 'system' ? 'System' : `Platform · ${u.component ?? ''}`} · ns/{u.id}</div>
          <h2><Dot health={u.health} /> {u.label}</h2>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconClose /></button>
      </header>

      <div className="insp-stats">
        <div><span>Pods</span><b>{u.pods.filter(p => p.status === 'running').length}/{u.pods.length}</b></div>
        <div><span>CPU</span><b>{fmtCPU(u.cpu)}</b></div>
        <div><span>Memory</span><b>{fmtBytes(u.memory)}</b></div>
        <div><span>Health</span><b style={{ color: healthColor(u.health) }}>{u.health}</b></div>
      </div>
      <PodBar statuses={statuses} />

      {tenant && (
        <div className="insp-actions">
          <button className="primary" disabled={!canEdit} onClick={() => onEdit()}><IconEdit width={15} /> Reconfigure</button>
          <button disabled={!canEdit} onClick={() => onEdit('ports')}><IconPort width={15} /> Expose a port</button>
          <button className="danger ghost" disabled={!canWrite} onClick={onDecommission}><IconTrash width={15} /> Decommission</button>
        </div>
      )}
      {byo && <p className="insp-note">This app brings its own chart or manifests: change it in <span className="mono">{u.file!.path}</span> and what it points at.</p>}
      {tenant && !u.file && <p className="insp-note">No file for this app in {snap.cluster.repo.appsPath}/: it comes from another tenant repo.</p>}
      {!tenant && u.component && (
        <p className="insp-note">Platform component. Configure it in <span className="mono">cluster.yaml</span> under <span className="mono">components.{u.component}</span>.</p>
      )}

      {u.apps.length > 0 && (
        <section className="insp-sec">
          <h3>Applications</h3>
          {u.apps.map(a => (
            <div key={a.name} className="app-line">
              <Dot health={appHealth(a)} />
              <div className="grow">
                <div className="app-name">{a.name}</div>
                <div className="app-meta">
                  <Pill tone={a.sync === 'Synced' ? 'ok' : a.sync === 'OutOfSync' ? 'warn' : 'dim'}>{a.sync}</Pill>
                  <Pill tone={a.health === 'Healthy' ? 'ok' : a.health === 'Degraded' ? 'bad' : a.health === 'Progressing' ? 'warn' : 'dim'}>{a.health}</Pill>
                  {a.revision && <span className="mono dim">@{a.revision.slice(0, 7)}</span>}
                  <span className="dim">{a.resources} objects</span>
                </div>
                {a.message && <div className="app-msg">{a.message}</div>}
              </div>
              {argo && <a className="icon-btn" href={`${argo}/applications/argocd/${a.name}`} target="_blank" rel="noreferrer" title="Open in Argo CD"><IconExternal width={16} /></a>}
            </div>
          ))}
        </section>
      )}

      {(u.ingresses.length > 0 || lbs.length > 0) && (
        <section className="insp-sec">
          <h3>Endpoints</h3>
          {u.ingresses.flatMap(i => (i.hosts ?? []).map(h => (
            <div key={h} className="ep">
              <a href={`https://${h}`} target="_blank" rel="noreferrer" className="ep-host">https://{h}</a>
              <span className="ep-tags">
                {checks.has(h) && <span className="ep-check"><SiteLight check={checks.get(h)} /> {siteLine(checks.get(h)!)}</span>}
                {i.tls && <Pill tone="ok">TLS</Pill>}
                <Pill tone={i.lan ? 'accent' : 'holo'}>{i.lan ? 'LAN' : 'PUBLIC'}</Pill>
                {i.sso && <Pill tone="accent">SSO</Pill>}
              </span>
            </div>
          )))}
          {lbs.map(s => (
            <div key={s.name} className="ep">
              <span className="ep-host mono">{s.addresses?.[0] ?? (s.requested ? `${s.requested} (pending)` : 'pending…')}</span>
              <span className="ep-tags">
                <Pill tone="holo">LB</Pill>
                {(s.ports ?? []).map(p => <Pill key={p.name + String(p.port)} tone="dim">{p.port}/{p.protocol.toLowerCase()}</Pill>)}
              </span>
            </div>
          ))}
          {routed.length > 0 && (
            <div className="callout routed">
              <div className="callout-head">Router port forwards <span>on {snap.router!.name}, kept in git</span></div>
              {routed.map(f => (
                <div key={f.name + f.wanPort} className="fwd">
                  <span className="mono">WAN :{f.wanPort}/{f.protocol}</span><span className="arrow">⟶</span><span className="mono">{f.forwardIP}:{f.forwardPort || f.wanPort}</span>
                  <span className="dim small">{f.name}{!f.enabled ? ' · off' : f.ready ? '' : ' · not applied'}</span>
                </div>
              ))}
            </div>
          )}
          {routed.length === 0 && fw.length > 0 && (
            <div className="callout">
              <div className="callout-head">Router port forwards <span>{snap.router ? 'none yet: these would reach it from the internet' : 'to reach it from the internet'}</span></div>
              {fw.map((f, i) => (
                <div key={i} className="fwd">
                  <span className="mono">WAN :{f.port}/{f.proto}</span><span className="arrow">⟶</span><span className="mono">{f.to}:{f.port}</span>
                  <Copy text={`${f.proto} ${f.port} -> ${f.to}:${f.port}`} />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="insp-sec">
        <h3>Pods <span>{u.pods.length}</span></h3>
        <div className="pod-table">
          {[...u.pods].sort((a, b) => a.name.localeCompare(b.name)).map(p => (
            <div key={p.name} className="pod-row">
              <i className={`seg st-bg-${p.status}`} />
              <div className="grow">
                <div className="mono pod-name">{p.name}</div>
                <div className="dim small">{p.node || 'unscheduled'} · {p.ready}{p.restarts ? ` · ${p.restarts}↻` : ''} · {ago(p.created)}{p.reason ? ` · ${p.reason}` : ''}</div>
              </div>
              <div className="pod-use mono">{fmtCPU(p.cpu)}<br />{fmtBytes(p.memory)}</div>
              {(p.containers?.length ?? 0) > 1 && (
                <div className="pod-cs">
                  {p.containers!.map(c => (
                    <div key={c.name} className="pod-c">
                      <i className={`seg st-bg-${c.ready ? 'running' : c.state === 'waiting' && c.reason && c.reason !== 'ContainerCreating' ? 'crash' : 'starting'}`} />
                      <span className="mono">{c.name}{c.sidecar ? <em> sidecar</em> : null}</span>
                      <span className="mono dim">{fmtCPU(c.cpu)} · {fmtBytes(c.memory)}{c.memoryLimit ? ` / ${fmtBytes(c.memoryLimit)}` : ''}{c.restarts ? ` · ${c.restarts}↻` : ''}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
          {u.pods.length === 0 && <div className="dim small">No pods.</div>}
        </div>
      </section>

      {u.volumes.length > 0 && (
        <section className="insp-sec">
          <h3>Storage</h3>
          {u.volumes.map(v => (
            <div key={v.name} className="vol"><span className="mono">{v.name}</span><span className="dim">{v.size} · {v.storageClass ?? 'default'} · {v.phase}</span></div>
          ))}
        </section>
      )}

      {linksFrom(snap, u.id).length > 0 && (
        <section className="insp-sec">
          <h3>Talks to <span>outside the cluster</span></h3>
          {linksFrom(snap, u.id).map(({ p, l }) => (
            <div key={p.id + l.controller + l.service} className="vol prov-row" data-ok={linkOK(l)}>
              <span><b style={{ color: `hsl(${providerHue(p.id)} 100% 70%)` }}>{p.name}</b> <span className="mono">{l.service}</span></span>
              <span className={linkOK(l) ? 'dim' : 'st-crash'}>{linkOK(l) ? l.what || l.controller : l.error || 'not ready'}</span>
            </div>
          ))}
        </section>
      )}

      {snap.backups && (jobsIn(snap.backups, u.id).length > 0 || u.volumes.length > 0) && (() => {
        const now = Date.parse(snap.time)
        const jobs = jobsIn(snap.backups, u.id)
        return (
          <section className="insp-sec">
            <h3>Backups <span>{jobs.length ? `to ${[...new Set(jobs.map(j => jwhere(j)))].join(', ')}` : 'none'}</span></h3>
            {jobs.map(j => {
              const s = jobState(j, now)
              return (
                <div key={j.controller + j.name} className="vol bk-row" data-state={s}>
                  <span className="mono">{jobWhat(j)}</span>
                  <span className={s === 'failing' ? 'st-crash' : s === 'ok' ? 'dim' : 'st-starting'}>
                    {controllerLabel(j.controller)} · {describeSchedule(j.schedule ?? '')} · {j.lastSuccess ? `${ago(j.lastSuccess, now)} ago` : stateWord(s)}{s !== 'ok' && j.lastSuccess ? ` · ${stateWord(s)}` : ''}
                  </span>
                  {j.error && <span className="app-msg">{j.error}</span>}
                </div>
              )
            })}
            {jobs.length === 0 && <div className="dim small">Nothing here is backed up.{canEdit ? ' Add a backup to its database or volume in the forge.' : ''}</div>}
            {canEdit && <button className="link" onClick={() => onEdit('backup')}>Configure backups</button>}
          </section>
        )
        function jwhere(j: (typeof jobs)[number]) { return jobWhere(j, snap.backups!.targets).split('/')[2] }
      })()}

      {u.services.filter(s => s.type !== 'LoadBalancer').length > 0 && (
        <section className="insp-sec">
          <h3>Services</h3>
          {u.services.filter(s => s.type !== 'LoadBalancer').map(s => (
            <div key={s.name} className="vol">
              <span className="mono">{s.name}.{s.namespace}</span>
              <span className="dim">{(s.ports ?? []).map(p => `${p.port}/${p.protocol.toLowerCase()}`).join(' ')}</span>
            </div>
          ))}
        </section>
      )}

      {u.file && (
        <section className="insp-sec">
          <h3>Spec <span className="mono">{u.file.path}</span></h3>
          <YamlView text={u.file.content.replace(/\n$/, '')} />
        </section>
      )}
    </aside>
  )
}
