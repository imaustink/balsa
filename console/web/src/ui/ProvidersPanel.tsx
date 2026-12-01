import type { Snapshot } from '../lib/api'
import { linkOK, providerHue, providerOK } from '../lib/providers'
import { IconClose } from './icons'

interface Props {
  snap: Snapshot
  onSelect: (ns: string) => void
  onOpenBackups: () => void
  onClose: () => void
}

/** Everything outside the cluster its controllers talk to, and how. */
export function ProvidersPanel({ snap, onSelect, onOpenBackups, onClose }: Props) {
  const ps = snap.providers ?? []
  const links = ps.flatMap(p => p.links)
  const failing = links.filter(l => !linkOK(l)).length
  const buckets = snap.backups?.targets ?? []
  return (
    <aside className="inspector providers-panel" style={{ '--hue': 32 } as React.CSSProperties}>
      <div className="insp-glow" />
      <header className="insp-head">
        <div>
          <div className="eyebrow">OUTSIDE THE CLUSTER</div>
          <h2>What the controllers talk to</h2>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconClose /></button>
      </header>

      <div className="insp-stats">
        <div><span>providers</span><b>{ps.length}</b></div>
        <div><span>connections</span><b>{links.length}</b></div>
        <div><span>failing</span><b style={{ color: failing ? 'var(--bad)' : undefined }}>{failing}</b></div>
        <div><span>buckets</span><b>{buckets.length}</b></div>
      </div>

      {ps.length === 0 && (
        <p className="insp-note">
          No controller found talking to a service outside the cluster. The console recognizes external-dns, cert-manager's ACME issuers,
          AWS Controllers for Kubernetes, Crossplane providers and External Secrets stores; for anything else, annotate the controller's pods
          with <span className="mono">balsa.imaustink.github.io/provider</span>.
        </p>
      )}

      {ps.map(p => (
        <section key={p.id} className="insp-sec prov-sec" data-provider={p.id}>
          <h3 style={{ color: `hsl(${providerHue(p.id)} 100% 70%)` }}>{p.name} <span>{providerOK(p) ? `${p.links.length} connection${p.links.length === 1 ? '' : 's'}` : 'failing'}</span></h3>
          {p.links.map(l => (
            <div key={l.namespace + l.controller + l.service} className="fw-row prov-row" data-ok={linkOK(l)}>
              <div className="grow">
                <div className="fw-main"><b>{l.service}</b><span className="arrow">⟵</span><span className="mono">{l.namespace ? `${l.namespace}/` : ''}{l.controller}</span></div>
                {l.what && <div className="dim small">{l.what}</div>}
                {!linkOK(l) && <div className="app-msg">{l.error || 'not ready'}</div>}
              </div>
              {l.namespace && <button className="link" onClick={() => onSelect(l.namespace)}>Inspect</button>}
            </div>
          ))}
        </section>
      ))}

      {buckets.length > 0 && (
        <section className="insp-sec">
          <h3>Backups <span>{buckets.map(b => `${b.provider}, s3://${b.bucket}`).join('; ')}</span></h3>
          <button className="link" onClick={onOpenBackups}>Every backup</button>
        </section>
      )}
    </aside>
  )
}
