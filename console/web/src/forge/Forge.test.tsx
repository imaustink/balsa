import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import type { AppFile } from '../lib/api'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { Forge } from './Forge'

afterEach(() => vi.unstubAllGlobals())

function show(o: { editing?: string; focusSection?: string; snap?: ReturnType<typeof demoSnap> } = {}) {
  const api = fakeAPI()
  const repo = demoRepo()
  const editing = o.editing ? repo.apps.find(f => f.name === o.editing) : undefined
  const p = { onDone: vi.fn(), onStaged: vi.fn() }
  const r = render(<Forge snap={o.snap ?? demoSnap()} files={repo.apps} repo={repo} editing={editing} focusSection={o.focusSection}
    takenNames={new Set(['whoami', 'minecraft'])} {...p} />)
  return { api, ...p, ...r, user: userEvent.setup() }
}
const item = (label: string) => screen.getByText(label, { selector: '.fp-text b' }).closest('button')!
const node = (label: string) => screen.getAllByText(label, { selector: '.fn-text em' })[0].closest('.fnode') as HTMLElement
const button = (name: RegExp | string) => screen.getByRole('button', { name })
const settle = () => act(async () => {})

describe('Forge: a new app', () => {
  it('starts empty; drag an App in, name it; cancel takes it back off', async () => {
    const { user } = show()
    expect(screen.getByText('Provision an app')).toBeInTheDocument()
    expect(screen.getByText('Start with an app')).toBeInTheDocument()
    expect(button('Stage pull request')).toBeDisabled()
    fireEvent.click(item('App'))
    expect(screen.getByText('Add · App')).toBeInTheDocument()
    await user.click(button('Cancel'))
    expect(screen.getByText(/Drag an/)).toBeInTheDocument()
  })

  it('a forward and a DNS record on their own, with no app: staged together', async () => {
    const { user, api } = show()
    // dropped on the empty grid
    fireEvent.dragStart(item('Internet forward'), { dataTransfer: { setData: vi.fn() } })
    fireEvent.drop(document.querySelector('.fgrid')!, { dataTransfer: {} })
    expect(screen.getByText('Add · Internet forward · on its own')).toBeInTheDocument()
    // nothing filled in: it says what's missing
    await user.click(button('Add internet forward'))
    expect(screen.getByText(/an IPv4 address/)).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'To' }), '__custom')
    await user.type(screen.getByRole('textbox', { name: 'Address' }), '192.0.2.50')
    await user.type(screen.getByRole('textbox', { name: 'WAN port' }), '5001')
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'NAS')
    expect(screen.getByRole('textbox', { name: 'Object name' })).toHaveValue('nas-5001')
    await user.click(button('Add internet forward'))
    expect(node('Internet forward')).toHaveTextContent('WAN :5001')
    expect(screen.getByText('outside the cluster')).toBeInTheDocument()
    expect(screen.getByText('Open the network')).toBeInTheDocument()

    // a palette click: on its own, there's only one place for it
    await user.click(item('DNS record'))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'nas.example.com')
    await user.click(screen.getByRole('button', { name: /the ingress/ }))
    await user.click(button('Add dns record'))
    expect(node('DNS record')).toHaveTextContent('nas.example.com')

    // click one to change it
    fireEvent.click(node('Internet forward'))
    expect(screen.getByText('Configure · Internet forward · on its own')).toBeInTheDocument()
    await user.click(button('Cancel'))

    expect(screen.getByText('● Ready to stage')).toBeInTheDocument()
    await user.click(button('Stage pull request'))
    expect(screen.getByDisplayValue('2 network changes')).toBeInTheDocument()
    await user.click(button(/Open pull request/))
    await settle()
    const p = api.proposed[0]
    expect(p.changes.map(c => c.path)).toEqual(['router/forwards/portforward-nas-5001.yaml', 'balsa/blocky/values.yaml'])
    expect(p.body).toContain('- Router port forward: WAN :5001/tcp to 192.0.2.50:5001')
    expect(p.body).toContain('- DNS record: nas.example.com → 192.0.2.200')
  })

  it('with an app: a forward dropped on the grid stands beside it, and goes in the same pull request; removing it takes it off', async () => {
    const { user, api } = show({ editing: 'minecraft' })
    fireEvent.dragStart(item('Internet forward'), { dataTransfer: { setData: vi.fn() } })
    fireEvent.drop(document.querySelector('.fgrid')!, { dataTransfer: {} })
    await user.selectOptions(screen.getByRole('combobox', { name: 'To' }), '__custom')
    await user.type(screen.getByRole('textbox', { name: 'Address' }), '192.0.2.60')
    await user.type(screen.getByRole('textbox', { name: 'WAN port' }), '8443')
    await user.click(button('Add internet forward'))
    expect(screen.getAllByText('Internet forward', { selector: '.fn-text em' })).toHaveLength(2) // minecraft's, and this one
    await user.click(button('Stage pull request'))
    await user.click(button(/Open pull request/))
    await settle()
    expect(api.proposed[0].changes.map(c => c.path)).toEqual(['router/forwards/portforward-forward-8443.yaml'])

    fireEvent.click(screen.getByText('WAN :8443', { selector: '.fn-text b' }).closest('.fnode')!)
    await user.click(button('Remove'))
    await user.click(button('Remove it'))
    expect(screen.getAllByText('Internet forward', { selector: '.fn-text em' })).toHaveLength(1)
  })

  it('a firewall rule on the load balancer: the zones that reach it, and one more let in', async () => {
    const { user, api } = show({ editing: 'minecraft' })
    // who gets in now, by the router's policies
    const zone = (label: string) => screen.getByText(label, { selector: '.fzone b' }).closest('.fzone')!
    expect(zone('Internal')).toHaveTextContent('internal-to-cluster')
    expect(zone('Servers')).toHaveTextContent('same zone')
    expect(screen.queryByText('IoT', { selector: '.fzone b' })).toBeNull()

    fireEvent.dragStart(item('Firewall rule'), { dataTransfer: { setData: vi.fn() } })
    fireEvent.drop(node('Load balancer'), { dataTransfer: {} })
    expect(screen.getByText('Add · Firewall rule · on the load balancer')).toBeInTheDocument()
    // the first zone that can't get in, to its address and port
    expect(screen.getByRole('combobox', { name: 'From zone' })).toHaveValue('IoT')
    expect(screen.getByRole('textbox', { name: 'To addresses' })).toHaveValue('192.0.2.210')
    // Java on TCP, Bedrock on UDP: both
    expect(screen.getByRole('textbox', { name: 'Ports' })).toHaveValue('25565,19132')
    expect(screen.getByRole('combobox', { name: 'Protocol' })).toHaveValue('tcp_udp')
    expect(screen.getByText(/now blocked \(UniFi's default\); with this rule allowed/)).toBeInTheDocument()
    await user.click(button('Add firewall rule'))

    expect(node('Firewall rule')).toHaveTextContent('Allow IoT')
    expect(zone('IoT')).toHaveTextContent('by a new rule')
    await user.click(button('Stage pull request'))
    await user.click(button(/Open pull request/))
    await settle()
    const p = api.proposed[0]
    expect(p.changes.map(c => c.path)).toEqual(['router/forwards/firewall-iot-to-minecraft.yaml'])
    expect(parse(p.changes[0].content!).spec).toMatchObject({ action: 'ALLOW', source: { zone: 'IoT' }, destination: { zone: 'Servers', ips: ['192.0.2.210'], port: '25565,19132' } })
    expect(p.body).toContain('- Firewall policy: allow tcp+udp from IoT to 192.0.2.210 :25565,19132')
  })

  it('builds an app from components and stages it', async () => {
    const { user, api, onStaged } = show()
    fireEvent.dragStart(item('App'), { dataTransfer: { setData: vi.fn() } })
    fireEvent.drop(document.querySelector('.fgrid')!, { dataTransfer: {} })
    await user.type(screen.getByPlaceholderText('whoami'), 'wiki')
    await user.type(screen.getByPlaceholderText(/ghcr.io/), 'ghcr.io/requarks/wiki:2.5')
    await user.click(button('Add app'))
    expect(screen.getByText('apps/wiki.yaml', { exact: false })).toBeInTheDocument()

    // a website, from the + menu
    fireEvent.click(node('App').querySelector('.fn-add')!)
    await user.click(within(document.querySelector('.fn-menu') as HTMLElement).getByText('Website'))
    await user.click(button('Add website'))
    // a sign-in dropped on it
    fireEvent.dragStart(item('Sign-in'), { dataTransfer: { setData: vi.fn() } })
    fireEvent.dragOver(node('Website'), { dataTransfer: {} })
    fireEvent.drop(node('Website'), { dataTransfer: {} })
    await user.click(button('Add sign-in'))
    // a database and resources, by palette click
    await user.click(item('Postgres'))
    await user.click(button('Add postgres'))
    await user.click(item('Resources'))
    await user.click(button('Add resources'))
    expect(screen.getByText('● Ready to stage')).toBeInTheDocument()

    // the YAML, in the drawer
    await user.click(within(document.querySelector('.forge-head') as HTMLElement).getByRole('button', { name: 'YAML' }))
    expect(document.querySelector('.forge-drawer')!.textContent).toContain('wiki')
    await user.click(within(document.querySelector('.forge-drawer .tabs') as HTMLElement).getByRole('button', { name: 'Blueprint' }))
    expect(document.querySelector('.blueprint')).not.toBeNull()
    await user.click(within(document.querySelector('.forge-drawer .tabs') as HTMLElement).getByRole('button', { name: 'File' }))
    expect(document.querySelector('.diff')).not.toBeNull()
    await user.click(screen.getByTitle('Close'))
    expect(document.querySelector('.forge-drawer')).toBeNull()

    await user.click(button('Stage pull request'))
    expect(screen.getByDisplayValue('Add wiki')).toBeInTheDocument()
    await user.click(button(/Open pull request/))
    await settle()
    const p = api.proposed[0]
    expect(p.changes.map(c => c.path)).toEqual(['apps/wiki.yaml'])
    expect(parse(p.changes[0].content!)).toEqual({
      name: 'wiki', image: 'ghcr.io/requarks/wiki:2.5', port: 8080, host: 'wiki', sso: 'proxy',
      database: { enabled: true, size: '5Gi' }, resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '256Mi' } },
    })
    expect(p.body).toContain('Adds **wiki**')
    expect(p.body).toContain('https://wiki.example.com: public, behind the SSO proxy')
    expect(p.body).toContain('- Postgres, 5Gi')
    await screen.findByText(/is staged/, undefined, { timeout: 3000 })
    expect(onStaged).toHaveBeenCalled()
  })

  it('a preset: a game server with a port on a load balancer, forwarded', async () => {
    const { user, api } = show()
    await user.click(screen.getByText('Game server'))
    await user.type(screen.getByPlaceholderText('whoami'), 'valheim')
    await user.type(screen.getByPlaceholderText(/ghcr.io/), 'lloesche/valheim-server:latest')
    await user.click(button('Add app'))
    // "latest" is only a warning
    expect(screen.getByText(/“latest” isn’t a version/)).toBeInTheDocument()
    expect(node('Load balancer')).toBeInTheDocument()
    // give the LB an address, then forward the game port
    fireEvent.click(node('Load balancer'))
    await user.click(button('next free'))
    await user.click(button('Done'))
    fireEvent.dragStart(item('Internet forward'), { dataTransfer: { setData: vi.fn() } })
    fireEvent.drop(screen.getByText('game', { selector: '.fn-text b' }).closest('.fnode')!, { dataTransfer: {} })
    await user.click(button('Add internet forward'))
    // the demo forwards 25565 already (Minecraft)
    expect(screen.getByText(/taken by minecraft java/)).toBeInTheDocument()
    const wan = screen.getByDisplayValue('25565')
    await user.clear(wan)
    await user.type(wan, '2456')
    await user.click(button('Add internet forward'))
    await user.click(button('Stage pull request'))
    await user.click(button(/Open pull request/))
    await settle()
    const p = api.proposed[0]
    expect(p.changes.map(c => c.path)).toEqual(['apps/valheim.yaml', 'router/forwards/portforward-valheim-game.yaml'])
    expect(parse(p.changes[1].content!).spec).toMatchObject({ wanPort: '2456', forwardPort: '25565', forwardIP: '192.0.2.201', protocol: 'tcp' })
    expect(p.body).toContain('Router port forward: WAN :2456/tcp to 192.0.2.201:25565')
  })

  it('errors: a taken name; the status jumps to the component', async () => {
    const { user } = show()
    await user.click(screen.getByText('Worker'))
    await user.type(screen.getByPlaceholderText('whoami'), 'whoami')
    await user.type(screen.getByPlaceholderText(/ghcr.io/), 'x:1')
    await user.click(button('Add app'))
    expect(screen.getByText(/already taken/)).toBeInTheDocument() // shown in the prompt
    await user.clear(screen.getByPlaceholderText('whoami'))
    await user.type(screen.getByPlaceholderText('whoami'), 'fine')
    await user.click(button('Add app'))
    // a component with an error: the status names it, and opens it
    await user.click(item('Health check'))
    const path = screen.getByDisplayValue('/healthz')
    await user.clear(path)
    await user.type(path, '/h')
    await user.click(button('Add health check'))
    fireEvent.click(node('Health check'))
    await user.clear(screen.getByDisplayValue('/h'))
    await user.type(screen.getByPlaceholderText('/healthz'), 'h')
    expect(button('Done')).toBeDisabled() // edit mode shows errors at once
    await user.click(button('Cancel'))
    expect(button('Stage pull request')).toBeEnabled()
  })
})

describe('Forge: an existing app', () => {
  it('draws what the file has; an untouched file has nothing to stage', () => {
    show({ editing: 'minecraft' })
    expect(screen.getByText('Edit')).toBeInTheDocument()
    expect(screen.getByText('No changes yet')).toBeInTheDocument()
    expect(node('Load balancer')).toBeInTheDocument()
    expect(screen.getByText('WAN :25565')).toBeInTheDocument()
    expect(button('Stage pull request')).toBeDisabled()
  })

  it('Reloader: restarts the app when its secret changes; a cluster without it says so', async () => {
    const { user, api } = show({ editing: 'dashboard' })
    await user.click(item('Reloader'))
    const p = document.querySelector('.prompt') as HTMLElement
    expect(within(p).getByText('Add · Reloader')).toBeInTheDocument()
    expect(p.querySelector('.reload-list')!.textContent).toMatch(/^secret\//)
    expect(within(p).queryByText(/isn’t on in this cluster/)).toBeNull()
    await user.click(button('Add reloader'))
    expect(node('Reloader')).toHaveTextContent('1 secret watched')
    await user.click(button('Stage pull request'))
    await user.click(button(/Open pull request/))
    await settle()
    expect(parse(api.proposed[0].changes[0].content!).reload).toBe(true)
    expect(api.proposed[0].body).toContain('- Restarts when a secret it reads changes (Reloader)')
  })

  it('Reloader on a cluster that has none: a warning on the component', async () => {
    const snap = demoSnap()
    snap.apps = (snap.apps ?? []).filter(a => a.component !== 'reloader')
    const { user } = show({ editing: 'dashboard', snap })
    await user.click(item('Reloader'))
    expect(screen.getByText(/The reloader component isn’t on in this cluster/)).toBeInTheDocument()
    await user.click(button('Add reloader'))
    expect(node('Reloader').querySelector('.fn-badge.warn')).toHaveAttribute('title', expect.stringMatching(/isn’t on in this cluster/))
  })

  it('a change stages only that change', async () => {
    const { user, api } = show({ editing: 'whoami' })
    fireEvent.click(node('App'))
    expect(screen.getByDisplayValue('whoami')).toBeDisabled()
    await user.click(within(document.querySelector('.prompt') as HTMLElement).getByRole('button', { name: '+' }))
    await user.click(button('Done'))
    await user.click(within(document.querySelector('.forge-head') as HTMLElement).getByRole('button', { name: 'Diff' }))
    expect(document.querySelector('.diff-head')!.textContent).toContain('+1')
    await user.click(button('Stage pull request'))
    expect(screen.getByDisplayValue('Update whoami')).toBeInTheDocument()
    await user.click(button(/Open pull request/))
    await settle()
    const before = demoRepo().apps.find(f => f.name === 'whoami')!.content
    const after = api.proposed[0].changes[0].content!
    expect(parse(after).replicas).toBe((parse(before).replicas ?? 1) + 1)
    const changed = after.split('\n').filter(l => !before.split('\n').includes(l))
    expect(changed).toHaveLength(1)
  })

  it('removing a component: the prompt, then the file loses it', async () => {
    const { user } = show({ editing: 'minecraft' })
    fireEvent.click(node('Volume'))
    await user.click(button('Remove'))
    expect(screen.getByText(/never prunes it/)).toBeInTheDocument()
    await user.click(button('Remove it'))
    expect(screen.queryByText('Volume', { selector: '.fn-text em' })).toBeNull()
    await user.click(within(document.querySelector('.forge-head') as HTMLElement).getByRole('button', { name: 'YAML' }))
    expect(document.querySelector('.forge-drawer')!.textContent).not.toContain('volumes')
  })

  it('removing the load balancer removes the console’s forward too', async () => {
    const { user, api } = show({ editing: 'minecraft' })
    fireEvent.click(node('Load balancer'))
    await user.click(button('Remove'))
    await user.click(button('Remove it'))
    await user.click(button('Stage pull request'))
    await user.click(button(/Open pull request/))
    await settle()
    const ch = api.proposed[0].changes
    expect(ch.map(c => [c.path, !!c.delete])).toEqual([['apps/minecraft.yaml', false], ['router/forwards/portforward-minecraft-java.yaml', true]])
    expect(api.proposed[0].body).toContain('Removes the router port forward')
  })

  it('“Expose a port” opens a new port at once', () => {
    show({ editing: 'minecraft', focusSection: 'ports' })
    expect(screen.getByText('Add · Port')).toBeInTheDocument()
  })

  it('raw YAML: edit it, back to the grid; bad YAML is refused', async () => {
    const alert = vi.fn()
    vi.stubGlobal('alert', alert)
    const { user } = show({ editing: 'whoami' })
    await user.click(within(document.querySelector('.forge-head') as HTMLElement).getByRole('button', { name: 'YAML' }))
    await user.click(button('edit raw yaml'))
    const ta = document.querySelector('textarea.raw') as HTMLTextAreaElement
    expect(document.querySelector('.fcanvas')).toHaveClass('locked')
    fireEvent.change(ta, { target: { value: ta.value.replace(/^replicas:.*$/m, '') + 'replicas: 4\n' } })
    await user.click(button('back to the grid'))
    expect(document.querySelector('.fcanvas')).not.toHaveClass('locked')
    expect(screen.getByText(/4 replicas/)).toBeInTheDocument()
    await user.click(button('edit raw yaml'))
    fireEvent.change(document.querySelector('textarea.raw')!, { target: { value: 'name: [oops' } })
    await user.click(button('back to the grid'))
    expect(alert).toHaveBeenCalledWith(expect.stringContaining('doesn’t parse'))
    // closing the drawer leaves raw mode too
    fireEvent.change(document.querySelector('textarea.raw')!, { target: { value: 'name: whoami\nimage: x:1\n' } })
    await user.click(screen.getByTitle('Close'))
    expect(screen.getByText(/^x:1/)).toBeInTheDocument()
  })

  it('read-only: can be looked at, not staged', () => {
    const s = demoSnap()
    s.cluster.repo.writable = false
    s.cluster.repo.readOnly = 'no token'
    show({ snap: s, editing: 'whoami' })
    expect(button('Stage pull request')).toBeDisabled()
    expect(button('Stage pull request')).toHaveAttribute('title', 'Read-only: no token')
  })

  it('a file that isn’t YAML opens as a blank app', () => {
    const repo = demoRepo()
    const bad: AppFile = { ...repo.apps[0], content: 'name: [x' }
    fakeAPI()
    render(<Forge snap={demoSnap()} files={[bad]} repo={repo} editing={bad} takenNames={new Set()} onDone={vi.fn()} onStaged={vi.fn()} />)
    expect(screen.getByText('new app', { selector: '.fn-text b' })).toBeInTheDocument()
  })
})
