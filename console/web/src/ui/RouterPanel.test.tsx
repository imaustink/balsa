import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { RouterPanel } from './RouterPanel'

afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => {})

function show(o: { snap?: ReturnType<typeof demoSnap>; repo?: ReturnType<typeof demoRepo> | null } = {}) {
  const api = fakeAPI()
  const p = { onClose: vi.fn(), onStaged: vi.fn() }
  render(<RouterPanel snap={o.snap ?? demoSnap()} repo={o.repo === undefined ? demoRepo() : o.repo} {...p} />)
  return { api, ...p, user: userEvent.setup() }
}

describe('RouterPanel', () => {
  it('lists the forwards, which are the console’s, and their state', async () => {
    const { user, onClose } = show()
    expect(screen.getByText('ROUTER · 192.0.2.1')).toBeInTheDocument()
    expect(screen.getByText('gateway')).toBeInTheDocument()
    const rows = document.querySelectorAll('.fw-row')
    expect(rows).toHaveLength(4)
    const mc = [...rows].find(r => r.textContent!.includes('192.0.2.210'))!
    expect(within(mc as HTMLElement).getByText(/staged by the console/)).toBeInTheDocument()
    expect(within(mc as HTMLElement).getByText('minecraft/minecraft-lb', { exact: false })).toBeInTheDocument()
    const ssh = [...rows].find(r => r.textContent!.includes(':2222'))!
    expect(ssh.textContent).toContain('kept elsewhere in git')
    expect(ssh.textContent).toContain('→22') // a different port inside
    expect(within(ssh as HTMLElement).queryByTitle(/Remove this forward/)).toBeNull()
    expect(screen.getAllByText('live')).toHaveLength(4)
    await user.click(screen.getByTitle('Close (Esc)'))
    expect(onClose).toHaveBeenCalled()
  })

  it('removes one of its own forwards, by pull request', async () => {
    const { user, api, onStaged } = show()
    await user.click(screen.getByTitle(/Remove this forward/))
    expect(screen.getByDisplayValue('Remove port forward minecraft java')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Stage removal/ }))
    await settle()
    expect(api.proposed[0].changes).toEqual([{ path: 'router/forwards/portforward-minecraft-java.yaml', delete: true, before: expect.any(String) }])
    expect(api.proposed[0].body).toContain('WAN :25565/tcp')
    await screen.findByText(/is staged/, undefined, { timeout: 3000 })
    expect(onStaged).toHaveBeenCalled()
  })

  it('opens a new forward to a load balancer port', async () => {
    const { user, api } = show()
    await user.click(screen.getByRole('button', { name: /New port forward/ }))
    const stage = screen.getByRole('button', { name: 'Stage pull request' })
    expect(stage).toBeDisabled()
    await user.selectOptions(screen.getByRole('combobox', { name: /To/ }), '192.0.2.207') // blocky: two ports
    expect(screen.getByDisplayValue('53')).toBeInTheDocument()
    expect(screen.getByDisplayValue('blocky-lb-53')).toBeInTheDocument() // the object name follows
    // its ports as chips; UDP picks the protocol
    await user.click(screen.getByRole('button', { name: 'dns 53/udp' }))
    expect((screen.getByRole('combobox', { name: /Protocol/ }) as HTMLSelectElement).value).toBe('udp')
    await user.type(screen.getByPlaceholderText('Minecraft'), 'LAN DNS')
    expect(screen.getByDisplayValue('lan-dns-53')).toBeInTheDocument()
    await user.click(stage)
    await user.click(screen.getByRole('button', { name: /Open pull request/ }))
    await settle()
    const c = api.proposed[0]
    expect(c.title).toBe('Forward :53 to 192.0.2.207')
    expect(c.changes[0].path).toBe('router/forwards/portforward-lan-dns-53.yaml')
    expect(parse(c.changes[0].content!).spec).toMatchObject({ name: 'LAN DNS', protocol: 'udp', wanPort: '53', forwardIP: '192.0.2.207', enabled: true })
    expect(c.body).toContain('(blocky-system/blocky-lb)')
  })

  it('checks the draft: a taken port, a bad address; a custom address; cancel', async () => {
    const { user } = show()
    await user.click(screen.getByRole('button', { name: /New port forward/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: /To/ }), '__custom')
    await user.type(screen.getByPlaceholderText('192.0.2.50'), 'nas')
    await user.type(screen.getByPlaceholderText('25565'), '443')
    expect(screen.getByText(/nas: an IPv4 address/)).toBeInTheDocument()
    expect(screen.getByText(/WAN :443 tcp is taken by Cluster HTTPS/)).toBeInTheDocument()
    const id = screen.getByDisplayValue('forward-443')
    await user.clear(id)
    await user.type(id, 'My Fwd-')
    expect(screen.getByDisplayValue('my-fwd-')).toBeInTheDocument()
    expect(screen.getByText(/my-fwd-: lowercase letters/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: /New port forward/ })).toBeInTheDocument()
  })

  it('shows staged forwards: new ones and removals', () => {
    const repo = demoRepo({
      proposals: [{ number: 9, title: 't', url: 'https://x/9', branch: 'b', created: '', changes: [
        { path: 'router/forwards/portforward-game.yaml', content: 'spec:\n  wanPort: "7777"\n  forwardIP: 192.0.2.9\n' },
        { path: 'router/forwards/portforward-minecraft-java.yaml', delete: true },
      ] }],
    })
    show({ repo })
    expect(screen.getByText('removing')).toBeInTheDocument()
    expect(document.querySelector('.fw-row.staged')!.textContent).toContain('staged')
    expect(screen.getByRole('link', { name: '#9' })).toHaveAttribute('href', 'https://x/9')
    expect(screen.getByText(':7777')).toBeInTheDocument()
  })

  it('no router known: says why', () => {
    const s = demoSnap()
    s.router = undefined
    show({ snap: s })
    expect(screen.getByText(/doesn't know this router's port forwards/)).toBeInTheDocument()
  })

  it.each([
    ['read-only', (s: ReturnType<typeof demoSnap>) => { s.cluster.repo.writable = false; s.cluster.repo.readOnly = 'no token' }, 'Read-only: no token.'],
    ['nothing to copy', (s: ReturnType<typeof demoSnap>) => { s.router!.template = undefined }, 'No forwards yet to copy settings from.'],
    ['no folder', (s: ReturnType<typeof demoSnap>) => { s.cluster.repo.forwardsPath = undefined }, 'BALSA_ROUTER_FORWARDS_PATH'],
  ])('can’t add forwards: %s', (_, change, why) => {
    const s = demoSnap()
    change(s)
    show({ snap: s })
    expect(screen.queryByRole('button', { name: /New port forward/ })).toBeNull()
    expect(screen.getByText(why, { exact: false })).toBeInTheDocument()
  })

  it('an off forward, a failing one, and a router not ready', () => {
    const s = demoSnap()
    s.router!.ready = false
    s.router!.version = undefined
    s.router!.forwards[0] = { ...s.router!.forwards[0], enabled: false }
    s.router!.forwards[1] = { ...s.router!.forwards[1], ready: false, message: 'port in use' }
    show({ snap: s, repo: null })
    expect(screen.getByText('not ready')).toBeInTheDocument()
    expect(screen.getByText('off')).toBeInTheDocument()
    expect(screen.getByText('not applied')).toBeInTheDocument()
    expect(screen.getByText('port in use')).toBeInTheDocument()
  })
})
