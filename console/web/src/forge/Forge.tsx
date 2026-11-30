import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { parse } from 'yaml'
import { propose, type AppFile, type Forward, type ProposeResult, type RepoState, type Snapshot } from '../lib/api'
import { canWriteForwards, forwardFile, forwardIssues, forwardPath, forwardsTo, forwardYAML, slugID, toProto, type ForwardDraft } from '../lib/forwards'
import { poolAddresses, usedAddresses } from '../lib/ip'
import { unitHue } from '../lib/model'
import { Diff, YamlView } from '../ui/Diff'
import { Copy, Panel } from '../ui/hud'
import { IconBolt, IconExternal, IconGit, IconPlus, IconTrash, IconWarn } from '../ui/icons'
import { Blueprint } from './Blueprint'
import { effHost, emptySpec, fromValues, render, suggestAddress, validate, type Issue, type Spec } from './spec'

const SECTIONS = [
  ['identity', 'Identity'],
  ['network', 'Network'],
  ['ports', 'Ports & LB'],
  ['data', 'Data'],
  ['config', 'Config'],
  ['resources', 'Resources'],
] as const

const PRESETS: { label: string; hint: string; apply: (s: Spec) => Spec }[] = [
  { label: 'Website', hint: 'public HTTPS', apply: s => ({ ...s, hostMode: 'sub', exposure: 'public', sso: 'none' }) },
  { label: 'Private tool', hint: 'LAN + sign-in', apply: s => ({ ...s, hostMode: 'sub', exposure: 'lan', sso: 'proxy' }) },
  { label: 'Game / TCP server', hint: 'LoadBalancer ports', apply: s => ({ ...s, hostMode: 'none', sso: 'none', lb: { ...s.lb, enabled: true }, ports: s.ports.length ? s.ports : [{ name: 'game', port: 25565, protocol: 'TCP', servicePort: '' }] }) },
  { label: 'Worker', hint: 'no endpoints', apply: s => ({ ...s, hostMode: 'none', sso: 'none', lb: { ...s.lb, enabled: false } }) },
]

interface Props {
  snap: Snapshot
  files: AppFile[]
  repo: RepoState | null
  editing?: AppFile
  focusSection?: string
  takenNames: Set<string>
  onDone: (r: ProposeResult) => void
  onStaged: () => void
}

/** A port on the load balancer, and whether the router forwards it from
 *  the internet. */
export interface InetRow {
  key: string; port: number; proto: string; label: string
  existing?: Forward // a forward to it already
  file?: AppFile // the console's file for that forward
  on: boolean; wan: string
}

export function Forge({ snap, repo, editing, focusSection, takenNames, onDone, onStaged }: Props) {
  const domain = snap.cluster.domain || 'example.com'
  const initial = useMemo<Spec>(() => {
    if (!editing) return emptySpec()
    try { return fromValues((parse(editing.content) as Record<string, unknown>) ?? {}) } catch { return emptySpec() }
  }, [editing])
  const [spec, setSpec] = useState<Spec>(initial)
  const [raw, setRaw] = useState<string | null>(null) // raw YAML mode
  const [rawBase, setRawBase] = useState<string | undefined>(editing?.content)
  const [tab, setTab] = useState<'blueprint' | 'yaml' | 'diff'>('blueprint')
  const [confirm, setConfirm] = useState(false)
  useEffect(() => { setSpec(initial); setRawBase(editing?.content); setRaw(null) }, [initial, editing])

  const formRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focusSection) formRef.current?.querySelector(`#sec-${focusSection}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [focusSection])

  const set = <K extends keyof Spec>(k: K, v: Spec[K]) => setSpec(s => ({ ...s, [k]: v }))
  const hosts = useMemo(() => {
    const m = new Map<string, string>()
    for (const i of snap.ingresses ?? []) for (const h of i.hosts ?? []) m.set(h, i.namespace)
    return m
  }, [snap.ingresses])
  const ctx = { editing: !!editing, takenNames, domain, hosts, pools: snap.pools ?? [], services: snap.services ?? [] }
  const issues = useMemo(() => validate(spec, ctx), [spec, snap]) // eslint-disable-line react-hooks/exhaustive-deps
  const errors = issues.filter(i => i.level === 'error')
  const yamlText = useMemo(() => raw ?? render(spec, rawBase), [raw, spec, rawBase])
  const before = editing?.content ?? ''
  const changed = yamlText !== before
  const name = spec.name.trim()
  const hue = unitHue(name || 'new', 'tenant')
  const path = `${snap.cluster.repo.appsPath || 'apps'}/${name || '<name>'}.yaml`
  const issueFor = (f: string) => issues.filter(i => i.field === f || i.field.startsWith(f + '.'))

  // Router port forwards to the load balancer, staged with the app.
  const [inet, setInet] = useState<Record<string, { on: boolean; wan: string }>>({})
  const canForward = canWriteForwards(snap.cluster.repo, snap.router)
  const liveLB = editing ? (snap.services ?? []).filter(s => s.type === 'LoadBalancer' && s.namespace === (initial.name || editing.name)) : []
  const liveIPs = liveLB.flatMap(s => s.addresses ?? [])
  const lbIP = spec.lb.address.trim() || liveIPs[0] || ''
  const inetRows: InetRow[] = useMemo(() => {
    if (!spec.lb.enabled) return []
    const onLB = spec.lb.ports.length ? spec.lb.ports : spec.ports.map(p => p.name)
    const ports = [
      ...(onLB.includes('http') && spec.port !== '' ? [{ port: spec.port as number, proto: 'TCP', label: 'http' }] : []),
      ...spec.ports.filter(p => onLB.includes(p.name) && (p.servicePort || p.port)).map(p => ({ port: (p.servicePort || p.port) as number, proto: p.protocol, label: p.name })),
    ]
    const to = lbIP ? forwardsTo(snap.router, lbIP) : []
    return ports.map(p => {
      const key = `${p.proto}/${p.port}`
      const existing = to.find(f => +(f.forwardPort || f.wanPort) === p.port && (f.protocol === 'tcp_udp' || f.protocol === p.proto.toLowerCase()))
      const file = existing && forwardFile(repo, existing.id)
      const st = inet[key] ?? { on: !!existing, wan: existing?.wanPort ?? String(p.port) }
      return { ...p, key, existing, file, on: existing && !file ? true : st.on, wan: st.wan }
    })
  }, [spec, lbIP, snap.router, repo, inet])
  const fwChanges = useMemo(() => {
    if (!canForward || !snap.router) return { changes: [], issues: [] as string[], lines: [] as string[] }
    const changes: { path: string; content?: string; delete?: boolean; before?: string }[] = []
    const drafts: ForwardDraft[] = []
    const errs: string[] = []
    const lines: string[] = []
    const kept = new Set<string>()
    for (const r of inetRows) {
      if (r.existing && !r.file) { kept.add(r.existing.id); continue } // not ours to change
      if (!r.on) continue
      if (r.existing) kept.add(r.existing.id)
      if (r.existing && r.wan === r.existing.wanPort) continue
      if (!lbIP) { errs.push(`Forwarding ${r.label} needs a fixed address: pick one (or "next free").`); continue }
      const d: ForwardDraft = {
        id: r.existing?.id ?? slugID(`${name}-${r.label}`), name: r.existing?.name ?? `${name} ${r.label}`,
        protocol: toProto(r.proto), wanPort: r.wan, forwardIP: lbIP, forwardPort: r.wan !== String(r.port) ? String(r.port) : '',
      }
      errs.push(...forwardIssues(d, snap.router, r.existing ? [r.existing.id] : [], drafts))
      drafts.push(d)
      changes.push({ path: forwardPath(snap.cluster.repo, d.id), content: forwardYAML(snap.router, d, `For ${name}'s ${r.label} port.`), before: r.file?.content })
      lines.push(`- Router port forward: WAN :${d.wanPort}/${d.protocol} to ${lbIP}:${r.port}${r.existing ? ' (changed)' : ''}`)
    }
    // The console's forwards to this app's addresses that nothing keeps any more.
    for (const ip of new Set([...liveIPs, lbIP].filter(Boolean))) {
      for (const f of forwardsTo(snap.router, ip)) {
        const file = forwardFile(repo, f.id)
        if (!file || kept.has(f.id)) continue
        changes.push({ path: file.path, delete: true, before: file.content })
        lines.push(`- Removes the router port forward ${f.name} (WAN :${f.wanPort})`)
      }
    }
    return { changes, issues: errs, lines }
  }, [inetRows, canForward, snap.router, snap.cluster.repo, lbIP, liveIPs.join(), repo, name]) // eslint-disable-line react-hooks/exhaustive-deps
  const setRow = (key: string, v: Partial<{ on: boolean; wan: string }>) => setInet(m => {
    const r = inetRows.find(x => x.key === key)!
    return { ...m, [key]: { on: r.on, wan: r.wan, ...v } }
  })

  const enterRaw = () => { setRaw(yamlText); setTab('yaml') }
  const leaveRaw = () => {
    if (raw === null) return
    try {
      const v = (parse(raw) as Record<string, unknown>) ?? {}
      setSpec(fromValues(v)); setRawBase(raw); setRaw(null)
    } catch (e) { alert('That YAML doesn’t parse: ' + (e as Error).message) }
  }

  return (
    <div className="forge">
      <div className="forge-form" ref={formRef}>
        <div className="forge-title">
          <div>
            <div className="eyebrow">{editing ? 'RECONFIGURE' : 'FORGE'} · {path}</div>
            <h1>{editing ? <>Edit <span style={{ color: `hsl(${hue} 100% 70%)` }}>{editing.name}</span></> : 'Provision an app'}</h1>
            <p className="lede">Every change becomes a pull request against <span className="mono">{snap.cluster.repo.url.replace(/^https:\/\//, '') || 'the config repo'}</span>. Merge it and Argo CD deploys it.</p>
          </div>
        </div>

        {!editing && (
          <div className="presets">
            {PRESETS.map(p => (
              <button key={p.label} className="preset" onClick={() => setSpec(s => p.apply(s))}>
                <b>{p.label}</b><span>{p.hint}</span>
              </button>
            ))}
          </div>
        )}

        <nav className="sec-nav">
          {SECTIONS.map(([id, label]) => {
            const n = issues.filter(i => i.level === 'error' && sectionOf(i.field) === id).length
            return <a key={id} href={`#sec-${id}`} onClick={e => { e.preventDefault(); formRef.current?.querySelector(`#sec-${id}`)?.scrollIntoView({ behavior: 'smooth' }) }}>{label}{n > 0 && <em>{n}</em>}</a>
          })}
        </nav>

        <fieldset disabled={raw !== null} className={raw !== null ? 'locked' : ''}>
          {raw !== null && <div className="locked-note">Editing raw YAML. <button className="link" onClick={leaveRaw}>Back to the form</button></div>}

          <Section id="identity" title="Identity" n="01">
            <Field label="Name" hint="The namespace and the Argo CD Application." issues={issueFor('name')}>
              <input value={spec.name} disabled={!!editing} placeholder="whoami" spellCheck={false}
                onChange={e => set('name', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} />
            </Field>
            <Field label="Image" hint="repository:tag" issues={issueFor('image')}>
              <input value={spec.image} placeholder="ghcr.io/example/app:1.0.0" spellCheck={false} onChange={e => set('image', e.target.value)} />
            </Field>
            <div className="row2">
              <Field label="Port" hint="It listens on" issues={issueFor('port')}>
                <input type="number" value={spec.port} onChange={e => set('port', e.target.value === '' ? '' : +e.target.value)} />
              </Field>
              <Field label="Replicas" issues={issueFor('replicas')}>
                <Stepper value={spec.replicas} min={0} max={12} onChange={v => set('replicas', v)} />
              </Field>
            </div>
            <Field label="Health check path" hint="Readiness and liveness probes. Empty: none." issues={issueFor('health')}>
              <input value={spec.healthPath} placeholder="/healthz" onChange={e => set('healthPath', e.target.value)} />
            </Field>
          </Section>

          <Section id="network" title="Network" n="02">
            <Field label="Website">
              <Seg value={spec.hostMode} onChange={v => set('hostMode', v)} options={[['sub', `name.${domain}`], ['full', 'Custom hostname'], ['none', 'No website']]} />
            </Field>
            {spec.hostMode === 'sub' && (
              <Field label="Host" issues={issueFor('host')}>
                <div className="affix"><input value={spec.host} placeholder={name || 'app'} onChange={e => set('host', e.target.value.toLowerCase())} /><span>.{domain}</span></div>
              </Field>
            )}
            {spec.hostMode === 'full' && (
              <Field label="Hostname" issues={issueFor('hostname')}>
                <input value={spec.hostname} placeholder="app.example.org" onChange={e => set('hostname', e.target.value.toLowerCase())} />
              </Field>
            )}
            {spec.hostMode !== 'none' && (
              <>
                <Field label="Exposure" hint={spec.exposure === 'lan' ? 'Only your LAN can reach it. TLS by DNS-01.' : 'Reachable from the internet, through your router.'}>
                  <Seg value={spec.exposure} onChange={v => set('exposure', v)} options={[['public', 'Public'], ['lan', 'LAN only']]} />
                </Field>
                <Field label="Sign-in" issues={issueFor('sso')} hint={{ none: 'The app handles it, or it’s open.', proxy: 'oauth2-proxy in front: only signed-in users get through.', oidc: 'The app signs users in itself, through a Pocket ID client.' }[spec.sso]}>
                  <Seg value={spec.sso} onChange={v => set('sso', v)} options={[['none', 'None'], ['proxy', 'SSO proxy'], ['oidc', 'OIDC client']]} />
                </Field>
                {spec.sso === 'oidc' && (
                  <div className="row2">
                    <Field label="Callback paths" issues={issueFor('oidc')}><input value={spec.oidcCallbacks} onChange={e => set('oidcCallbacks', e.target.value)} /></Field>
                    <Field label="Allowed groups" hint="Empty: anyone"><input value={spec.oidcGroups} placeholder="admins, family" onChange={e => set('oidcGroups', e.target.value)} /></Field>
                  </div>
                )}
              </>
            )}
          </Section>

          <Section id="ports" title="Ports & load balancer" n="03">
            <p className="sec-note">More ports beyond <span className="mono">http</span> (:{spec.port || '?'}). They’re reachable in-cluster; put them on a LoadBalancer to reach them from your LAN, then forward them on your router for the internet.</p>
            {spec.ports.map((p, i) => (
              <div className="port-row" key={i}>
                <input className="w-name" value={p.name} placeholder="name" onChange={e => set('ports', spec.ports.map((x, j) => j === i ? { ...x, name: e.target.value.toLowerCase() } : x))} />
                <input className="w-num" type="number" value={p.port} placeholder="port" onChange={e => set('ports', spec.ports.map((x, j) => j === i ? { ...x, port: e.target.value === '' ? '' : +e.target.value } : x))} />
                <Seg small value={p.protocol} onChange={v => set('ports', spec.ports.map((x, j) => j === i ? { ...x, protocol: v } : x))} options={[['TCP', 'TCP'], ['UDP', 'UDP']]} />
                <input className="w-num" type="number" value={p.servicePort} placeholder="svc port" title="Service port (default: same)" onChange={e => set('ports', spec.ports.map((x, j) => j === i ? { ...x, servicePort: e.target.value === '' ? '' : +e.target.value } : x))} />
                <button className="icon-btn" title="Remove" onClick={() => set('ports', spec.ports.filter((_, j) => j !== i))}><IconTrash width={16} /></button>
              </div>
            ))}
            {issueFor('ports').map((x, i) => <IssueLine key={i} i={x} />)}
            <button className="add-btn" onClick={() => set('ports', [...spec.ports, { name: '', port: '', protocol: 'TCP', servicePort: '' }])}><IconPlus width={14} /> Add port</button>

            <div className={`lb-card ${spec.lb.enabled ? 'on' : ''}`}>
              <label className="toggle-row">
                <Toggle on={spec.lb.enabled} onChange={v => set('lb', { ...spec.lb, enabled: v })} />
                <div><b>LoadBalancer</b><span>A LAN address from MetalLB, for traffic that skips the ingress.</span></div>
              </label>
              {spec.lb.enabled && <LBConfig spec={spec} set={set} snap={snap} issues={issueFor('lb')}
                inet={canForward ? inetRows : null} inetIssues={fwChanges.issues} lbIP={lbIP} onInet={setRow} />}
            </div>
          </Section>

          <Section id="data" title="Data" n="04">
            <div className={`lb-card ${spec.database.enabled ? 'on' : ''}`}>
              <label className="toggle-row">
                <Toggle on={spec.database.enabled} onChange={v => set('database', { ...spec.database, enabled: v })} />
                <div><b>Postgres</b><span>CloudNativePG, nightly backups and WAL archiving to S3. <span className="mono">DATABASE_URL</span> lands in the environment.</span></div>
              </label>
              {spec.database.enabled && (
                <div className="row2">
                  <Field label="Size" issues={issueFor('database')}><input value={spec.database.size} onChange={e => set('database', { ...spec.database, size: e.target.value })} /></Field>
                  <Field label="Instances" hint="2+: a standby on another node"><Stepper value={spec.database.instances} min={1} max={5} onChange={v => set('database', { ...spec.database, instances: v })} /></Field>
                </div>
              )}
            </div>
            <div className="sub-head">Volumes <span>never pruned or deleted by Argo CD</span></div>
            {spec.volumes.map((v, i) => (
              <div className="port-row" key={i}>
                <input className="w-name" value={v.name} placeholder="data" onChange={e => set('volumes', spec.volumes.map((x, j) => j === i ? { ...x, name: e.target.value.toLowerCase() } : x))} />
                <input className="w-num" value={v.size} placeholder="1Gi" onChange={e => set('volumes', spec.volumes.map((x, j) => j === i ? { ...x, size: e.target.value } : x))} />
                <input className="w-path" value={v.mountPath} placeholder="/data" onChange={e => set('volumes', spec.volumes.map((x, j) => j === i ? { ...x, mountPath: e.target.value } : x))} />
                <button className="icon-btn" onClick={() => set('volumes', spec.volumes.filter((_, j) => j !== i))}><IconTrash width={16} /></button>
              </div>
            ))}
            {issueFor('volumes').map((x, i) => <IssueLine key={i} i={x} />)}
            <button className="add-btn" onClick={() => set('volumes', [...spec.volumes, { name: spec.volumes.length ? '' : 'data', size: '1Gi', mountPath: spec.volumes.length ? '' : '/data' }])}><IconPlus width={14} /> Add volume</button>
          </Section>

          <Section id="config" title="Config" n="05">
            <div className="sub-head">Environment <span>plain settings, in git</span></div>
            {spec.env.map((e, i) => (
              <div className="port-row" key={i}>
                <input className="w-key" value={e.key} placeholder="LOG_LEVEL" onChange={ev => set('env', spec.env.map((x, j) => j === i ? { ...x, key: ev.target.value } : x))} />
                <span className="eq">=</span>
                <input className="w-val" value={e.value} placeholder="info" onChange={ev => set('env', spec.env.map((x, j) => j === i ? { ...x, value: ev.target.value } : x))} />
                <button className="icon-btn" onClick={() => set('env', spec.env.filter((_, j) => j !== i))}><IconTrash width={16} /></button>
              </div>
            ))}
            {issueFor('env').map((x, i) => <IssueLine key={i} i={x} />)}
            <button className="add-btn" onClick={() => set('env', [...spec.env, { key: '', value: '' }])}><IconPlus width={14} /> Add variable</button>

            <div className="sub-head">Secrets <span>secret store keys: every property becomes a variable</span></div>
            {spec.secretEnv.map((k, i) => (
              <div className="port-row" key={i}>
                <span className="mono dim">vault: secret/</span>
                <input className="w-val" value={k} placeholder={`${name || 'app'}/config`} onChange={e => set('secretEnv', spec.secretEnv.map((x, j) => j === i ? e.target.value : x))} />
                <button className="icon-btn" onClick={() => set('secretEnv', spec.secretEnv.filter((_, j) => j !== i))}><IconTrash width={16} /></button>
              </div>
            ))}
            {issueFor('secretEnv').map((x, i) => <IssueLine key={i} i={x} />)}
            <button className="add-btn" onClick={() => set('secretEnv', [...spec.secretEnv, `${name || 'app'}/config`])}><IconPlus width={14} /> Add secret key</button>
            {spec.secretEnv.length > 0 && (
              <div className="callout">Write these before merging, or the pod waits for them:
                {spec.secretEnv.map(k => <div key={k} className="cmd"><code>vault kv put secret/{k} KEY=value</code><Copy text={`vault kv put secret/${k} KEY=value`} /></div>)}
              </div>
            )}
          </Section>

          <Section id="resources" title="Resources" n="06">
            <div className="row3">
              <Field label="CPU request"><input value={spec.cpu} placeholder="50m" onChange={e => set('cpu', e.target.value)} /></Field>
              <Field label="Memory request"><input value={spec.memory} placeholder="128Mi" onChange={e => set('memory', e.target.value)} /></Field>
              <Field label="Memory limit"><input value={spec.memoryLimit} placeholder="256Mi" onChange={e => set('memoryLimit', e.target.value)} /></Field>
            </div>
            {issueFor('resources').map((x, i) => <IssueLine key={i} i={x} />)}
          </Section>
        </fieldset>
        <div className="form-end" />
      </div>

      <div className="forge-preview">
        <div className="tabs">
          {(['blueprint', 'yaml', 'diff'] as const).map(t => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'diff' && !editing ? 'file' : t}</button>
          ))}
          <span className="grow" />
          {raw === null
            ? <button className="link" onClick={enterRaw}>edit raw yaml</button>
            : <button className="link" onClick={leaveRaw}>back to form</button>}
        </div>
        <div className="preview-body">
          {tab === 'blueprint' && (
            <div className="bp-wrap">
              <Blueprint spec={spec} domain={domain} hue={hue} />
              <div className="bp-legend">
                <span>{spec.hostMode !== 'none' ? 'Ingress · ' : ''}Service · Deployment{spec.lb.enabled ? ' · LoadBalancer' : ''}{spec.database.enabled ? ' · Postgres' : ''}{spec.volumes.length ? ` · ${spec.volumes.length} volume${spec.volumes.length > 1 ? 's' : ''}` : ''}{spec.hostMode !== 'none' ? ' · DNS · Certificate' : ''}</span>
              </div>
            </div>
          )}
          {tab === 'yaml' && (raw !== null
            ? <textarea className="raw" value={raw} spellCheck={false} onChange={e => setRaw(e.target.value)} />
            : <YamlView text={yamlText} />)}
          {tab === 'diff' && <Diff before={before} after={yamlText} path={path} />}
        </div>
        <div className="forge-bar">
          <div className="issues">
            {errors.length > 0
              ? <span className="bad"><IconWarn width={15} /> {errors.length} to fix · {errors[0].msg}</span>
              : fwChanges.issues.length > 0
                ? <span className="bad"><IconWarn width={15} /> {fwChanges.issues[0]}</span>
              : issues.length > 0
                ? <span className="warn"><IconWarn width={15} /> {issues[0].msg}</span>
                : <span className="ok">● Ready to stage</span>}
          </div>
          <button className="primary big" disabled={!!errors.length || !!fwChanges.issues.length || (!changed && !fwChanges.changes.length) || !snap.cluster.repo.writable} onClick={() => setConfirm(true)}
            title={!snap.cluster.repo.writable ? `Read-only: ${snap.cluster.repo.readOnly ?? "the console can't stage changes"}` : undefined}>
            <IconGit width={17} /> Stage pull request
          </button>
        </div>
      </div>

      {confirm && (
        <StageModal
          title={editing ? `Update ${name}` : `Add ${name}`}
          body={summarize(spec, domain, !!editing) + (fwChanges.lines.length ? '\n' + fwChanges.lines.join('\n') : '')}
          changes={[...(changed ? [{ path, content: yamlText, before }] : []), ...fwChanges.changes]}
          before={before}
          demo={snap.cluster.demo}
          onClose={() => setConfirm(false)}
          onDone={r => { onStaged(); onDone(r) }}
        />
      )}
    </div>
  )
}

function sectionOf(field: string) {
  const f = field.split('.')[0]
  return ({ name: 'identity', image: 'identity', port: 'identity', replicas: 'identity', health: 'identity', host: 'network', hostname: 'network', sso: 'network', oidc: 'network', ports: 'ports', lb: 'ports', database: 'data', volumes: 'data', env: 'config', secretEnv: 'config', resources: 'resources' } as Record<string, string>)[f]
}

function summarize(sp: Spec, domain: string, editing: boolean) {
  const lines: string[] = []
  lines.push(`${editing ? 'Reconfigures' : 'Adds'} **${sp.name}** (\`${sp.image}\`), ${sp.replicas} replica${sp.replicas === 1 ? '' : 's'}.`)
  lines.push('')
  if (sp.hostMode !== 'none') {
    const h = sp.hostMode === 'full' ? sp.hostname : `${effHost(sp)}.${domain}`
    lines.push(`- https://${h}: ${sp.exposure === 'lan' ? 'LAN only' : 'public'}${sp.sso === 'proxy' ? ', behind the SSO proxy' : sp.sso === 'oidc' ? ', OIDC sign-in' : ''}`)
  }
  if (sp.lb.enabled) lines.push(`- LoadBalancer ${sp.lb.address || '(address from the pool)'}: ${(sp.lb.ports.length ? sp.lb.ports : sp.ports.map(p => p.name)).join(', ')}`)
  if (sp.database.enabled) lines.push(`- Postgres, ${sp.database.size}`)
  for (const v of sp.volumes) lines.push(`- Volume ${v.name}: ${v.size} at ${v.mountPath}`)
  if (sp.secretEnv.length) lines.push(`- Secrets from: ${sp.secretEnv.map(k => '`' + k + '`').join(', ')} (write them before merging)`)
  return lines.join('\n')
}

export function StageModal({ title: t0, body: b0, changes, before, demo, onClose, onDone, danger }: {
  title: string; body: string; changes: { path: string; content?: string; delete?: boolean; before?: string }[]; before?: string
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

function LBConfig({ spec, set, snap, issues, inet, inetIssues, lbIP: liveIP, onInet }: {
  spec: Spec; set: <K extends keyof Spec>(k: K, v: Spec[K]) => void; snap: Snapshot; issues: Issue[]
  inet: InetRow[] | null; inetIssues: string[]; lbIP: string; onInet: (key: string, v: Partial<{ on: boolean; wan: string }>) => void
}) {
  const pools = snap.pools ?? []
  const used = usedAddresses(snap.services ?? [])
  const pool = pools.find(p => p.name === spec.lb.pool) ?? pools[0]
  const addrs = pool ? poolAddresses(pool, 64) : []
  const all = ['http', ...spec.ports.map(p => p.name).filter(Boolean)]
  const onLB = spec.lb.ports.length ? spec.lb.ports : spec.ports.map(p => p.name)
  const lbIP = spec.lb.address || '<assigned>'
  const fwd = [
    ...(onLB.includes('http') ? [{ port: spec.port, proto: 'TCP' }] : []),
    ...spec.ports.filter(p => onLB.includes(p.name)).map(p => ({ port: p.servicePort || p.port, proto: p.protocol })),
  ]
  return (
    <div className="lb-body">
      <div className="row2">
        <Field label="Pool">
          <select value={spec.lb.pool} onChange={e => set('lb', { ...spec.lb, pool: e.target.value })}>
            <option value="">any auto-assign pool</option>
            {pools.map(p => <option key={p.name} value={p.name}>{p.name} · {p.addresses.join(', ')}</option>)}
          </select>
        </Field>
        <Field label="Address" hint="Empty: MetalLB picks one">
          <div className="affix">
            <input value={spec.lb.address} placeholder="auto" onChange={e => set('lb', { ...spec.lb, address: e.target.value.trim() })} />
            <button className="link" onClick={() => set('lb', { ...spec.lb, address: suggestAddress(pools, snap.services ?? [], spec.lb.pool || undefined) })}>next free</button>
          </div>
        </Field>
      </div>
      {addrs.length > 0 && (
        <div className="ipmap" title="Pool addresses: lit ones are taken">
          {addrs.map(a => {
            const owner = used.get(a)
            const mine = a === spec.lb.address
            return <button key={a} className={`ip ${owner ? 'used' : ''} ${mine ? 'mine' : ''}`} title={`${a}${owner ? ' · ' + owner : ' · free'}`} disabled={!!owner && !mine}
              onClick={() => set('lb', { ...spec.lb, address: mine ? '' : a })} />
          })}
          <span className="ipmap-legend"><i className="ip used" /> taken <i className="ip mine" /> this app <i className="ip" /> free</span>
        </div>
      )}
      <Field label="Ports on the load balancer" hint="None picked: all extra ports">
        <div className="chips">
          {all.map(p => {
            const on = spec.lb.ports.includes(p)
            const auto = !spec.lb.ports.length && p !== 'http'
            return <button key={p} className={`chip ${on ? 'on' : auto ? 'auto' : ''}`} onClick={() => set('lb', { ...spec.lb, ports: on ? spec.lb.ports.filter(x => x !== p) : [...spec.lb.ports, p] })}>{p}</button>
          })}
        </div>
      </Field>
      <label className="toggle-row small">
        <Toggle on={spec.lb.preserveSourceIP} onChange={v => set('lb', { ...spec.lb, preserveSourceIP: v })} />
        <div><b>Keep client IPs</b><span>externalTrafficPolicy: Local. Only nodes running the app announce the address.</span></div>
      </label>
      {issues.map((x, i) => <IssueLine key={i} i={x} />)}
      {inet && inet.length > 0 && (
        <div className="inet">
          <div className="sub-head">From the internet <span>router port forwards, in the same pull request</span></div>
          {inet.map(r => (
            <div key={r.key} className={`inet-row ${r.on ? 'on' : ''}`}>
              <Toggle on={r.on} onChange={v => { if (!(r.existing && !r.file)) onInet(r.key, { on: v }) }} />
              <span className="mono">{r.label} · {r.port}/{r.proto.toLowerCase()}</span>
              {r.on && <>
                <span className="dim small">WAN</span>
                <input className="w-num" value={r.wan} disabled={!!r.existing && !r.file} onChange={e => onInet(r.key, { wan: e.target.value.trim() })} />
                <span className="arrow">⟶</span>
                <span className="mono dim">{liveIP || 'pick an address'}:{r.port}</span>
              </>}
              {r.existing && <em className="dim small">{r.file ? 'forwarded' : 'forwarded · kept elsewhere in git'}</em>}
            </div>
          ))}
          {inetIssues.map(i => <div key={i} className="issue error">✕ {i}</div>)}
        </div>
      )}
      {!inet && fwd.length > 0 && (
        <div className="callout">
          <div className="callout-head">Router port forwards <span>only if you want it reachable from the internet</span></div>
          {fwd.map((f, i) => (
            <div key={i} className="fwd"><span className="mono">WAN :{f.port}/{f.proto}</span><span className="arrow">⟶</span><span className="mono">{lbIP}:{f.port}</span><Copy text={`${f.proto} ${f.port} -> ${lbIP}:${f.port}`} /></div>
          ))}
        </div>
      )}
    </div>
  )
}

function Section({ id, title, n, children }: { id: string; title: string; n: string; children: ReactNode }) {
  return (
    <Panel className="sec" title={<><em className="sec-n">{n}</em>{title}</>}>
      <div id={`sec-${id}`} className="sec-anchor" />
      <div className="sec-body">{children}</div>
    </Panel>
  )
}

function Field({ label, hint, issues = [], children }: { label: string; hint?: string; issues?: Issue[]; children: ReactNode }) {
  const bad = issues.some(i => i.level === 'error')
  return (
    <div className={`field ${bad ? 'bad' : ''}`}>
      <span className="f-label">{label}{hint && <i>{hint}</i>}</span>
      {children}
      {issues.map((x, i) => <IssueLine key={i} i={x} />)}
    </div>
  )
}

function IssueLine({ i }: { i: Issue }) {
  return <div className={`issue ${i.level}`}>{i.level === 'error' ? '✕' : '!'} {i.msg}</div>
}

function Seg<T extends string>({ value, options, onChange, small }: { value: T; options: [T, string][]; onChange: (v: T) => void; small?: boolean }) {
  return (
    <div className={`seg ${small ? 'small' : ''}`}>
      {options.map(([v, l]) => <button key={v} type="button" className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  )
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={on} className={`toggle ${on ? 'on' : ''}`} onClick={e => { e.preventDefault(); onChange(!on) }}><i /></button>
}

function Stepper({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="stepper">
      <button type="button" onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <span>{value}</span>
      <button type="button" onClick={() => onChange(Math.min(max, value + 1))}>+</button>
    </div>
  )
}

