import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildUnits, stagedApps, type Unit } from '../lib/model'
import { demoRepo, demoSnap } from '../test/api'
import { Apps } from './Apps'
import { AppsPanel, Grid, useNarrow } from './Grid'
import { Staged } from './Staged'
import { renderHook, act } from '@testing-library/react'

afterEach(() => vi.unstubAllGlobals())

const snap = demoSnap()
const repo = demoRepo()
const units = buildUnits(snap, repo.apps)

describe('Apps', () => {
  it('lists every unit; filters by kind and by name or host; a row selects', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn(), onNew = vi.fn()
    render(<Apps snap={snap} units={units} onSelect={onSelect} onNew={onNew} />)
    expect(screen.getByText(`Inventory · ${units.length} namespaces · ${snap.apps!.length} applications`)).toBeInTheDocument()
    const rows = () => document.querySelectorAll('.at-row')
    expect(rows()).toHaveLength(units.length)
    await user.click(screen.getByRole('button', { name: 'Tenants' }))
    expect(rows()).toHaveLength(units.filter(u => u.kind === 'tenant').length)
    await user.click(screen.getByRole('button', { name: 'Platform' }))
    expect(rows()).toHaveLength(units.filter(u => u.kind !== 'tenant').length)
    await user.click(screen.getByRole('button', { name: 'All' }))
    await user.type(screen.getByPlaceholderText(/Filter by name or host/), 'grafana.example')
    expect(rows()).toHaveLength(1)
    await user.clear(screen.getByPlaceholderText(/Filter by name or host/))
    await user.type(screen.getByPlaceholderText(/Filter by name or host/), 'MINECRAFT')
    expect(rows()).toHaveLength(1)
    expect(within(rows()[0] as HTMLElement).getByText(/192.0.2.210 · 25565,19132/)).toBeInTheDocument()
    await user.click(rows()[0])
    expect(onSelect).toHaveBeenCalledWith('minecraft')
    await user.type(screen.getByPlaceholderText(/Filter by name or host/), 'nothing')
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /New app/ }))
    expect(onNew).toHaveBeenCalled()
  })
  it('sync and health pills; an unmanaged namespace; read-only disables New app', () => {
    const s = demoSnap()
    s.cluster.repo.writable = false
    const loose = { ...units[0], id: 'loose', label: 'loose', apps: [] }
    render(<Apps snap={s} units={[...units, loose]} onSelect={vi.fn()} onNew={vi.fn()} />)
    expect(screen.getAllByText('Degraded').length).toBeGreaterThan(0)
    expect(screen.getByText('unmanaged')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /New app/ })).toBeDisabled()
  })
})

describe('Staged', () => {
  it('each pull request with its diffs against the files', () => {
    const r = demoRepo({ proposals: [
      ...demoRepo().proposals,
      { number: 41, title: 'Scale whoami', url: 'https://x/41', branch: 'balsa-console/scale', author: 'alice', created: new Date(Date.now() - 3600e3).toISOString(), checks: 'failure', changes: [
        { path: 'apps/whoami.yaml', content: demoRepo().apps.find(a => a.name === 'whoami')!.content + 'replicas: 3\n' },
        { path: 'apps/reader.yaml', delete: true },
        { path: 'balsa/blocky/values.yaml', content: demoRepo().dns!.content + '# more\n' },
      ] },
    ] })
    render(<Staged snap={snap} repo={r} />)
    expect(screen.getByText(/GitOps · github.com\/example\/homelab → main/)).toBeInTheDocument()
    expect(screen.getByText('#40')).toBeInTheDocument()
    expect(screen.getByText('apps/uptime.yaml (new)')).toBeInTheDocument()
    expect(screen.getByText('checks: success')).toBeInTheDocument()
    expect(screen.getByText('checks: failure')).toBeInTheDocument()
    expect(screen.getByText('by alice')).toBeInTheDocument()
    expect(screen.getByText('1h ago')).toBeInTheDocument()
    expect(screen.getByText('apps/reader.yaml (deleted)')).toBeInTheDocument()
    // against the current files: a one-line change, not a whole new file
    const whoami = screen.getByText('apps/whoami.yaml').closest('.diff')!
    expect(within(whoami as HTMLElement).getByText('+1')).toBeInTheDocument()
    const dns = screen.getByText('balsa/blocky/values.yaml').closest('.diff')!
    expect(within(dns as HTMLElement).getByText('+1')).toBeInTheDocument()
    expect(screen.getAllByTitle('Open on GitHub')[1]).toHaveAttribute('href', 'https://x/41')
  })
  it('nothing staged; a repo error', () => {
    render(<Staged snap={snap} repo={demoRepo({ proposals: [], error: 'bad credentials' })} />)
    expect(screen.getByText(/Nothing staged/)).toBeInTheDocument()
    expect(screen.getByText('Config repo: bad credentials')).toBeInTheDocument()
  })
  it('no repo yet', () => {
    render(<Staged snap={snap} repo={null} />)
    expect(screen.getByText(/Nothing staged/)).toBeInTheDocument()
  })
})

describe('Grid', () => {
  const staged = stagedApps(repo.proposals, repo.apps, 'apps')
  const history = [{ t: 1, cpu: 0.2, mem: 0.3 }, { t: 2, cpu: 0.4, mem: 0.35 }]
  const narrowAs = (on: boolean) => {
    const listeners: (() => void)[] = []
    const m = { matches: on, addEventListener: (_: string, f: () => void) => listeners.push(f), removeEventListener: vi.fn() }
    vi.stubGlobal('matchMedia', () => m)
    return { m, fire: (v: boolean) => { m.matches = v; listeners.forEach(f => f()) } }
  }
  const show = (o: { s?: ReturnType<typeof demoSnap>; focus?: string | null } = {}) => {
    const p = { onSelect: vi.fn(), onOpenStaged: vi.fn(), onOpenRouter: vi.fn() }
    render(<Grid snap={o.s ?? snap} units={units} staged={staged} history={history} focus={o.focus ?? null} {...p} />)
    return p
  }

  it('the cluster panel: domain, version, gauges, counters', () => {
    narrowAs(false)
    show()
    expect(screen.getByText('example.com', { selector: '.cluster-name' })).toBeInTheDocument()
    expect(screen.getByText(/v1.34.1\+k3s1 · 5 nodes, all ready/)).toBeInTheDocument()
    expect(screen.getByText(/1 cordoned: pi-04/)).toBeInTheDocument()
    expect(screen.getByText('CPU', { selector: '.gauge-label' })).toBeInTheDocument()
    expect(screen.getByText('req/s in')).toBeInTheDocument()
    expect(screen.getAllByText('Events').length).toBe(1)
    expect(document.querySelectorAll('.ev').length).toBeGreaterThan(0)
  })

  it('needs attention: a failing app; a click selects it; tenants list too', async () => {
    narrowAs(false)
    const user = userEvent.setup()
    const p = show({ focus: 'minecraft' })
    const attn = screen.getByText('Needs attention').closest('.panel') as HTMLElement
    await user.click(within(attn).getByText('dashboard'))
    expect(p.onSelect).toHaveBeenCalledWith('dashboard')
    const tenants = screen.getByText('Apps', { selector: '.panel-head span' }).closest('.panel') as HTMLElement
    expect(within(tenants).getByText('minecraft').closest('button')).toHaveClass('on')
    await user.click(within(tenants).getByText('whoami'))
    expect(p.onSelect).toHaveBeenLastCalledWith('whoami')
  })

  it('the apps panel: one kind at a time, following the scene filter and the focus', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const rows = () => [...document.querySelectorAll('.apps-list .tenant-row b')].map(b => b.textContent)
    const tenants = units.filter(u => u.kind === 'tenant'), platform = units.filter(u => u.kind !== 'tenant')
    const { rerender } = render(<AppsPanel units={units} focus={null} filter="all" onSelect={onSelect} />)
    expect(rows()).toEqual(tenants.map(u => u.label))
    expect(screen.getByRole('tab', { name: new RegExp(`Platform ${platform.length}`) })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Platform/ }))
    expect(rows()).toEqual(platform.map(u => u.label).sort((a, b) => a.localeCompare(b)))
    await user.click(screen.getByText(platform[0].label))
    expect(onSelect).toHaveBeenCalledWith(platform[0].id)
    // the scene's filter picks the list; so does something picked in the scene
    rerender(<AppsPanel units={units} focus={null} filter="tenant" onSelect={onSelect} />)
    expect(screen.getByRole('tab', { name: /Tenants/ })).toHaveAttribute('aria-selected', 'true')
    rerender(<AppsPanel units={units} focus={platform[1].id} filter="tenant" onSelect={onSelect} />)
    expect(screen.getByRole('tab', { name: /Platform/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText(platform[1].label).closest('button')).toHaveClass('on')
  })

  it('the apps panel: a long list scrolls and can be searched; trouble shows on the other tab', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 14 }, (_, i) => ({ ...units.find(u => u.kind !== 'tenant')!, id: `ns-${i}`, label: `svc-${i}`, health: 'healthy' as Unit['health'] }))
    many[3] = { ...many[3], health: 'degraded' }
    render(<AppsPanel units={[...units.filter(u => u.kind === 'tenant'), ...many]} focus={null} filter="all" onSelect={vi.fn()} />)
    expect(document.querySelector('.apps-search')).toBeNull() // tenants: short
    expect(screen.getByRole('tab', { name: /Platform/ }).querySelector('.tab-alert')).not.toBeNull()
    await user.click(screen.getByRole('tab', { name: /Platform/ }))
    expect(document.querySelector('.apps-list.long')).not.toBeNull()
    await user.type(screen.getByPlaceholderText('Filter 14 platform apps'), 'svc-1')
    expect(document.querySelectorAll('.apps-list .tenant-row')).toHaveLength(5) // 1, 10..13
    await user.type(screen.getByPlaceholderText('Filter 14 platform apps'), 'x')
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(document.querySelectorAll('.apps-list .tenant-row')).toHaveLength(14)
  })

  it('staged changes open the staged page; the filter switches', async () => {
    narrowAs(false)
    const user = userEvent.setup()
    const p = show()
    await user.click(screen.getByText(/pull request waiting to merge/))
    expect(p.onOpenStaged).toHaveBeenCalled()
    expect(screen.getByText('+uptime')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tenants' }))
    expect(screen.getByRole('button', { name: 'Tenants' })).toHaveClass('on')
  })

  it('rolling out, not failing: a quieter panel; unknown metrics; no traffic', async () => {
    narrowAs(false)
    const user = userEvent.setup()
    const s = demoSnap()
    s.traffic = undefined
    for (const n of s.nodes!) { n.cpu.used = -1; n.memory.used = -1 }
    const u = buildUnits(s, repo.apps).filter(x => x.id !== 'dashboard').map(x => x.id === 'whoami' ? { ...x, health: 'progressing' as const } : x)
    const p = { onSelect: vi.fn(), onOpenStaged: vi.fn(), onOpenRouter: vi.fn() }
    render(<Grid snap={s} units={u} staged={[]} history={[]} focus={null} {...p} />)
    expect(screen.getByText('Rolling out')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'whoami', exact: true } as never))
    expect(p.onSelect).toHaveBeenCalledWith('whoami')
    expect(screen.getByText('tenant apps')).toBeInTheDocument()
    expect(screen.getByText(/^\? \/ \d+ cores$/)).toBeInTheDocument()
    expect(screen.queryByText('Staged changes')).toBeNull()
  })

  it('no tenants: says to forge one', () => {
    narrowAs(false)
    render(<Grid snap={snap} units={units.filter(u => u.kind !== 'tenant')} staged={[]} history={[]} focus={null} onSelect={vi.fn()} onOpenStaged={vi.fn()} onOpenRouter={vi.fn()} />)
    expect(screen.getByText('None yet. Forge one.')).toBeInTheDocument()
  })

  it('on a phone: one line, the panels in a sheet; choosing closes it', async () => {
    narrowAs(true)
    const user = userEvent.setup()
    const p = show()
    const mini = document.querySelector('.mini-hud') as HTMLElement
    expect(mini.textContent).toMatch(/example\.com.*cpu \d+% · mem \d+%/)
    expect(within(mini).getByText('1 PR')).toBeInTheDocument()
    expect(document.querySelector('.sheet')).toBeNull()
    await user.click(mini)
    const sheet = document.querySelector('.sheet') as HTMLElement
    fireEvent.click(sheet) // clicks inside stay inside
    await user.click(within(sheet).getByText('whoami'))
    expect(p.onSelect).toHaveBeenCalledWith('whoami')
    expect(document.querySelector('.sheet')).toBeNull()
  })

  it('useNarrow follows the media query', () => {
    const { fire } = narrowAs(false)
    const { result } = renderHook(() => useNarrow())
    expect(result.current).toBe(false)
    act(() => fire(true))
    expect(result.current).toBe(true)
  })
})
