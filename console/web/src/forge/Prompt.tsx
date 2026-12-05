import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Snapshot } from '../lib/api'
import { poolAddresses, usedAddresses } from '../lib/ip'
import { Copy } from '../ui/hud'
import { IconPlus, IconTrash } from '../ui/icons'
import { buildTree, KINDS, lbPorts, nodeOfIssue, unique, walk, type Inet, type InetRow, type Node } from './components'
import { Field, IssueLine, Seg, Stepper, Toggle } from './controls'
import { KindIcon } from './icons'
import { DB_BACKUP, VOLUME_GROUP, effHost, reloadWatches, suggestAddress, validate, type Ctx as VCtx, type PortSpec, type Spec } from './spec'
import { describeSchedule } from '../lib/backups'

interface Props {
  mode: 'add' | 'edit'
  nodeId: string
  spec: Spec
  inet: Inet
  snap: Snapshot
  vctx: VCtx
  editingApp: boolean
  rowsFor: (sp: Spec, inet: Inet) => InetRow[]
  /** What's wrong with the router forwards this spec needs. */
  fwdIssues: (sp: Spec, inet: Inet) => string[]
  onSave: (sp: Spec, inet: Inet) => void
  onCancel: () => void
  onRemove?: () => void
  /** What removing it means, shown before it goes. */
  removeNote?: string
  /** The console can write router forwards. */
  canForward?: boolean
}

/** Configures one component: when it's added, and when it's clicked. */
export function Prompt({ mode, nodeId, spec, inet, snap, vctx, editingApp, rowsFor, fwdIssues, onSave, onCancel, onRemove, removeNote, canForward = false }: Props) {
  const [removing, setRemoving] = useState(false)
  const [d, setD] = useState<Spec>(spec)
  const [di, setDi] = useState<Inet>(inet)
  const set = <K extends keyof Spec>(k: K, v: Spec[K]) => setD(s => ({ ...s, [k]: v }))
  const domain = snap.cluster.domain || 'example.com'
  const rows = useMemo(() => rowsFor(d, di), [d, di, rowsFor])
  const node = useMemo(() => {
    let found: Node | undefined
    walk(buildTree(d, rows, domain), n => { if (n.id === nodeId) found = n })
    return found
  }, [d, rows, domain, nodeId])
  const kind = node?.kind ?? (nodeId.split(':')[0] as Node['kind'])
  const info = KINDS[kind]
  // The load balancer sets up its ports too: their issues are its own.
  const issues = validate(d, vctx).filter(i => nodeOfIssue(i, d) === nodeId || (kind === 'lb' && nodeOfIssue(i, d).startsWith('port:')))
  const fwd = kind === 'forward' || kind === 'lb' || kind === 'port' ? fwdIssues(d, di) : []
  const errors = [...issues.filter(i => i.level === 'error'), ...fwd]
  // A new component's errors wait until it's added: an empty field isn't
  // wrong yet.
  const [tried, setTried] = useState(mode === 'edit')
  const shown = tried ? issues : issues.filter(i => i.level !== 'error')
  const attempt = () => { if (errors.length) setTried(true); else save() }
  const locked = node?.locked
  const save = () => {
    // Variables with no name aren't kept.
    const out = kind === 'env' ? { ...d, env: d.env.filter(e => e.key.trim()) } : d
    onSave(out, di)
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }
    addEventListener('keydown', on, true)
    return () => removeEventListener('keydown', on, true)
  }, [onCancel])

  return createPortal(
    <div className="modal-back" onClick={onCancel}>
      <div className="modal prompt" style={{ '--hue': info.hue } as React.CSSProperties} onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && !locked) attempt() }}>
        <div className="prompt-head">
          <span className="prompt-icon"><KindIcon kind={kind} width={22} /></span>
          <div>
            <div className="eyebrow">{mode === 'add' ? 'Add' : 'Configure'} · {info.label}</div>
            <h2>{mode === 'add' ? `New ${info.label.toLowerCase()}` : node?.title ?? info.label}</h2>
            <div className="dim small">{info.hint}</div>
          </div>
        </div>

        <div className="prompt-body">
          {locked ? <p className="sec-note">This forward is {locked}: the console shows it but doesn't change it.</p> : (
            <Editor kind={kind} node={node} d={d} set={set} setD={setD} di={di} setDi={setDi} rows={rows} snap={snap} domain={domain} editingApp={editingApp} issues={shown} canForward={canForward} />
          )}
          {shown.filter(i => !FIELD_SHOWN.has(i.field.split('.')[0]) && !(kind === 'lb' && i.field.startsWith('ports.'))).map((x, i) => <IssueLine key={i} i={x} />)}
          {(tried ? fwd : []).map(m => <div key={m} className="issue error">✕ {m}</div>)}
        </div>

        {removing && <div className="prompt-remove">Remove this {info.label.toLowerCase()}{node?.children.length ? ', and what hangs off it' : ''}? {removeNote}</div>}
        <div className="modal-actions">
          {onRemove && mode === 'edit' && !locked && (removing
            ? <button className="danger" onClick={onRemove}><IconTrash width={14} /> Remove it</button>
            : <button className="danger ghost" onClick={() => setRemoving(true)}><IconTrash width={14} /> Remove</button>)}
          <span className="grow" />
          <button onClick={onCancel}>{locked ? 'Close' : 'Cancel'}</button>
          {!locked && <button className="primary" disabled={tried && errors.length > 0} onClick={attempt}>{mode === 'add' ? `Add ${info.label.toLowerCase()}` : 'Done'}</button>}
        </div>
      </div>
    </div>,
    document.body,
  )
}

// Fields whose issues the editor shows under the field itself.
const FIELD_SHOWN = new Set(['name', 'image', 'port', 'replicas', 'host', 'hostname', 'sso', 'oidc', 'health', 'lb', 'database', 'dbbackup', 'volbackup'])

interface EditorProps {
  kind: Node['kind']; node?: Node
  d: Spec; set: <K extends keyof Spec>(k: K, v: Spec[K]) => void; setD: (f: (s: Spec) => Spec) => void
  di: Inet; setDi: (f: (i: Inet) => Inet) => void; rows: InetRow[]
  snap: Snapshot; domain: string; editingApp: boolean; issues: ReturnType<typeof validate>; canForward: boolean
}

/** A change to one of the app's extra ports; a rename follows it onto the
 *  load balancer. */
function patchPort(s: Spec, i: number, patch: Partial<PortSpec>): Spec {
  const old = s.ports[i].name
  const ports = s.ports.map((x, j) => j === i ? { ...x, ...patch } : x)
  const lb = patch.name !== undefined && s.lb.ports.includes(old) ? { ...s.lb, ports: s.lb.ports.map(x => x === old ? patch.name! : x) } : s.lb
  return { ...s, ports, lb }
}

/** Puts a port on the load balancer or takes it off. The list is written
 *  out, so what's on it is plain in the file. */
function setOnLB(s: Spec, name: string, on: boolean): Spec {
  const cur = lbPorts(s)
  const want = on ? [...cur, name] : cur.filter(x => x !== name)
  const order = ['http', ...s.ports.map(p => p.name)]
  return { ...s, lb: { ...s.lb, ports: order.filter(x => want.includes(x)) } }
}

/** Where traffic to a port on the load balancer goes, end to end. */
function Route({ d, row, port }: { d: Spec; row?: InetRow; port: number | '' }) {
  const ip = d.lb.address.trim() || 'its address'
  return (
    <div className="route mono">
      {row?.on && <><span className="hop inet">internet :{row.wan}</span><i>→</i><span className="hop">router</span><i>→</i></>}
      <span className="hop lan">{ip}:{row?.port ?? (port || '?')}</span><i>→</i><span className="hop app">{d.name.trim() || 'app'} :{port || '?'}</span>
    </div>
  )
}

/** Opens a load-balanced port to the internet: a router forward from a WAN
 *  port to it. */
function InternetSwitch({ row, setDi }: { row: InetRow; setDi: (f: (i: Inet) => Inet) => void }) {
  if (row.existing && !row.file) return <span className="inet-ctl dim small">from WAN :{row.existing.wanPort} · kept elsewhere in git</span>
  return (
    <span className="inet-ctl">
      <Toggle on={row.on} label={`Open ${row.label} to the internet`} onChange={v => setDi(m => ({ ...m, [row.key]: { on: v, wan: row.wan } }))} />
      <span className="small">Internet</span>
      {row.on && (
        <span className="affix wan"><span>WAN :</span>
          <input aria-label={`${row.label} WAN port`} value={row.wan} onChange={e => setDi(m => ({ ...m, [row.key]: { on: true, wan: e.target.value.trim() } }))} />
        </span>
      )}
    </span>
  )
}

function Editor({ kind, node, d, set, setD, di, setDi, rows, snap, domain, editingApp, issues, canForward }: EditorProps) {
  const of = (f: string) => issues.filter(i => i.field === f || i.field.startsWith(f + '.'))
  const name = d.name.trim()
  switch (kind) {
    case 'app': return (
      <>
        <Field label="Name" hint="the namespace and the Argo CD Application" issues={of('name')}>
          <input autoFocus={!editingApp} value={d.name} disabled={editingApp} placeholder="whoami" spellCheck={false}
            onChange={e => set('name', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} />
        </Field>
        <Field label="Image" hint="repository:tag" issues={of('image')}>
          <input autoFocus={editingApp} value={d.image} placeholder="ghcr.io/example/app:1.0.0" spellCheck={false} onChange={e => set('image', e.target.value)} />
        </Field>
        <div className="row2">
          <Field label="Port" hint="it listens on" issues={of('port')}>
            <input type="number" value={d.port} onChange={e => set('port', e.target.value === '' ? '' : +e.target.value)} />
          </Field>
          <Field label="Replicas" issues={of('replicas')}><Stepper value={d.replicas} min={0} max={12} onChange={v => set('replicas', v)} /></Field>
        </div>
      </>
    )
    case 'website': return (
      <>
        <Field label="Address">
          <Seg value={d.hostMode === 'none' ? 'sub' : d.hostMode} onChange={v => set('hostMode', v)} options={[['sub', `name.${domain}`], ['full', 'Custom hostname']]} />
        </Field>
        {d.hostMode !== 'full' ? (
          <Field label="Host" issues={of('host')}>
            <div className="affix"><input autoFocus value={d.host} placeholder={name || 'app'} onChange={e => set('host', e.target.value.toLowerCase())} /><span>.{domain}</span></div>
          </Field>
        ) : (
          <Field label="Hostname" issues={of('hostname')}>
            <input autoFocus value={d.hostname} placeholder="app.example.org" onChange={e => set('hostname', e.target.value.toLowerCase())} />
          </Field>
        )}
        <Field label="Who can reach it" hint={d.exposure === 'lan' ? 'only your LAN; TLS by DNS-01' : 'the internet, through your router'}>
          <Seg value={d.exposure} onChange={v => set('exposure', v)} options={[['public', 'Public'], ['lan', 'LAN only']]} />
        </Field>
        <p className="sec-note mono">https://{d.hostMode === 'full' ? d.hostname || '…' : `${effHost(d) || '…'}.${domain}`}</p>
      </>
    )
    case 'signin': return (
      <>
        <Field label="How" hint={d.sso === 'oidc' ? 'the app signs users in itself, through a Pocket ID client' : 'oauth2-proxy in front: only signed-in users get through'} issues={of('sso')}>
          <Seg value={d.sso === 'none' ? 'proxy' : d.sso} onChange={v => set('sso', v)} options={[['proxy', 'SSO proxy'], ['oidc', 'OIDC client']]} />
        </Field>
        {d.sso === 'oidc' && (
          <div className="row2">
            <Field label="Callback paths" issues={of('oidc')}><input value={d.oidcCallbacks} onChange={e => set('oidcCallbacks', e.target.value)} /></Field>
            <Field label="Allowed groups" hint="empty: anyone"><input value={d.oidcGroups} placeholder="admins, family" onChange={e => set('oidcGroups', e.target.value)} /></Field>
          </div>
        )}
      </>
    )
    case 'health': return (
      <Field label="Path" hint="readiness and liveness probes ask it" issues={of('health')}>
        <input autoFocus value={d.healthPath} placeholder="/healthz" onChange={e => set('healthPath', e.target.value)} />
      </Field>
    )
    case 'port': {
      if (node?.index === undefined) {
        const row = rows.find(r => r.label === 'http')
        return (
          <>
            <p className="sec-note">The app's own port, :{d.port}, on the load balancer. Change the port on the App; remove this to take it off the load balancer.</p>
            {canForward && row && <div className="toggle-row small"><InternetSwitch row={row} setDi={setDi} /></div>}
            <Route d={d} row={row} port={d.port} />
          </>
        )
      }
      const i = node.index, p = d.ports[i]
      const setP = (patch: Partial<typeof p>) => setD(s => patchPort(s, i, patch))
      const onLB = d.lb.enabled && lbPorts(d).includes(p.name)
      const others = lbPorts(d).filter(x => x !== p.name)
      const row = rows.find(r => r.label === p.name)
      return (
        <>
          <div className="row2">
            <Field label="Name" hint="a DNS label"><input autoFocus value={p.name} onChange={e => setP({ name: e.target.value.toLowerCase() })} /></Field>
            <Field label="Protocol"><Seg value={p.protocol} onChange={v => setP({ protocol: v })} options={[['TCP', 'TCP'], ['UDP', 'UDP']]} /></Field>
          </div>
          <div className="row2">
            <Field label="Port" hint="the container listens on"><input type="number" value={p.port} placeholder="25565" onChange={e => setP({ port: e.target.value === '' ? '' : +e.target.value })} /></Field>
            <Field label="Service port" hint="empty: the same"><input type="number" value={p.servicePort} onChange={e => setP({ servicePort: e.target.value === '' ? '' : +e.target.value })} /></Field>
          </div>
          {d.lb.enabled ? (
            <>
              <label className="toggle-row small">
                <Toggle on={onLB} label="On the load balancer" disabled={onLB && !others.length} onChange={v => setD(s => setOnLB(s, p.name, v))} />
                <div><b>On the load balancer</b><span>{onLB && !others.length ? 'its only port: the load balancer needs one' : onLB ? `your LAN reaches it at ${d.lb.address.trim() || 'its address'}` : 'only other apps in the cluster reach it'}</span></div>
              </label>
              {onLB && canForward && row && <div className="toggle-row small"><InternetSwitch row={row} setDi={setDi} /></div>}
              {onLB && <Route d={d} row={row} port={p.port} />}
            </>
          ) : <p className="sec-note">Only other apps in the cluster reach it. To reach it from your LAN or the internet, add a load balancer to the app.</p>}
        </>
      )
    }
    case 'lb': return <LBEditor d={d} setD={setD} rows={rows} setDi={setDi} snap={snap} issues={issues} canForward={canForward} />
    case 'forward': {
      const r = node?.row ?? rows.find(x => `forward:${x.key}` === (node?.id ?? ''))
      if (!r) return null
      const lbIP = d.lb.address
      return (
        <>
          <Field label="From WAN port" hint="what the internet connects to">
            <input autoFocus value={di[r.key]?.wan ?? r.wan} onChange={e => setDi(m => ({ ...m, [r.key]: { on: true, wan: e.target.value.trim() } }))} />
          </Field>
          <p className="sec-note mono">WAN :{di[r.key]?.wan ?? r.wan}/{r.proto.toLowerCase()} ⟶ {lbIP || 'the load balancer'}:{r.port} ({r.label})</p>
        </>
      )
    }
    case 'postgres': return (
      <>
        <p className="sec-note">CloudNativePG. <span className="mono">DATABASE_URL</span> lands in the app's environment. {d.database.backup.enabled ? 'Backed up to the backup bucket: its Backup says when.' : 'Not backed up: add a Backup to it.'}</p>
        <div className="row2">
          <Field label="Size" issues={of('database')}><input autoFocus value={d.database.size} onChange={e => set('database', { ...d.database, size: e.target.value })} /></Field>
          <Field label="Instances" hint="2+: a standby on another node"><Stepper value={d.database.instances} min={1} max={5} onChange={v => set('database', { ...d.database, instances: v })} /></Field>
        </div>
      </>
    )
    case 'volume': {
      const i = node!.index!, v = d.volumes[i]
      const setV = (patch: Partial<typeof v>) => set('volumes', d.volumes.map((x, j) => j === i ? { ...x, ...patch } : x))
      return (
        <>
          <div className="row2">
            <Field label="Name"><input autoFocus value={v.name} onChange={e => setV({ name: e.target.value.toLowerCase() })} /></Field>
            <Field label="Size"><input value={v.size} placeholder="1Gi" onChange={e => setV({ size: e.target.value })} /></Field>
          </div>
          <Field label="Mount path"><input value={v.mountPath} placeholder="/data" onChange={e => setV({ mountPath: e.target.value })} /></Field>
          <p className="sec-note">ReadWriteOnce, on Longhorn. Never pruned or deleted by Argo CD.{d.replicas > 1 ? ' One replica can use it at a time.' : ''}</p>
        </>
      )
    }
    // Only this backup's issues reach the prompt.
    case 'backup': return node ? <BackupEditor d={d} setD={setD} snap={snap} nodeId={node.id} issues={issues} /> : null
    case 'env': return (
      <>
        {d.env.map((e, i) => (
          <div className="port-row" key={i}>
            <input className="w-key" autoFocus={i === d.env.length - 1} value={e.key} placeholder="LOG_LEVEL" onChange={ev => set('env', d.env.map((x, j) => j === i ? { ...x, key: ev.target.value } : x))} />
            <span className="eq">=</span>
            <input className="w-val" value={e.value} placeholder="info" onChange={ev => set('env', d.env.map((x, j) => j === i ? { ...x, value: ev.target.value } : x))} />
            <button className="icon-btn" title="Remove" onClick={() => set('env', d.env.filter((_, j) => j !== i))}><IconTrash width={15} /></button>
          </div>
        ))}
        <button className="add-btn" onClick={() => set('env', [...d.env, { key: '', value: '' }])}><IconPlus width={14} /> Variable</button>
        <p className="sec-note">In git, for anyone to read. Passwords and tokens go in a Secret.</p>
      </>
    )
    case 'secret': {
      const i = node!.index!, k = d.secretEnv[i]
      return (
        <>
          <Field label="Secret store key" hint="every property becomes a variable">
            <div className="affix"><span>secret/</span><input autoFocus value={k} onChange={e => set('secretEnv', d.secretEnv.map((x, j) => j === i ? e.target.value : x))} /></div>
          </Field>
          <div className="callout">Write it before merging, or the pod waits for it:
            <div className="cmd"><code>vault kv put secret/{k} KEY=value</code><Copy text={`vault kv put secret/${k} KEY=value`} /></div>
          </div>
        </>
      )
    }
    case 'reload': {
      const w = reloadWatches(d)
      return (
        <>
          <p className="sec-note">Argo CD restarts nothing when a value changes outside git. With this, Reloader restarts the app when a Secret it reads changes, so a value rotated in the secret store reaches the pods.</p>
          {w.length > 0 && (
            <div className="callout">It restarts for:
              <ul className="reload-list">{w.map(x => <li key={x} className="mono">{x}</li>)}</ul>
            </div>
          )}
          {d.volumes.length > 0 && <p className="sec-note">With a volume the app restarts by Recreate: it's down for a moment each time.</p>}
          <p className="sec-note dim">In the file: <code>reload: true</code>. For finer control, Reloader's own annotations go in <code>deploymentAnnotations</code>.</p>
        </>
      )
    }
    case 'resources': return (
      <div className="row3">
        <Field label="CPU request"><input autoFocus value={d.cpu} placeholder="50m" onChange={e => set('cpu', e.target.value)} /></Field>
        <Field label="Memory request"><input value={d.memory} placeholder="128Mi" onChange={e => set('memory', e.target.value)} /></Field>
        <Field label="Memory limit"><input value={d.memoryLimit} placeholder="256Mi" onChange={e => set('memoryLimit', e.target.value)} /></Field>
      </div>
    )
  }
  return null
}

function LBEditor({ d, setD, rows, setDi, snap, issues, canForward }: {
  d: Spec; setD: (f: (s: Spec) => Spec) => void; rows: InetRow[]; setDi: (f: (i: Inet) => Inet) => void
  snap: Snapshot; issues: ReturnType<typeof validate>; canForward: boolean
}) {
  const pools = snap.pools ?? []
  const used = usedAddresses(snap.services ?? [])
  const pool = pools.find(p => p.name === d.lb.pool) ?? pools[0]
  const addrs = pool ? poolAddresses(pool, 64) : []
  const lb = d.lb
  const on = lbPorts(d)
  const setLB = (patch: Partial<Spec['lb']>) => setD(s => ({ ...s, lb: { ...s.lb, ...patch } }))
  const addPort = () => setD(s => {
    const name = unique(s.ports.length ? 'port' : 'game', ['http', ...s.ports.map(p => p.name)])
    // Listed: a port added here is on this load balancer, and only it.
    const ports = lbPorts(s)
    return { ...s, ports: [...s.ports, { name, port: '', protocol: 'TCP', servicePort: '' }], lb: { ...s.lb, ports: [...ports, name] } }
  })
  const removePort = (i: number) => setD(s => {
    const name = s.ports[i].name
    return { ...s, ports: s.ports.filter((_, j) => j !== i), lb: { ...s.lb, ports: s.lb.ports.filter(x => x !== name) } }
  })
  const port = (name: string, i: number | null) => {
    const p = i === null ? null : d.ports[i]
    const isOn = on.includes(name)
    const only = isOn && on.length === 1
    const row = rows.find(r => r.label === name)
    return (
      <div key={i ?? 'http'} className={`lb-port ${isOn ? 'on' : ''}`}>
        <div className="lb-port-head">
          <Toggle on={isOn} label={`${name || 'port'} on the load balancer`} disabled={only} onChange={v => setD(s => setOnLB(s, name, v))} />
          {p === null ? (
            <span className="lb-port-name"><b>http</b><span className="mono">{d.port || '?'}/tcp · the app's own port</span></span>
          ) : (
            <span className="lb-port-edit">
              <input aria-label="Port name" className="mono" value={p.name} placeholder="game" onChange={e => setD(s => patchPort(s, i!, { name: e.target.value.toLowerCase() }))} />
              <input aria-label={`${p.name || 'port'} number`} type="number" value={p.port} placeholder="25565" onChange={e => setD(s => patchPort(s, i!, { port: e.target.value === '' ? '' : +e.target.value }))} />
              <select aria-label={`${p.name || 'port'} protocol`} value={p.protocol} onChange={e => setD(s => patchPort(s, i!, { protocol: e.target.value as 'TCP' | 'UDP' }))}>
                <option>TCP</option><option>UDP</option>
              </select>
              <button className="icon-btn" title={`Remove ${p.name || 'the port'}`} disabled={only} onClick={() => removePort(i!)}><IconTrash width={14} /></button>
            </span>
          )}
          <span className="grow" />
          {isOn && canForward && row && <InternetSwitch row={row} setDi={setDi} />}
        </div>
        {isOn && <Route d={d} row={row} port={p === null ? d.port : p.port} />}
        {i !== null && issues.filter(x => x.field === `ports.${i}`).map((x, k) => <IssueLine key={k} i={x} />)}
      </div>
    )
  }
  return (
    <>
      <div className="row2">
        <Field label="Pool">
          <select value={lb.pool} onChange={e => setLB({ pool: e.target.value })}>
            <option value="">any auto-assign pool</option>
            {pools.map(p => <option key={p.name} value={p.name}>{p.name} · {p.addresses.join(', ')}</option>)}
          </select>
        </Field>
        <Field label="Address" hint="empty: MetalLB picks one">
          <div className="affix">
            <input value={lb.address} placeholder="auto" onChange={e => setLB({ address: e.target.value.trim() })} />
            <button className="link" onClick={() => setLB({ address: suggestAddress(pools, snap.services ?? [], lb.pool || undefined) })}>next free</button>
          </div>
        </Field>
      </div>
      {addrs.length > 0 && (
        <div className="ipmap" title="Pool addresses: lit ones are taken">
          {addrs.map(a => {
            const owner = used.get(a)
            const mine = a === lb.address
            return <button key={a} className={`ip ${owner ? 'used' : ''} ${mine ? 'mine' : ''}`} title={`${a}${owner ? ' · ' + owner : ' · free'}`} disabled={!!owner && !mine}
              onClick={() => setLB({ address: mine ? '' : a })} />
          })}
          <span className="ipmap-legend"><i className="ip used" /> taken <i className="ip mine" /> this app <i className="ip" /> free</span>
        </div>
      )}
      <Field label="Ports" hint={canForward ? 'your LAN reaches the ones switched on; Internet adds a router forward' : 'your LAN reaches the ones switched on'} issues={issues.filter(i => i.field === 'lb')}>
        <div className="lb-ports">
          {port('http', null)}
          {d.ports.map((p, i) => port(p.name, i))}
          <button className="add-btn" onClick={addPort}><IconPlus width={14} /> Port</button>
        </div>
      </Field>
      <label className="toggle-row small">
        <Toggle on={lb.preserveSourceIP} label="Keep client IPs" onChange={v => setLB({ preserveSourceIP: v })} />
        <div><b>Keep client IPs</b><span>externalTrafficPolicy: Local. Only nodes running the app announce the address.</span></div>
      </label>
    </>
  )
}

const DB_SCHEDULES: [string, string][] = [
  ['0 30 2 * * *', 'nightly, 02:30'],
  ['0 0 */6 * * *', 'every 6 hours'],
  ['0 0 * * * *', 'hourly'],
  ['0 30 2 * * 0', 'weekly, Sunday 02:30'],
]

/** A backup of the database (schedule, how long it keeps them) or of a
 *  volume (the Longhorn job group it joins). */
function BackupEditor({ d, setD, snap, nodeId, issues }: { d: Spec; setD: (f: (s: Spec) => Spec) => void; snap: Snapshot; nodeId: string; issues: ReturnType<typeof validate> }) {
  const b = snap.backups
  const bucket = b?.targets[0]
  const where = bucket ? `${bucket.provider}, s3://${bucket.bucket}` : 'the backup bucket (backups.s3 in the cluster config)'
  const name = d.name.trim() || 'app'
  if (nodeId === 'backup:postgres') {
    const bk = d.database.backup
    const set = (patch: Partial<typeof bk>) => setD(s => ({ ...s, database: { ...s.database, backup: { ...s.database.backup, ...patch } } }))
    const preset = DB_SCHEDULES.some(([c]) => c === bk.schedule)
    return (
      <>
        <Field label="When" hint={preset ? undefined : describeSchedule(bk.schedule)} issues={issues}>
          <div className="chips">
            {DB_SCHEDULES.map(([c, label]) => <button key={c} className={`chip ${bk.schedule === c ? 'on' : ''}`} onClick={() => set({ schedule: c })}>{label}</button>)}
          </div>
        </Field>
        <div className="row2">
          <Field label="Schedule" hint="cron, six fields: seconds first"><input className="mono" value={bk.schedule} onChange={e => set({ schedule: e.target.value })} /></Field>
          <Field label="Keep for" hint="30d, 4w, 6m"><input autoFocus value={bk.retention} placeholder={DB_BACKUP.retention} onChange={e => set({ retention: e.target.value.trim() })} /></Field>
        </div>
        <p className="sec-note">A base backup on this schedule, and the write-ahead log archived as it's written, so it restores to any moment in the last {bk.retention || DB_BACKUP.retention}. To {where}, under <span className="mono">cnpg/{name}</span>.</p>
      </>
    )
  }
  const i = +nodeId.split(':')[2]
  const v = d.volumes[i]
  const [group, setGroup] = useState(v?.backup ?? VOLUME_GROUP)
  if (!v) return null
  const jobs = [...new Map((b?.jobs ?? []).filter(j => j.controller === 'longhorn' && j.via).map(j => [j.via!, j])).values()]
  return (
    <>
      <Field label="Recurring job group" hint="empty: backup, balsa's nightly job" issues={issues}>
        {/* Empty while typing means the default group: the backup stays. */}
        <input autoFocus className="mono" value={group} placeholder={VOLUME_GROUP} onChange={e => {
          const g = e.target.value.trim().toLowerCase()
          setGroup(g)
          setD(s => ({ ...s, volumes: s.volumes.map((x, j) => j === i ? { ...x, backup: g || VOLUME_GROUP } : x) }))
        }} />
      </Field>
      {jobs.length > 0 && (
        <div className="sec-note">Longhorn's backup jobs here: {jobs.map(j => <span key={j.via} className="mono">{j.via} ({describeSchedule(j.schedule ?? '')}{j.retention ? `, keeps ${j.retention}` : ''}) </span>)}</div>
      )}
      <p className="sec-note">Group <span className="mono">backup</span> is balsa's <span className="mono">nightly-backups</span> (longhorn-config). The volume <span className="mono">{name}-{v.name}</span> goes to {where}, under <span className="mono">longhorn/</span>.</p>
    </>
  )
}
