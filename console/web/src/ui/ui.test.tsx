import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUnits, type Unit } from '../lib/model'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { CommandPalette, type Command } from './CommandPalette'
import { Diff, YamlView } from './Diff'
import { Copy, Dot, Gauge, Panel, Pill, PodBar, Sparkline } from './hud'
import * as icons from './icons'
import { Inspector } from './Inspector'
import { StageModal } from './StageModal'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('hud', () => {
  it('Panel: title, right side, tone and corners', () => {
    const { container } = render(<Panel title="T" right={<b>R</b>} tone="bad" className="x">body</Panel>)
    expect(screen.getByText('T')).toBeInTheDocument()
    expect(screen.getByText('R')).toBeInTheDocument()
    expect(container.firstChild).toHaveClass('panel', 'tone-bad', 'x')
    expect(container.querySelectorAll('.corner')).toHaveLength(4)
    const bare = render(<Panel>only</Panel>).container
    expect(bare.querySelector('.panel-head')).toBeNull()
  })
  it.each([[0.5, '50', 182], [0.7, '70', 40], [0.9, '90', 352], [1.4, '100', 352], [-1, '0', 182]])('Gauge %s: %s%%, hue %s', (v, pct, hue) => {
    const { container } = render(<Gauge value={v} label="CPU" sub="1 / 2" />)
    expect(container.querySelector('.gauge-val')?.textContent).toBe(`${pct}%`)
    expect(container.querySelector('.gauge-arc')?.getAttribute('stroke')).toBe(`hsl(${hue} 100% 60%)`)
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
  })
  it('Gauge: unknown is a dash', () => {
    const { container } = render(<Gauge value={null} label="CPU" />)
    expect(container.querySelector('.gauge-val')?.textContent).toBe('—')
    expect(container.querySelector('.gauge-sub')).toBeNull()
  })
  it('Sparkline: a flat line until there are two samples, then a path ending in a dot', () => {
    const one = render(<Sparkline data={[{ t: 0, cpu: 0.5, mem: 0.5 }]} k="cpu" />).container
    expect(one.querySelector('path')).toBeNull()
    expect(one.querySelector('line')).not.toBeNull()
    const two = render(<Sparkline data={[{ t: 0, cpu: 0.1, mem: 0 }, { t: 1, cpu: 0.6, mem: 0 }]} k="cpu" />).container
    expect(two.querySelectorAll('path')).toHaveLength(2)
    expect(two.querySelector('.spark-dot')).not.toBeNull()
  })
  it('Dot pulses when unhealthy or asked; Pill tones', () => {
    const { container } = render(<><Dot health="degraded" /><Dot health="healthy" /><Dot health="healthy" pulse /><Pill title="t">x</Pill></>)
    const dots = container.querySelectorAll('.dot')
    expect([...dots].map(d => d.classList.contains('pulse'))).toEqual([true, false, true])
    expect(screen.getByText('x')).toHaveClass('pill-dim')
    expect(screen.getByTitle('t')).toBeInTheDocument()
  })
  it('PodBar: a segment per pod, at most 24 and a count', () => {
    const { container } = render(<PodBar statuses={Array(30).fill('running').concat(['crash'])} />)
    expect(container.querySelectorAll('.seg')).toHaveLength(24)
    expect(screen.getByText('+7')).toBeInTheDocument()
  })
  it('Copy: copies, and flashes', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const outer = vi.fn()
    render(<div onClick={outer}><Copy text="hello" /></div>)
    const b = screen.getByTitle('Copy')
    fireEvent.click(b)
    expect(writeText).toHaveBeenCalledWith('hello')
    expect(outer).not.toHaveBeenCalled()
    expect(b).toHaveClass('copied')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(b).not.toHaveClass('copied')
  })
  it('every icon renders an svg and takes props', () => {
    for (const [name, Icon] of Object.entries(icons)) {
      const { container, unmount } = render(<Icon width={33} data-testid={name} />)
      const svg = container.querySelector('svg')!
      expect(svg.getAttribute('width')).toBe('33')
      expect(svg.children.length).toBeGreaterThan(0)
      unmount()
    }
  })
})

describe('Diff and YamlView', () => {
  it('shows a line diff with counts', () => {
    const { container } = render(<Diff path="apps/web.yaml" before={'a\nb\n'} after={'a\nc\nd\n'} />)
    expect(screen.getByText('apps/web.yaml')).toBeInTheDocument()
    expect(screen.getByText('+2')).toBeInTheDocument()
    expect(screen.getByText('−1')).toBeInTheDocument()
    expect([...container.querySelectorAll('.dl')].map(l => l.className.replace('dl dl-', ''))).toEqual(['eq', 'del', 'add', 'add'])
  })
  it('no path: no head; nothing at all: (empty)', () => {
    const { container } = render(<Diff before="" after="" />)
    expect(container.querySelector('.diff-head')).toBeNull()
    expect(screen.getByText('(empty)')).toBeInTheDocument()
  })
  it('colours YAML: keys, numbers, booleans, strings, comments', () => {
    const { container } = render(<YamlView text={'# head\nname: web # the name\nport: 80\non: true\nimage: "x"\n- item\nurl: "a # b"'} />)
    const cls = (c: string) => [...container.querySelectorAll(`.${c}`)].map(e => e.textContent)
    expect(cls('y-com')).toEqual(['# head', '# the name'])
    expect(cls('y-key')).toEqual(['name', 'port', 'on', 'image', 'url'])
    expect(cls('y-num')).toEqual(['80'])
    expect(cls('y-bool')).toEqual(['true'])
    expect(cls('y-str')).toEqual(['"x"', '"a # b"'])
    expect(cls('y-val')).toContain('- item')
    expect(container.querySelectorAll('.ln')).toHaveLength(7)
  })
})

describe('CommandPalette', () => {
  const cmds = (): Command[] => [
    { id: 'g', group: 'Views', label: 'Grid', hint: 'the cluster', run: vi.fn() },
    { id: 'd', group: 'Views', label: 'DNS', hint: 'records', run: vi.fn() },
    { id: 'e', group: 'Reconfigure', label: 'Edit whoami', run: vi.fn() },
  ]
  it('lists by group, filters, picks with arrows and Enter', async () => {
    const user = userEvent.setup()
    const c = cmds(), onClose = vi.fn()
    render(<CommandPalette commands={c} onClose={onClose} />)
    const input = screen.getByPlaceholderText(/Jump to/)
    expect(input).toHaveFocus()
    expect(screen.getAllByText(/Views|Reconfigure/).map(e => e.textContent)).toEqual(['Views', 'Reconfigure'])
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}{Enter}')
    expect(c[1].run).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })
  it('fuzzy matches labels and hints; nothing: no match', async () => {
    const user = userEvent.setup()
    render(<CommandPalette commands={cmds()} onClose={vi.fn()} />)
    const input = screen.getByPlaceholderText(/Jump to/)
    await user.type(input, 'recor')
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['DNSrecords'])
    await user.clear(input)
    await user.type(input, 'ewm') // e..w..m: Edit whoami
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Edit whoami'])
    await user.clear(input)
    await user.type(input, 'zzz')
    expect(screen.getByText('No match.')).toBeInTheDocument()
    await user.keyboard('{Enter}') // nothing to run
  })
  it('click runs; hover picks; Escape and the backdrop close', async () => {
    const user = userEvent.setup()
    const c = cmds(), onClose = vi.fn()
    const { container } = render(<CommandPalette commands={c} onClose={onClose} />)
    await user.hover(screen.getByText('Edit whoami'))
    expect(screen.getByText('Edit whoami').closest('button')).toHaveClass('on')
    await user.click(screen.getByText('Grid'))
    expect(c[0].run).toHaveBeenCalled()
    await user.click(screen.getByPlaceholderText(/Jump to/))
    await user.keyboard('{Escape}')
    fireEvent.click(container.querySelector('.palette-back')!)
    expect(onClose).toHaveBeenCalledTimes(3)
  })
})

describe('StageModal', () => {
  beforeEach(() => { vi.useFakeTimers() })
  const changes = [{ path: 'apps/web.yaml', content: 'name: web\nreplicas: 2\n', before: 'name: web\n' }]
  it('opens a pull request with the edited title and body, then says so', async () => {
    const api = fakeAPI()
    const onDone = vi.fn(), onClose = vi.fn()
    render(<StageModal title="Scale web" body="Two." changes={changes} demo onClose={onClose} onDone={onDone} />)
    expect(screen.getByText('STAGE CHANGE · 1 file')).toBeInTheDocument()
    expect(screen.getByText('apps/web.yaml')).toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue('Scale web'), { target: { value: 'Scale web to 2' } })
    fireEvent.change(screen.getByDisplayValue('Two.'), { target: { value: 'Two. Please.' } })
    fireEvent.click(screen.getByRole('button', { name: /Open pull request/ }))
    expect(screen.getByText(/Transmitting/)).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(1200))
    expect(api.proposed).toEqual([{ title: 'Scale web to 2', body: 'Two. Please.', changes }])
    expect(screen.getByText('Pull request #101 is staged')).toBeInTheDocument()
    expect(screen.getByText(/it merges itself/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Open on GitHub/ })).toHaveAttribute('href', 'https://github.com/example/homelab/pull/101')
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ number: 101 }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalled()
  })
  it('shows the error, and needs a title', async () => {
    const api = fakeAPI()
    api.set({ proposeError: { status: 403, body: { error: 'read-only: nope' } } })
    render(<StageModal danger title="Remove web" body="" changes={[{ path: 'apps/web.yaml', delete: true, before: 'x' }, { path: 'router/portforward-a.yaml', delete: true }]} demo={false} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(screen.getByText('REMOVE · 2 files')).toBeInTheDocument()
    expect(screen.getByText('apps/web.yaml (deleted)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Stage removal/ }))
    await act(() => vi.advanceTimersByTimeAsync(1200))
    expect(screen.getByText('read-only: nope')).toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue('Remove web'), { target: { value: ' ' } })
    expect(screen.getByRole('button', { name: /Stage removal/ })).toBeDisabled()
  })
  it('the backdrop closes it, but not while sending', async () => {
    fakeAPI()
    const onClose = vi.fn()
    render(<StageModal title="t" body="" changes={changes} before="name: web\n" demo={false} onClose={onClose} onDone={vi.fn()} />)
    fireEvent.click(document.querySelector('.modal')!)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('.modal-back')!)
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Open pull request/ }))
    fireEvent.click(document.querySelector('.modal-back')!)
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(1200))
  })
})

describe('Inspector', () => {
  const snap = demoSnap()
  const units = buildUnits(snap, demoRepo().apps)
  const unit = (id: string) => units.find(u => u.id === id)!
  const show = (u: Unit, s = snap) => {
    const p = { onClose: vi.fn(), onEdit: vi.fn(), onDecommission: vi.fn() }
    render(<Inspector unit={u} snap={s} {...p} />)
    return p
  }
  it('a tenant app with a load balancer and a router forward kept in git', async () => {
    const user = userEvent.setup()
    const p = show(unit('minecraft'))
    expect(screen.getByText(/TENANT APP · ns\/minecraft/)).toBeInTheDocument()
    expect(screen.getAllByText('192.0.2.210').length).toBeGreaterThan(0)
    expect(screen.getByText(/on gateway, kept in git/)).toBeInTheDocument()
    expect(screen.getByText('WAN :25565/tcp')).toBeInTheDocument()
    expect(screen.getByText(/apps\/minecraft\.yaml/)).toBeInTheDocument() // the spec
    await user.click(screen.getByRole('button', { name: /Reconfigure/ }))
    expect(p.onEdit).toHaveBeenLastCalledWith()
    await user.click(screen.getByRole('button', { name: /Expose a port/ }))
    expect(p.onEdit).toHaveBeenLastCalledWith('ports')
    await user.click(screen.getByRole('button', { name: /Decommission/ }))
    expect(p.onDecommission).toHaveBeenCalled()
    await user.click(screen.getByTitle('Close (Esc)'))
    expect(p.onClose).toHaveBeenCalled()
  })
  it('a degraded app: its failing pod and the Application’s links', () => {
    show(unit('dashboard'))
    expect(screen.getByText('Degraded')).toBeInTheDocument()
    expect(screen.getAllByTitle('Open in Argo CD')[0]).toHaveAttribute('href', 'https://argocd.example.com/applications/argocd/dashboard')
    expect(document.querySelector('.st-bg-crash')).not.toBeNull()
  })
  it('a load balancer without forwards: the rules to add, copyable', () => {
    const s = demoSnap()
    s.router = undefined
    show(unit('minecraft'), s)
    expect(screen.getByText('to reach it from the internet')).toBeInTheDocument()
    expect(screen.getAllByTitle('Copy').length).toBeGreaterThan(0)
  })
  it('a platform component: where to configure it; no actions', () => {
    const u = units.find(x => x.kind === 'platform' && x.component === 'monitoring')!
    show(u)
    expect(screen.getByText(/PLATFORM · monitoring/)).toBeInTheDocument()
    expect(screen.getByText('components.monitoring')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Reconfigure/ })).toBeNull()
    expect(screen.getByText('Storage')).toBeInTheDocument()
    expect(screen.getByText('Services')).toBeInTheDocument()
  })
  it('read-only, own chart, or no file: actions off and why', () => {
    const ro = demoSnap()
    ro.cluster.repo.writable = false
    show(unit('whoami'), ro)
    expect(screen.getByRole('button', { name: /Reconfigure/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Decommission/ })).toBeDisabled()
  })
  it('an app that brings its own chart', () => {
    const u = { ...unit('whoami'), file: { ...unit('whoami').file!, sha: 'byo', content: 'name: whoami\nchart: { name: x }\n' } }
    show(u)
    expect(screen.getByText(/brings its own chart/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Reconfigure/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Decommission/ })).toBeEnabled()
  })
  it('a tenant without a file, and a system namespace without pods', () => {
    show({ ...unit('whoami'), file: undefined })
    expect(screen.getByText(/comes from another tenant repo/)).toBeInTheDocument()
    const sys: Unit = { ...unit('whoami'), kind: 'system', file: undefined, pods: [], apps: [], services: [], ingresses: [], volumes: [] }
    render(<Inspector unit={sys} snap={snap} onClose={vi.fn()} onEdit={vi.fn()} onDecommission={vi.fn()} />)
    expect(screen.getByText(/SYSTEM · ns/)).toBeInTheDocument()
    expect(screen.getByText('No pods.')).toBeInTheDocument()
  })
  it('pods with several containers list them', () => {
    const u = unit('reader')
    const pod = { ...u.pods[0], restarts: 2, reason: 'OOMKilled', containers: [
      { name: 'app', image: 'i', ready: true, restarts: 0, state: 'running' as const, cpu: 5, memory: 1 << 20, memoryLimit: 2 << 20 },
      { name: 'proxy', image: 'i', sidecar: true, ready: false, restarts: 3, state: 'waiting' as const, reason: 'CrashLoopBackOff', cpu: 0, memory: 0 },
    ] }
    show({ ...u, pods: [pod] })
    expect(screen.getByText('sidecar')).toBeInTheDocument()
    expect(screen.getByText(/OOMKilled/)).toBeInTheDocument()
    expect(within(document.querySelector('.pod-cs')!).getAllByText(/↻|MiB|Mi/).length).toBeGreaterThan(0)
  })
})
