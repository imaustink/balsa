import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { demoRepo, demoSnap, fakeAPI } from './test/api'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  ;(SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 10
  location.hash = ''
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
async function boot(o: Parameters<typeof fakeAPI>[0] = {}) {
  const api = fakeAPI(o)
  render(<App />)
  await tick(1500) // the boot screen
  return api
}
const go = async (hash: string) => { location.hash = hash; fireEvent(window, new HashChangeEvent('hashchange')); await tick() }
const where = () => document.querySelector('.crumbs .where')!.textContent

describe('App', () => {
  it('boots: the boot screen, then the grid', async () => {
    fakeAPI()
    render(<App />)
    expect(document.querySelector('.boot')).not.toBeNull()
    await tick(1500)
    expect(document.querySelector('.boot')).toBeNull()
    expect(where()).toBe('Grid')
    expect(screen.getByText('Live')).toBeInTheDocument()
    expect(screen.getByText('Demo')).toBeInTheDocument()
  })

  it('the boot screen shows why it’s stuck', async () => {
    fakeAPI({ snapshot: { status: 503, body: { error: 'reading the cluster...' } } as never })
    render(<App />)
    await tick(1500)
    expect(document.querySelector('.boot-err')!.textContent).toBe('reading the cluster...')
  })

  it('every view by its hash, the rail and the tab bar', async () => {
    await boot()
    for (const [hash, name] of [['#/apps', 'Apps'], ['#/forge', 'Forge'], ['#/dns', 'DNS'], ['#/firewall', 'Firewall'], ['#/network', 'Network'], ['#/staged', 'Staged'], ['#/nowhere', 'Grid'], ['#/forge/whoami', 'Forge / whoami']] as const) {
      await go(hash)
      expect(where()).toBe(name)
    }
    const rail = document.querySelector('.rail') as HTMLElement
    expect(within(rail).getByText('Staged').closest('a')!.querySelector('.badge')!.textContent).toBe('1')
    expect(within(rail).getByText('Grid').closest('a')).toHaveAttribute('href', '#/grid')
    expect(document.querySelectorAll('.tabbar a')).toHaveLength(7)
  })

  it('no Network tab when the console doesn\u2019t read the LAN', async () => {
    fakeAPI({ snapshot: demoSnap({ network: undefined }) })
    render(<App />)
    await tick(1500)
    expect(document.querySelectorAll('.tabbar a')).toHaveLength(6)
    expect(within(document.querySelector('.rail') as HTMLElement).queryByText('Network')).toBeNull()
  })

  it('the command palette: ⌘K, jump to a view; Ctrl+K toggles it', async () => {
    await boot()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const input = screen.getByPlaceholderText(/Jump to/)
    fireEvent.change(input, { target: { value: 'firewall' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await tick()
    expect(location.hash).toBe('#/firewall')
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true })
    expect(screen.getByPlaceholderText(/Jump to/)).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByPlaceholderText(/Jump to/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Search/ }))
    expect(screen.getByPlaceholderText(/Jump to/)).toBeInTheDocument()
  })

  it('the palette inspects an app, edits one, exposes a port, opens the router', async () => {
    await boot()
    const run = async (label: string) => {
      fireEvent.keyDown(window, { key: 'k', metaKey: true })
      fireEvent.change(screen.getByPlaceholderText(/Jump to/), { target: { value: label.toLowerCase() } })
      fireEvent.click(screen.getAllByText(label, { selector: '.palette-item span' })[0].closest('button')!)
      await tick()
    }
    await go('#/apps')
    await run('whoami')
    expect(document.querySelector('.inspector')!.textContent).toContain('ns/whoami')
    expect(location.hash).toBe('#/apps') // inspecting from the apps page stays there
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('.inspector')).toBeNull()
    await run('Edit reader')
    expect(location.hash).toBe('#/forge/reader')
    await run('Expose a port on minecraft')
    expect(location.hash).toBe('#/forge/minecraft?s=ports')
    await run('Router port forwards')
    expect(location.hash).toBe('#/grid')
    expect(document.querySelector('.router-panel')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('.router-panel')).toBeNull()
    await run('Provision a new app')
    expect(location.hash).toBe('#/forge')
  })

  it('the grid: select an app, reconfigure it; the router panel', async () => {
    await boot()
    const tenants = screen.getByText('Apps', { selector: '.panel-head span' }).closest('.panel') as HTMLElement
    fireEvent.click(within(tenants).getByText('whoami'))
    const insp = document.querySelector('.inspector') as HTMLElement
    fireEvent.click(within(insp).getByRole('button', { name: /Reconfigure/ }))
    await tick()
    expect(location.hash).toBe('#/forge/whoami')
    await go('#/grid')
    fireEvent.click(within(tenants.isConnected ? tenants : (screen.getByText('Apps', { selector: '.panel-head span' }).closest('.panel') as HTMLElement)).getByText('minecraft'))
    fireEvent.click(within(document.querySelector('.inspector') as HTMLElement).getByRole('button', { name: /Expose a port/ }))
    await tick()
    expect(location.hash).toBe('#/forge/minecraft?s=ports')
    await go('#/grid')
    fireEvent.click(document.querySelector('.router-box')!)
    expect(document.querySelector('.router-panel')).not.toBeNull()
    fireEvent.click(within(document.querySelector('.router-panel') as HTMLElement).getByTitle('Close (Esc)'))
    expect(document.querySelector('.router-panel')).toBeNull()
  })

  it('decommissions an app: its file and its console forwards; forwards kept elsewhere are named', async () => {
    const s = demoSnap()
    // a forward to minecraft kept elsewhere in git, too
    s.router!.forwards.push({ id: 'mc-bedrock', name: 'MC Bedrock', protocol: 'udp', wanPort: '19132', forwardIP: '192.0.2.210', enabled: true, ready: true })
    const api = await boot({ snapshot: s })
    await go('#/apps')
    fireEvent.click([...document.querySelectorAll('.at-row')].find(r => r.textContent!.includes('minecraft'))!)
    fireEvent.click(within(document.querySelector('.inspector') as HTMLElement).getByRole('button', { name: /Decommission/ }))
    expect(screen.getByDisplayValue('Remove minecraft')).toBeInTheDocument()
    const body = (document.querySelector('.modal textarea') as HTMLTextAreaElement).value
    expect(body).toContain('kubectl delete namespace minecraft')
    expect(body).toContain('Also removes its router port forward: minecraft java (WAN :25565)')
    expect(body).toContain('**Still forwarded** to its address (kept elsewhere in git, remove by hand): MC Bedrock (WAN :19132)')
    fireEvent.click(screen.getByRole('button', { name: /Stage removal/ }))
    await tick(1200)
    expect(api.proposed[0].changes.map(c => [c.path, c.delete])).toEqual([['apps/minecraft.yaml', true], ['router/forwards/portforward-minecraft-java.yaml', true]])
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByDisplayValue('Remove minecraft')).toBeNull()
  })

  it('chips: warnings, a repo error, read-only, signal lost; the user, signing out', async () => {
    const s = demoSnap({ warnings: ['metrics: unavailable', 'argocd: forbidden'] })
    s.cluster.repo.writable = false
    s.cluster.repo.readOnly = 'no token'
    s.cluster.user = 'alice@example.com'
    s.cluster.signOut = '/auth/logout'
    const api = await boot({ snapshot: s, repo: demoRepo({ error: 'rate limited' }) })
    expect(document.querySelector('.warn-chip[title^="metrics: unavailable"]')).toHaveTextContent('2')
    expect(screen.getByTitle('rate limited')).toHaveTextContent('repo')
    expect(screen.getByTitle('no token')).toHaveTextContent('READ-ONLY')
    expect(screen.getByRole('button', { name: /New app/ })).toBeDisabled()
    expect(screen.getByText('AL')).toHaveAttribute('href', '/auth/logout')
    api.set({ snapshot: { status: 502, body: { error: 'gone' } } })
    await tick(4000)
    expect(screen.getByText('Connection lost')).toBeInTheDocument()
  })

  it('a user without a sign-out link: initials only', async () => {
    const s = demoSnap()
    s.cluster.user = 'bob'
    await boot({ snapshot: s })
    expect(screen.getByTitle('bob')).toHaveTextContent('BO')
    fireEvent.click(screen.getByRole('button', { name: /New app/ }))
    await tick()
    expect(location.hash).toBe('#/forge')
  })
})
