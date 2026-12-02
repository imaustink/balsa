import { useEffect, useMemo, useState } from 'react'
import { useRepo, useSnapshot } from './lib/api'
import { buildUnits, fileShape, stagedApps } from './lib/model'
import { Forge } from './forge/Forge'
import { StageModal } from './ui/StageModal'
import { CommandPalette, type Command } from './ui/CommandPalette'
import { Inspector } from './ui/Inspector'
import { RouterPanel } from './ui/RouterPanel'
import { BackupsPanel } from './ui/BackupsPanel'
import { ProvidersPanel } from './ui/ProvidersPanel'
import { NodePanel } from './ui/NodePanel'
import { forwardFile, forwardsTo } from './lib/forwards'
import { IconApps, IconDNS, IconForge, IconGrid, IconNetwork, IconPlus, IconSearch, IconShield, IconStaged, IconWarn } from './ui/icons'
import { Apps } from './views/Apps'
import { DNS } from './views/DNS'
import { Firewall } from './views/Firewall'
import { Grid } from './views/Grid'
import { Network } from './views/Network'
import { Staged } from './views/Staged'

type View = 'grid' | 'apps' | 'forge' | 'dns' | 'firewall' | 'network' | 'staged'
type Route = { view: View; arg?: string; section?: string }

const VIEWS = [
  ['grid', IconGrid, 'Grid'],
  ['apps', IconApps, 'Apps'],
  ['forge', IconForge, 'Forge'],
  ['dns', IconDNS, 'DNS'],
  ['firewall', IconShield, 'Firewall'],
  ['network', IconNetwork, 'Network'],
  ['staged', IconStaged, 'Staged'],
] as const

function readRoute(): Route {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?')
  const [view, arg] = path.split('/')
  const section = new URLSearchParams(query ?? '').get('s') ?? undefined
  if (VIEWS.some(([v]) => v === view) && view !== 'grid') return { view: view as View, arg, section }
  return { view: 'grid' }
}

const go = (hash: string) => { location.hash = hash }

export default function App() {
  const { snap, error, history } = useSnapshot()
  const { repo, refresh } = useRepo()
  const [route, setRoute] = useState<Route>(readRoute)
  const [focus, setFocusRaw] = useState<string | null>(null)
  const [routerOpen, setRouterOpen] = useState(false)
  const [backupsOpen, setBackupsOpen] = useState(false)
  const [providersOpen, setProvidersOpen] = useState(false)
  const [nodeOpen, setNodeOpen] = useState<string | null>(null)
  // One panel at a time on the grid.
  const panel = (which: 'router' | 'backups' | 'providers' | null, node: string | null = null) => {
    setRouterOpen(which === 'router'); setBackupsOpen(which === 'backups'); setProvidersOpen(which === 'providers')
    setNodeOpen(node)
  }
  const setFocus = (id: string | null) => { setFocusRaw(id); if (id) panel(null) }
  const [palette, setPalette] = useState(false)
  const [decom, setDecom] = useState<string | null>(null)
  // The boot screen is for people: a browser driven by tests skips it.
  const [booted, setBooted] = useState(() => navigator.webdriver === true)

  useEffect(() => {
    const on = () => setRoute(readRoute())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(p => !p) }
      if (e.key === 'Escape') { setFocusRaw(null); setRouterOpen(false); setBackupsOpen(false); setProvidersOpen(false); setNodeOpen(null) }
    }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [])
  useEffect(() => {
    const t = setTimeout(() => setBooted(true), 1400)
    return () => clearTimeout(t)
  }, [])

  const files = repo?.apps ?? []
  const editable = files.filter(f => !fileShape(f).byo)
  const units = useMemo(() => (snap ? buildUnits(snap, files) : []), [snap, files])
  const staged = useMemo(() => stagedApps(repo?.proposals ?? [], files, snap?.cluster.repo.appsPath ?? 'apps'), [repo, files, snap?.cluster.repo.appsPath])
  const unit = units.find(u => u.id === focus)
  const taken = useMemo(() => new Set([...units.map(u => u.id), ...files.map(f => f.name), ...(snap?.apps ?? []).map(a => a.name), ...staged.map(s => s.name)]), [units, files, snap, staged])

  // Network only when the console reads the LAN's devices.
  const views = VIEWS.filter(([v]) => v !== 'network' || !!snap?.network)
  const commands: Command[] = useMemo(() => [
    { id: 'v-grid', group: 'Views', label: 'Grid', hint: 'the cluster, isometric', run: () => go('#/grid') },
    { id: 'v-apps', group: 'Views', label: 'Apps', hint: 'inventory', run: () => go('#/apps') },
    { id: 'v-dns', group: 'Views', label: 'DNS', hint: 'local records, split horizon, forwarding', run: () => go('#/dns') },
    { id: 'v-firewall', group: 'Views', label: 'Firewall', hint: 'zones, policies, check a connection', run: () => go('#/firewall') },
    ...(snap?.network ? [{ id: 'v-network', group: 'Views', label: 'Network', hint: 'the internet link, switches, access points', run: () => go('#/network') }] : []),
    { id: 'v-staged', group: 'Views', label: 'Staged changes', hint: 'open pull requests', run: () => go('#/staged') },
    { id: 'a-new', group: 'Actions', label: 'Provision a new app', hint: 'forge', run: () => go('#/forge') },
    { id: 'a-router', group: 'Actions', label: 'Router port forwards', hint: 'see, add, remove', run: () => { go('#/grid'); setFocusRaw(null); panel('router') } },
    { id: 'a-backups', group: 'Actions', label: 'Backups', hint: 'what goes where, and how it went', run: () => { go('#/grid'); setFocusRaw(null); panel('backups') } },
    { id: 'a-providers', group: 'Actions', label: 'Outside the cluster', hint: 'clouds and services the controllers talk to', run: () => { go('#/grid'); setFocusRaw(null); panel('providers') } },
    ...(snap?.nodes ?? []).map(n => ({
      id: 'n-' + n.name, group: 'Nodes', label: n.name, hint: `${n.os} · ${!n.ready ? 'not ready' : n.unschedulable ? 'cordoned' : 'ready'}`,
      run: () => { go('#/grid'); setFocusRaw(null); panel(null, n.name) },
    })),
    ...(snap?.network?.devices ?? []).map(d => ({
      id: 'd-' + (d.namespace ?? '') + '/' + d.id, group: 'Network', label: d.name, hint: `${d.model ?? d.type ?? 'device'} · ${d.state?.toLowerCase() ?? 'unknown'}`,
      run: () => go(`#/network/${encodeURIComponent((d.namespace ?? '') + '/' + d.id)}`),
    })),
    ...units.map(u => ({ id: 'u-' + u.id, group: 'Inspect', label: u.label, hint: `${u.kind} · ns/${u.id}`, run: () => { setFocus(u.id); if (route.view !== 'apps') go('#/grid') } })),
    ...editable.map(f => ({ id: 'e-' + f.name, group: 'Reconfigure', label: `Edit ${f.name}`, hint: f.path, run: () => go(`#/forge/${f.name}`) })),
    ...editable.map(f => ({ id: 'p-' + f.name, group: 'Reconfigure', label: `Expose a port on ${f.name}`, hint: 'ports & load balancer', run: () => go(`#/forge/${f.name}?s=ports`) })),
  ], [units, files, route.view, snap?.nodes, snap?.network]) // eslint-disable-line react-hooks/exhaustive-deps

  const ready = !!snap && booted
  const editing = route.view === 'forge' && route.arg ? editable.find(f => f.name === route.arg) : undefined
  const prCount = new Set(staged.map(s => s.proposal.number)).size

  return (
    <div className="shell">
      <div className="bg" />
      {!ready && <Boot error={error} />}

      <nav className="rail">
        <a className="logo" href="#/grid" title="balsa console">
          <svg viewBox="0 0 32 32" width="30" height="30"><path d="M16 2 29 9.5v13L16 30 3 22.5v-13z" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M16 9 22 12.5v7L16 23l-6-3.5v-7z" fill="currentColor" /></svg>
        </a>
        {views.map(([v, Icon, label]) => (
          <a key={v} href={`#/${v}`} className={`rail-item ${route.view === v ? 'on' : ''}`} title={label}>
            <Icon />
            <span>{label}</span>
            {v === 'staged' && prCount > 0 && <em className="badge">{prCount}</em>}
          </a>
        ))}
        <span className="grow" />
        {snap?.cluster.demo && <span className="demo-tag" title="A pretend cluster and repo">Demo</span>}
      </nav>

      <header className="top">
        <div className="crumbs">
          <span className="brand">balsa<em>console</em></span>
          <span className="sep">/</span>
          <span className="where">{{ grid: 'Grid', apps: 'Apps', forge: editing ? `Forge / ${editing.name}` : 'Forge', dns: 'DNS', firewall: 'Firewall', network: 'Network', staged: 'Staged' }[route.view]}</span>
        </div>
        <span className="grow" />
        {snap?.warnings?.length ? <span className="warn-chip" title={snap.warnings.join('\n')}><IconWarn width={14} /> {snap.warnings.length}</span> : null}
        {repo?.error && <span className="warn-chip" title={repo.error}><IconWarn width={14} /> repo</span>}
        {!snap?.cluster.repo.writable && snap && <span className="ro-chip" title={snap.cluster.repo.readOnly ?? "the console can't stage changes"}>READ-ONLY</span>}
        <span className={`live ${error ? 'lost' : ''}`}><i />{error ? 'Connection lost' : 'Live'}</span>
        <button className="kbar" onClick={() => setPalette(true)}><IconSearch width={15} /> Search <kbd>⌘K</kbd></button>
        <button className="primary" onClick={() => go('#/forge')} disabled={!snap?.cluster.repo.writable}><IconPlus width={15} /> <span className="label">New app</span></button>
        {snap?.cluster.user && (snap.cluster.signOut
          ? <a className="user" href={snap.cluster.signOut} title={`${snap.cluster.user}: sign out`}>{snap.cluster.user.slice(0, 2).toUpperCase()}</a>
          : <span className="user" title={snap.cluster.user}>{snap.cluster.user.slice(0, 2).toUpperCase()}</span>)}
      </header>

      <main className="main">
        {snap && route.view === 'grid' && (
          <Grid snap={snap} units={units} staged={staged} history={history} focus={focus} onSelect={setFocus} onOpenStaged={() => go('#/staged')}
            onOpenRouter={() => { setFocusRaw(null); panel('router') }}
            onOpenBackups={() => { setFocusRaw(null); panel('backups') }}
            onOpenProviders={() => { setFocusRaw(null); panel('providers') }}
            onOpenNode={name => { setFocusRaw(null); panel(null, name) }} pickedNode={unit ? null : nodeOpen} />
        )}
        {snap && route.view === 'apps' && <Apps snap={snap} units={units} onSelect={setFocus} onNew={() => go('#/forge')} />}
        {snap && route.view === 'forge' && (route.arg && !editing && repo === null ? null : (
          <Forge key={route.arg ?? 'new'} snap={snap} files={files} repo={repo} editing={editing} focusSection={route.section}
            takenNames={taken} onStaged={refresh} onDone={() => { /* the modal shows the result */ }} />
        ))}
        {snap && route.view === 'dns' && <DNS snap={snap} repo={repo} onStaged={refresh} />}
        {snap && route.view === 'firewall' && <Firewall snap={snap} repo={repo} onStaged={refresh} />}
        {snap && route.view === 'network' && (
          <Network snap={snap} repo={repo} onStaged={refresh} open={route.arg ? decodeURIComponent(route.arg) : undefined}
            onOpen={k => { window.history.replaceState(null, '', k ? `#/network/${encodeURIComponent(k)}` : '#/network'); setRoute(readRoute()) }} />
        )}
        {snap && route.view === 'staged' && <Staged snap={snap} repo={repo} />}

        {routerOpen && !unit && snap && route.view === 'grid' && (
          <RouterPanel snap={snap} repo={repo} onClose={() => setRouterOpen(false)} onStaged={refresh} />
        )}
        {providersOpen && !unit && snap && route.view === 'grid' && (
          <ProvidersPanel snap={snap} onClose={() => setProvidersOpen(false)} onSelect={setFocus} onOpenBackups={() => panel('backups')} />
        )}
        {backupsOpen && !routerOpen && !unit && snap && route.view === 'grid' && (
          <BackupsPanel snap={snap} onClose={() => setBackupsOpen(false)}
            editable={new Map(units.filter(u => u.file && !fileShape(u.file).byo).map(u => [u.id, u.file!.name]))}
            onConfigure={app => { setBackupsOpen(false); go(`#/forge/${app}?s=backup`) }} />
        )}
        {nodeOpen && !unit && snap && route.view === 'grid' && (
          <NodePanel key={nodeOpen} snap={snap} repo={repo} name={nodeOpen} onClose={() => setNodeOpen(null)} onStaged={refresh} />
        )}
        {unit && snap && (route.view === 'grid' || route.view === 'apps') && (
          <Inspector key={unit.id} unit={unit} snap={snap} onClose={() => setFocus(null)}
            onEdit={s => go(`#/forge/${unit.id}${s ? `?s=${s}` : ''}`)}
            onDecommission={() => setDecom(unit.id)} />
        )}
      </main>

      {/* phones: the rail, as a tab bar */}
      <nav className="tabbar">
        {views.map(([v, Icon, label]) => (
          <a key={v} href={`#/${v}`} className={route.view === v ? 'on' : ''}>
            <Icon width={20} />
            <span>{label}</span>
            {v === 'staged' && prCount > 0 && <em className="badge">{prCount}</em>}
          </a>
        ))}
      </nav>

      {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} />}
      {decom && snap && (() => {
        const f = files.find(x => x.name === decom)
        if (!f) return null
        // The console's own forwards to its LoadBalancer addresses go with it.
        const u = units.find(x => x.id === decom || x.file?.name === decom)
        const ips = (u?.services ?? []).filter(sv => sv.type === 'LoadBalancer').flatMap(sv => sv.addresses ?? [])
        const fws = ips.flatMap(ip => forwardsTo(snap.router, ip)).map(fw => ({ fw, file: forwardFile(repo, fw.id) }))
        const mine = fws.filter(x => x.file)
        const others = fws.filter(x => !x.file)
        return (
          <StageModal danger title={`Remove ${decom}`} demo={snap.cluster.demo}
            body={`Removes **${decom}**: Argo CD deletes its Application.\n\nIts objects are orphaned, not deleted, and databases and volumes are kept. Delete the namespace by hand when you're sure:\n\n    kubectl delete namespace ${decom}` +
              (mine.length ? `\n\nAlso removes its router port forward${mine.length > 1 ? 's' : ''}: ${mine.map(x => `${x.fw.name} (WAN :${x.fw.wanPort})`).join(', ')}.` : '') +
              (others.length ? `\n\n**Still forwarded** to its address (kept elsewhere in git, remove by hand): ${others.map(x => `${x.fw.name} (WAN :${x.fw.wanPort})`).join(', ')}.` : '')}
            changes={[{ path: f.path, delete: true, before: f.content }, ...mine.map(x => ({ path: x.file!.path, delete: true, before: x.file!.content }))]} before={f.content}
            onClose={() => setDecom(null)} onDone={() => refresh()} />
        )
      })()}
    </div>
  )
}

function Boot({ error }: { error: string | null }) {
  const lines = ['linking to kube-apiserver', 'reading argo cd applications', 'mapping load balancers', 'rendering grid']
  return (
    <div className="boot">
      <div className="boot-core">
        <svg viewBox="0 0 32 32" width="64" height="64" className="boot-logo"><path d="M16 2 29 9.5v13L16 30 3 22.5v-13z" fill="none" stroke="currentColor" strokeWidth="1" /><path d="M16 9 22 12.5v7L16 23l-6-3.5v-7z" fill="currentColor" /></svg>
        <div className="boot-title">BALSA<em>//</em>CONSOLE</div>
        <div className="boot-lines">
          {lines.map((l, i) => <div key={l} style={{ animationDelay: `${i * 0.22}s` }}><span>›</span> {l}<b>OK</b></div>)}
        </div>
        {error && <div className="boot-err">{error}</div>}
        <div className="boot-bar"><i /></div>
      </div>
    </div>
  )
}
