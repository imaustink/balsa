import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parse } from 'yaml'
import type { AppFile, ProposeResult, RepoState, Snapshot } from '../lib/api'
import { canWriteForwards } from '../lib/forwards'
import { unitHue } from '../lib/model'
import { Diff, YamlView } from '../ui/Diff'
import { IconClose, IconGit, IconWarn } from '../ui/icons'
import { StageModal } from '../ui/StageModal'
import { Blueprint } from './Blueprint'
import { Canvas, type Preset } from './Canvas'
import {
  addTo, buildTree, forwardChanges, inetRows, nodeOfIssue, removalNote, removeNode, walk, type Inet, type Kind, type Node,
} from './components'
import { Prompt } from './Prompt'
import { effHost, emptySpec, fromValues, render, validate, type Spec } from './spec'

const PRESETS: (Preset & { apply: (s: Spec) => Spec })[] = [
  { label: 'Website', hint: 'public HTTPS', apply: s => ({ ...s, hostMode: 'sub', exposure: 'public', sso: 'none' }) },
  { label: 'Private tool', hint: 'LAN + sign-in', apply: s => ({ ...s, hostMode: 'sub', exposure: 'lan', sso: 'proxy' }) },
  { label: 'Game server', hint: 'a TCP port on a LAN address', apply: s => ({ ...s, hostMode: 'none', sso: 'none', lb: { ...s.lb, enabled: true }, ports: [{ name: 'game', port: 25565, protocol: 'TCP', servicePort: '' }] }) },
  { label: 'Worker', hint: 'no endpoints', apply: s => ({ ...s, hostMode: 'none', sso: 'none' }) },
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

type PromptState = { mode: 'add' | 'edit'; nodeId: string; spec: Spec; inet: Inet; unplace?: boolean }

/** The drawer's views, as their tabs name them. */
const TAB = { blueprint: 'Blueprint', yaml: 'YAML', diff: 'Diff', file: 'File' } as const

/** The forge: an app drawn as components on a grid. Drag them from the
 *  palette onto what they belong to, or click + on a component; each new
 *  one asks for its settings. It all becomes one app file, and a pull
 *  request. */
export function Forge({ snap, repo, editing, focusSection, takenNames, onDone, onStaged }: Props) {
  const domain = snap.cluster.domain || 'example.com'
  const initial = useMemo<Spec>(() => {
    if (!editing) return emptySpec()
    try { return fromValues((parse(editing.content) as Record<string, unknown>) ?? {}) } catch { return emptySpec() }
  }, [editing])
  const [spec, setSpec] = useState<Spec>(initial)
  const [inet, setInet] = useState<Inet>({})
  const [placed, setPlaced] = useState(!!editing)
  const [prompt, setPrompt] = useState<PromptState | null>(null)
  const [drawer, setDrawer] = useState<null | 'yaml' | 'diff' | 'blueprint'>(null)
  const [raw, setRaw] = useState<string | null>(null)
  const [rawBase, setRawBase] = useState<string | undefined>(editing?.content)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => { setSpec(initial); setRawBase(editing?.content); setRaw(null); setPlaced(!!editing); setInet({}) }, [initial, editing])

  const hosts = useMemo(() => {
    const m = new Map<string, string>()
    for (const i of snap.ingresses ?? []) for (const h of i.hosts ?? []) m.set(h, i.namespace)
    return m
  }, [snap.ingresses])
  const vctx = useMemo(() => ({ editing: !!editing, takenNames, domain, hosts, pools: snap.pools ?? [], services: snap.services ?? [] }), [editing, takenNames, domain, hosts, snap.pools, snap.services])

  // Router forwards to the load balancer, staged with the app.
  const canForward = canWriteForwards(snap.cluster.repo, snap.router)
  const liveIPs = useMemo(() => editing
    ? (snap.services ?? []).filter(s => s.type === 'LoadBalancer' && s.namespace === (initial.name || editing.name)).flatMap(s => s.addresses ?? [])
    : [], [editing, snap.services, initial.name])
  const lbIPOf = useCallback((sp: Spec) => sp.lb.address.trim() || liveIPs[0] || '', [liveIPs])
  const rowsFor = useCallback((sp: Spec, i: Inet) => inetRows(sp, i, lbIPOf(sp), snap.router, repo), [lbIPOf, snap.router, repo])
  const fwdFor = useCallback((sp: Spec, i: Inet) => forwardChanges(rowsFor(sp, i), sp.name.trim(), lbIPOf(sp), liveIPs, snap, repo, canForward),
    [rowsFor, lbIPOf, liveIPs, snap, repo, canForward])
  const fwdIssues = useCallback((sp: Spec, i: Inet) => fwdFor(sp, i).issues, [fwdFor])

  const rows = useMemo(() => rowsFor(spec, inet), [rowsFor, spec, inet])
  const fw = useMemo(() => fwdFor(spec, inet), [fwdFor, spec, inet])
  const tree = useMemo(() => (placed ? buildTree(spec, rows, domain) : null), [placed, spec, rows, domain])
  const issues = useMemo(() => validate(spec, vctx), [spec, vctx])
  const byNode = useMemo(() => {
    const m = new Map<string, { errors: number; warns: number; first?: string }>()
    for (const i of issues) {
      const id = nodeOfIssue(i, spec)
      const e = m.get(id) ?? { errors: 0, warns: 0 }
      if (i.level === 'error') e.errors++; else e.warns++
      e.first ??= i.msg
      m.set(id, e)
    }
    return m
  }, [issues, spec])
  const errors = issues.filter(i => i.level === 'error')
  const ctx = { placed, canForward }

  const yamlText = useMemo(() => raw ?? (placed ? render(spec, rawBase) : ''), [raw, spec, rawBase, placed])
  const before = editing?.content ?? ''
  const changed = placed && yamlText !== before
  const name = spec.name.trim()
  const hue = unitHue(name || 'new', 'tenant')
  const path = `${snap.cluster.repo.appsPath || 'apps'}/${name || '<name>'}.yaml`

  const onAdd = (kind: Kind, target: Node | null) => {
    if (kind === 'app') {
      // A bare app: no website until one is added.
      const s: Spec = { ...emptySpec(), hostMode: 'none' }
      setSpec(s); setPlaced(true)
      setPrompt({ mode: 'add', nodeId: 'app', spec: s, inet: {}, unplace: true })
      return
    }
    const r = addTo(spec, inet, kind, target, snap)
    setPrompt({ mode: 'add', nodeId: r.id, spec: r.spec, inet: r.inet })
  }
  const onPreset = (i: number) => {
    const s = PRESETS[i].apply(emptySpec())
    setSpec(s); setPlaced(true)
    setPrompt({ mode: 'add', nodeId: 'app', spec: s, inet: {}, unplace: true })
  }
  const onEdit = (n: Node) => setPrompt({ mode: 'edit', nodeId: n.id, spec, inet })
  const findNode = (id: string) => { let f: Node | undefined; if (tree) walk(tree, n => { if (n.id === id) f = n }); return f }

  // "Expose a port", from the inspector: straight to a new port.
  // Once: the repo refreshing after a stage mustn't open it again.
  const focused = useRef(false)
  useEffect(() => {
    if (focused.current || !focusSection || !editing || !tree) return
    focused.current = true
    if (focusSection === 'ports') onAdd('port', findNode('lb') ?? tree)
    // Backups: the first one there is, or a new one on the database or the
    // first volume.
    if (focusSection === 'backup') {
      let have: Node | undefined
      walk(tree, n => { if (!have && n.kind === 'backup') have = n })
      const on = findNode('postgres') ?? findNode('volume:0')
      if (have) onEdit(have)
      else if (on) onAdd('backup', on)
    }
  }, [focusSection, editing]) // eslint-disable-line react-hooks/exhaustive-deps

  const leaveRaw = () => {
    if (raw === null) return
    try {
      const v = (parse(raw) as Record<string, unknown>) ?? {}
      setSpec(fromValues(v)); setRawBase(raw); setRaw(null)
    } catch (e) { alert('That YAML doesn’t parse: ' + (e as Error).message) }
  }

  const blocked = !!errors.length || !!fw.issues.length || (!changed && !fw.changes.length) || !snap.cluster.repo.writable
  return (
    <div className="forge2">
      <header className="forge-head">
        <div>
          <div className="eyebrow">{editing ? 'Reconfigure' : 'Forge'} · {path}</div>
          <h1>{editing ? <>Edit <span style={{ color: `hsl(${hue} 100% 70%)` }}>{editing.name}</span></> : 'Provision an app'}</h1>
        </div>
        <span className="grow" />
        <div className="forge-status issues">
          {!placed ? <span className="dim">Start with an app</span>
            : errors.length ? <button className="link bad" onClick={() => onEdit(findNode(nodeOfIssue(errors[0], spec)) ?? tree!)}><IconWarn width={14} /> {errors.length} to fix · {errors[0].msg}</button>
              : fw.issues.length ? <span className="bad"><IconWarn width={14} /> {fw.issues[0]}</span>
                : issues.length ? <span className="warn"><IconWarn width={14} /> {issues[0].msg}</span>
                  : changed || fw.changes.length ? <span className="ok">● Ready to stage</span> : <span className="dim">No changes yet</span>}
        </div>
        <div className="seg small">
          {(['blueprint', 'yaml', 'diff'] as const).map(t => (
            <button key={t} className={drawer === t ? 'on' : ''} disabled={!placed} onClick={() => setDrawer(d => (d === t ? null : t))}>{TAB[t === 'diff' && !editing ? 'file' : t]}</button>
          ))}
        </div>
        <button className="primary" disabled={blocked} onClick={() => setConfirm(true)}
          title={!snap.cluster.repo.writable ? `Read-only: ${snap.cluster.repo.readOnly ?? "the console can't stage changes"}` : undefined}>
          <IconGit width={16} /> Stage pull request
        </button>
      </header>

      <div className="forge-main">
        <Canvas tree={tree} spec={spec} ctx={ctx} issues={byNode} locked={raw !== null} presets={PRESETS} onPreset={onPreset} onAdd={onAdd} onEdit={onEdit} />

        {drawer && placed && (
          <aside className="forge-drawer">
            <div className="tabs">
              {(['blueprint', 'yaml', 'diff'] as const).map(t => (
                <button key={t} className={drawer === t ? 'on' : ''} onClick={() => setDrawer(t)}>{TAB[t === 'diff' && !editing ? 'file' : t]}</button>
              ))}
              <span className="grow" />
              {raw === null
                ? <button className="link" onClick={() => { setRaw(yamlText); setDrawer('yaml') }}>edit raw yaml</button>
                : <button className="link" onClick={leaveRaw}>back to the grid</button>}
              <button className="icon-btn" title="Close" onClick={() => { leaveRaw(); setDrawer(null) }}><IconClose width={15} /></button>
            </div>
            <div className="preview-body">
              {drawer === 'blueprint' && <div className="bp-wrap"><Blueprint spec={spec} domain={domain} hue={hue} /></div>}
              {drawer === 'yaml' && (raw !== null
                ? <textarea className="raw" value={raw} spellCheck={false} onChange={e => setRaw(e.target.value)} />
                : <YamlView text={yamlText} />)}
              {drawer === 'diff' && <Diff before={before} after={yamlText} path={path} />}
            </div>
          </aside>
        )}
      </div>

      {prompt && (
        <Prompt key={prompt.nodeId + prompt.mode} mode={prompt.mode} nodeId={prompt.nodeId} spec={prompt.spec} inet={prompt.inet}
          snap={snap} vctx={vctx} editingApp={!!editing} rowsFor={rowsFor} fwdIssues={fwdIssues}
          removeNote={(() => { const n = findNode(prompt.nodeId); return n ? removalNote(n) : '' })()}
          onCancel={() => { if (prompt.unplace) { setPlaced(false); setSpec(initial) } setPrompt(null) }}
          onSave={(s, i) => { setSpec(s); setInet(i); setPrompt(null) }}
          onRemove={prompt.nodeId === 'app' ? undefined : () => {
            const n = findNode(prompt.nodeId)
            if (n) { const r = removeNode(spec, inet, n); setSpec(r.spec); setInet(r.inet) }
            setPrompt(null)
          }} />
      )}

      {confirm && (
        <StageModal
          title={editing ? `Update ${name}` : `Add ${name}`}
          body={summarize(spec, domain, !!editing) + (fw.lines.length ? '\n' + fw.lines.join('\n') : '')}
          changes={[...(changed ? [{ path, content: yamlText, before }] : []), ...fw.changes]}
          before={before}
          demo={snap.cluster.demo}
          onClose={() => setConfirm(false)}
          onDone={r => { onStaged(); onDone(r) }}
        />
      )}
    </div>
  )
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
