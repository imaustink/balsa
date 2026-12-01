import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { Firewall } from './Firewall'

afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => {})
function show(o: { snap?: ReturnType<typeof demoSnap>; repo?: ReturnType<typeof demoRepo> | null } = {}) {
  const api = fakeAPI()
  const onStaged = vi.fn()
  render(<Firewall snap={o.snap ?? demoSnap()} repo={o.repo === undefined ? demoRepo() : o.repo} onStaged={onStaged} />)
  return { api, onStaged, user: userEvent.setup() }
}
const button = (name: RegExp | string) => screen.getByRole('button', { name })
const cell = (src: string, dst: string) => screen.getByTitle(new RegExp(`^${src} → ${dst}:`))
const policyRow = (name: string) => screen.getByText(name, { selector: '.fw-main b' }).closest('.fw-row') as HTMLElement
const check = () => document.querySelector('.fw-check') as HTMLElement
const fields = () => [...check().querySelectorAll('input')] as HTMLInputElement[]
const form = () => document.querySelector('.fw-form-panel') as HTMLElement
const selects = () => within(form()).getAllByRole('combobox')

describe('Firewall', () => {
  it('zones with their networks; the matrix; the policies', () => {
    show()
    expect(screen.getByText('FIREWALL · gateway · 7 policies · 2 custom zones')).toBeInTheDocument()
    const servers = screen.getByText('Servers', { selector: '.zone-name' }).closest('.zone-card')!
    expect(servers).toHaveClass('custom')
    expect(servers.textContent).toContain('VLAN 4 · 192.0.2.1/24')
    expect(screen.getByText('the internet')).toBeInTheDocument()
    // Internal → Servers: two allows, for some addresses
    expect(cell('Internal', 'Servers')).toHaveClass('allow')
    expect(cell('Internal', 'Servers').textContent).toContain('2')
    expect(cell('Internal', 'Servers').querySelector('.narrow')).not.toBeNull()
    expect(cell('Internal', 'Servers').title).toContain("UniFi's default: block")
    // no policy: UniFi's default
    expect(cell('External', 'Internal')).toHaveClass('def-block')
    expect(cell('External', 'Internal').textContent).toBe('≈ block')
    expect(cell('Internal', 'External').textContent).toBe('≈ allow')
    expect(cell('Gateway', 'Gateway').textContent).toBe('·')
    // the disabled block doesn't count
    expect(cell('IoT', 'External')).toHaveClass('def-allow')
    expect(document.querySelectorAll('.fw-row.pol')).toHaveLength(7)
    expect(within(policyRow('iot-no-internet')).getByText('off')).toBeInTheDocument()
    expect(within(policyRow('guest-to-printer')).getByText(/staged by the console/)).toBeInTheDocument()
    expect(within(policyRow('internal-to-bastion')).getByText(/kept elsewhere in git/)).toBeInTheDocument()
    expect(within(policyRow('internal-to-bastion')).queryByTitle('Edit')).toBeNull()
  })

  it('a cell filters the policies; again, or “show all”, clears it; an empty one offers to add', async () => {
    const { user } = show()
    await user.click(cell('Internal', 'Servers'))
    expect(screen.getByText(/Policies from Internal to Servers/)).toBeInTheDocument()
    expect(document.querySelectorAll('.fw-row.pol')).toHaveLength(2)
    await user.click(cell('Internal', 'Servers'))
    expect(document.querySelectorAll('.fw-row.pol')).toHaveLength(7)
    await user.click(cell('External', 'Internal'))
    expect(screen.getByText(/No policies: UniFi's default blocks it\./)).toBeInTheDocument()
    await user.click(button('add one'))
    expect(screen.getByText('New firewall policy')).toBeInTheDocument()
    expect((selects()[0] as HTMLSelectElement).value).toBe('External')
    expect((selects()[1] as HTMLSelectElement).value).toBe('Internal')
    await user.click(button('show all'))
    expect(document.querySelectorAll('.fw-row.pol')).toHaveLength(7)
    await user.click(cell('Internal', 'Hotspot'))
    expect(screen.getByText(/No policies: UniFi's default decides\./)).toBeInTheDocument()
  })

  it('checks a connection: allowed, blocked by default, same network, unknown address', async () => {
    const { user } = show()
    const [from, to] = fields()
    await user.type(to, '192.0.2.11')
    await user.clear(within(check()).getByDisplayValue('443'))
    await user.type(fields()[2], '22')
    expect(within(check()).getByText('Allowed')).toBeInTheDocument()
    expect(within(check()).getByText('internal-to-bastion')).toBeInTheDocument()
    expect(within(check()).getByText(/Internal → 192.0.2.11 \(Servers\) :22\/tcp/)).toBeInTheDocument()
    // port 80: no policy for the bastion; but Internal reaches the cluster? not .11
    await user.clear(fields()[2])
    await user.type(fields()[2], '80')
    expect(within(check()).getByText(/No policy: UniFi's default blocks it/)).toBeInTheDocument()
    // from an address on the servers' own network
    await user.clear(from)
    await user.type(from, '192.0.2.12')
    expect(within(check()).getByText(/Allowed|No policy|Blocked/)).toBeInTheDocument()
    await user.clear(from)
    await user.type(from, 'IoT')
    await user.clear(to)
    await user.type(to, '192.0.2.210')
    await user.clear(fields()[2])
    await user.type(fields()[2], '8123')
    expect(within(check()).getByText('iot-to-home-assistant')).toBeInTheDocument()
    await user.clear(to)
    await user.type(to, 'nas.lan')
    expect(within(check()).getByText(/not a zone, and not on a network/)).toBeInTheDocument()
  })

  it('ICMP has no port; a conflict says the order decides; the same network bypasses the firewall', async () => {
    const s = demoSnap()
    s.router!.firewall!.policies.push({ id: 'block-bastion', name: 'block-bastion', enabled: true, action: 'BLOCK', protocol: 'all', ready: true,
      source: { zone: 'Internal' }, destination: { zone: 'Servers', ips: ['192.0.2.11'] } })
    const { user } = show({ snap: s })
    const [from, to] = fields()
    await user.type(to, '192.0.2.11')
    await user.clear(within(check()).getByDisplayValue('443'))
    await user.type(fields()[2], '22')
    expect(within(check()).getByText(/the policies' order decides/)).toBeInTheDocument()
    await user.selectOptions(check().querySelector('select')!, 'icmp')
    expect(fields()[2]).toBeDisabled()
    await user.clear(from)
    await user.type(from, '198.51.100.9')
    await user.clear(to)
    await user.type(to, '198.51.100.10')
    expect(within(check()).getByText(/doesn't pass through the router's firewall/)).toBeInTheDocument()
  })

  it('adds a policy: action, zones, addresses from the cluster, ports', async () => {
    const { user, api, onStaged } = show()
    await user.click(button(/New policy/))
    const stage = button('Stage pull request')
    expect(stage).toBeDisabled()
    await user.click(button('block'))
    await user.selectOptions(selects()[0], 'IoT')
    // a cluster address: picks the zone too
    await user.click(screen.getByRole('button', { name: /minecraft\/minecraft-lb · 192.0.2.210/ }))
    expect((selects()[1] as HTMLSelectElement).value).toBe('Servers')
    expect(screen.getByText(/IoT → Servers: UniFi's default blocks/)).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('any'), '25565')
    expect(screen.getByDisplayValue('iot-to-servers-25565')).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('lan-to-nas'), 'No IoT gaming')
    expect(screen.getByDisplayValue('no-iot-gaming')).toBeInTheDocument()
    await user.selectOptions(selects()[3], 'yes')
    await user.click(stage)
    expect(screen.getByDisplayValue('Firewall: block TCP from IoT to Servers (192.0.2.210) on 25565')).toBeInTheDocument()
    await user.click(button(/Open pull request/))
    await settle()
    const p = api.proposed[0]
    expect(p.changes[0].path).toBe('router/forwards/firewall-no-iot-gaming.yaml')
    expect(parse(p.changes[0].content!).spec).toMatchObject({
      action: 'BLOCK', protocol: 'tcp', logging: true, name: 'No IoT gaming', deletionPolicy: 'Delete',
      source: { zone: 'IoT' }, destination: { zone: 'Servers', ips: ['192.0.2.210'], port: '25565' },
    })
    expect(p.body).toContain('Adds the firewall policy **No IoT gaming**')
    await screen.findByText(/is staged/, undefined, { timeout: 3000 })
    expect(onStaged).toHaveBeenCalled()
  })

  it('the policy form checks itself', async () => {
    const { user } = show()
    await user.click(button(/New policy/))
    await user.selectOptions(selects()[1], 'Servers')
    await user.type(screen.getByPlaceholderText('192.0.2.29, 192.0.2.0/28'), 'nas')
    expect(screen.getByText(/nas: an IPv4 address, a CIDR or a range/)).toBeInTheDocument()
    await user.clear(screen.getByPlaceholderText('192.0.2.29, 192.0.2.0/28'))
    await user.type(screen.getByPlaceholderText('any'), '80;443')
    expect(screen.getByText(/Port 80;443/)).toBeInTheDocument()
    await user.selectOptions(selects()[2], 'all')
    expect(screen.getByPlaceholderText('any')).toBeDisabled()
    expect(screen.getByText('✕ Ports need TCP or UDP')).toBeInTheDocument()
    const id = screen.getByDisplayValue(/internal-to-servers/)
    await user.clear(id)
    await user.type(id, 'servers-to-internal')
    expect(screen.getByText(/there's a policy by that name/)).toBeInTheDocument()
    // a cluster address, picked twice: off again
    const chip = screen.getByRole('button', { name: /blocky-system\/blocky-lb/ })
    await user.click(chip)
    expect(chip).toHaveClass('on')
    await user.click(chip)
    expect(chip).not.toHaveClass('on')
    await user.click(screen.getByTitle('Cancel'))
    expect(screen.queryByText('New firewall policy')).toBeNull()
  })

  it('an allow the default already gives: says it changes nothing', async () => {
    const { user } = show()
    await user.click(button(/New policy/))
    await user.selectOptions(selects()[1], 'External')
    await user.selectOptions(selects()[2], 'all')
    expect(screen.getByText(/This changes nothing on its own\./)).toBeInTheDocument()
  })

  it('its own policies: turn off, edit, remove', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { user, api } = show()
    const sent = () => act(() => vi.advanceTimersByTimeAsync(1200))
    const own = () => policyRow('guest-to-printer')
    await user.click(within(own()).getByText('turn off'))
    expect(screen.getByDisplayValue('Firewall: turn off guest-to-printer')).toBeInTheDocument()
    await user.click(button(/Open pull request/))
    await settle()
    expect(parse(api.proposed[0].changes[0].content!).spec.enabled).toBe(false)
    expect(api.proposed[0].changes[0].content).toContain('# Firewall policy, staged by balsa console.')
    await sent()
    await user.click(button('Close'))

    await user.click(within(own()).getByTitle('Edit'))
    expect(screen.getByText('Change guest-to-printer')).toBeInTheDocument()
    expect(within(form()).getAllByDisplayValue('guest-to-printer').at(-1)).toBeDisabled() // the object name
    expect(screen.getByDisplayValue('631,9100')).toBeInTheDocument()
    await user.clear(screen.getByDisplayValue('631,9100'))
    await user.type(screen.getByPlaceholderText('any'), '631')
    await user.click(button('Stage pull request'))
    await user.click(button(/Open pull request/))
    await settle()
    expect(api.proposed[1].changes[0]).toMatchObject({ path: 'router/forwards/firewall-guest-to-printer.yaml' })
    expect(parse(api.proposed[1].changes[0].content!).spec.destination.port).toBe('631')
    expect(api.proposed[1].body).toContain('Changes the firewall policy')
    await sent()
    await user.click(button('Close'))

    await user.click(within(own()).getByTitle(/Remove/))
    expect(screen.getByDisplayValue('Firewall: remove guest-to-printer')).toBeInTheDocument()
    await user.click(button(/Stage removal/))
    await settle()
    expect(api.proposed[2].changes[0]).toMatchObject({ path: 'router/forwards/firewall-guest-to-printer.yaml', delete: true })
    expect(api.proposed[2].body).toContain('falls back to the other policies')
    await sent()
    vi.useRealTimers()
  })

  it('a disabled own policy turns on', async () => {
    const s = demoSnap()
    const p = s.router!.firewall!.policies.find(x => x.id === 'guest-to-printer')!
    p.enabled = false
    const { user } = show({ snap: s })
    await user.click(within(policyRow('guest-to-printer')).getByText('turn on'))
    expect(screen.getByDisplayValue('Firewall: turn on guest-to-printer')).toBeInTheDocument()
  })

  it('staged policy changes: pending on the row, new ones listed', () => {
    const repo = demoRepo({ proposals: [{ number: 60, title: 't', url: 'https://x/60', branch: 'b', created: '', changes: [
      { path: 'router/forwards/firewall-guest-to-printer.yaml', delete: true },
      { path: 'router/forwards/firewall-lan-to-nas.yaml', content: 'x' },
    ] }] })
    show({ repo })
    expect(within(policyRow('guest-to-printer')).getByText('removing')).toBeInTheDocument()
    expect(within(policyRow('guest-to-printer')).queryByText('turn off')).toBeNull()
    const staged = document.querySelector('.fw-row.staged') as HTMLElement
    expect(within(staged).getByText('lan-to-nas')).toBeInTheDocument()
    expect(within(staged).getByRole('link', { name: '#60' })).toBeInTheDocument()
  })

  it('a policy observed only, one not applied, one logged; a custom zone not ready', () => {
    const s = demoSnap()
    const fw = s.router!.firewall!
    fw.policies[0] = { ...fw.policies[0], mode: 'Observe' }
    fw.policies[1] = { ...fw.policies[1], ready: false, message: 'zone not found', logging: true }
    fw.zones[0] = { ...fw.zones[0], ready: false, message: 'network missing' }
    show({ snap: s })
    expect(screen.getByText('observe')).toBeInTheDocument()
    expect(screen.getByText('not applied')).toBeInTheDocument()
    expect(screen.getByText('zone not found')).toBeInTheDocument()
    expect(screen.getByText(/· logged/)).toBeInTheDocument()
    expect(screen.getByTitle('network missing')).toHaveTextContent('not ready')
  })

  it.each([
    ['read-only', (s: ReturnType<typeof demoSnap>) => { s.cluster.repo.writable = false; s.cluster.repo.readOnly = 'no token' }, 'Read-only: no token.'],
    ['nothing to copy', (s: ReturnType<typeof demoSnap>) => { s.router!.firewall!.template = undefined }, 'No policies yet to copy settings from.'],
    ['no folder', (s: ReturnType<typeof demoSnap>) => { s.cluster.repo.forwardsPath = undefined }, 'BALSA_ROUTER_FORWARDS_PATH'],
  ])('can’t add policies: %s', (_, change, why) => {
    const s = demoSnap()
    change(s)
    show({ snap: s })
    expect(button(/New policy/)).toBeDisabled()
    expect(screen.getByText(why, { exact: false })).toBeInTheDocument()
    expect(screen.queryByText('turn off')).toBeNull()
  })

  it('no firewall known: says how to point the console at it', () => {
    const s = demoSnap()
    s.router!.firewall = undefined
    show({ snap: s })
    expect(screen.getByText(/doesn't know this router's firewall/)).toBeInTheDocument()
    const s2 = demoSnap()
    s2.router = undefined
    render(<Firewall snap={s2} repo={null} onStaged={vi.fn()} />)
    expect(screen.getAllByText(/doesn't know this router's firewall/)).toHaveLength(2)
  })
})
