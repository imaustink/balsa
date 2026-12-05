import { fireEvent, render, screen } from '@testing-library/react'
import { DB_BACKUP } from './spec'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Router } from '../lib/api'
import { forward, lb as lbSvc, pool, router, snapshot, spec as mkSpec, vctx } from '../test/fixtures'
import { addTo, buildTree, forwardChanges, inetRows, walk, type Inet, type Kind, type Node } from './components'
import { Prompt } from './Prompt'
import type { Spec } from './spec'

const snap = snapshot({ pools: [pool(['192.0.2.200-192.0.2.210'])], services: [lbSvc('x', 'x', '192.0.2.200')], router: router() })

function show(o: { mode?: 'add' | 'edit'; nodeId: string; spec: Spec; inet?: Inet; rt?: Router; editingApp?: boolean; removeNote?: string; remove?: boolean; ctx?: Parameters<typeof vctx>[0]; canForward?: boolean }) {
  const rt = o.rt ?? router()
  const s = { ...snap, router: rt }
  const rowsFor = (sp: Spec, i: Inet) => inetRows(sp, i, sp.lb.address, rt, null)
  const fwdIssues = (sp: Spec, i: Inet) => forwardChanges(rowsFor(sp, i), sp.name, sp.lb.address, [], s, null, true).issues
  const p = { onSave: vi.fn<(s: Spec, i: Inet) => void>(), onCancel: vi.fn(), onRemove: o.remove ? vi.fn() : undefined }
  render(<Prompt mode={o.mode ?? 'add'} nodeId={o.nodeId} spec={o.spec} inet={o.inet ?? {}} snap={s} vctx={vctx(o.ctx)} editingApp={!!o.editingApp}
    rowsFor={rowsFor} fwdIssues={fwdIssues} removeNote={o.removeNote} canForward={o.canForward} {...p} />)
  return { ...p, user: userEvent.setup(), saved: () => p.onSave.mock.calls.at(-1)! }
}

/** A prompt for a new component, set up as the canvas does. */
function adding(kind: Kind, target: string, sp: Spec, inet: Inet = {}, canForward = false) {
  let t: Node | undefined
  walk(buildTree(sp, inetRows(sp, inet, sp.lb.address, router(), null), 'example.com'), n => { if (n.id === target) t = n })
  const r = addTo(sp, inet, kind, t!, snap)
  return show({ nodeId: r.id, spec: r.spec, inet: r.inet, canForward })
}

const base = () => mkSpec({ memory: '' })
const button = (name: RegExp | string) => screen.getByRole('button', { name })

describe('Prompt: the app', () => {
  it('a new app: errors wait until you try; then it’s added', async () => {
    const { user, onSave, saved } = show({ nodeId: 'app', spec: { ...mkSpec(), name: '', image: '' } })
    expect(screen.getByText('Add · App')).toBeInTheDocument()
    expect(screen.getByText('New app')).toBeInTheDocument()
    expect(screen.queryByText(/A name is required/)).toBeNull()
    await user.click(button('Add app'))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/A name is required/)).toBeInTheDocument()
    expect(button('Add app')).toBeDisabled()
    const name = screen.getByPlaceholderText('whoami')
    await user.type(name, 'My_Wiki')
    expect(name).toHaveValue('my-wiki') // lowercased, as it's typed
    await user.type(screen.getByPlaceholderText(/ghcr.io/), 'ghcr.io/x/wiki:2')
    const port = screen.getByDisplayValue('8080')
    await user.clear(port)
    await user.type(port, '3000')
    await user.click(button('+'))
    await user.click(button('Add app'))
    expect(saved()[0]).toMatchObject({ name: 'my-wiki', image: 'ghcr.io/x/wiki:2', port: 3000, replicas: 2 })
  })
  it('editing: the name is fixed, errors show at once, Done saves; no remove for the app', async () => {
    const { user, saved } = show({ mode: 'edit', nodeId: 'app', spec: { ...base(), image: 'nginx:latest' }, editingApp: true, remove: true })
    expect(screen.getByDisplayValue('web')).toBeDisabled()
    expect(screen.getByText(/“latest” isn’t a version/)).toBeInTheDocument()
    expect(screen.getByText(/No memory request/)).toBeInTheDocument()
    const port = screen.getByDisplayValue('8080')
    await user.clear(port)
    expect(screen.getByText(/The port the app listens on/)).toBeInTheDocument()
    expect(button('Done')).toBeDisabled()
    await user.type(port, '81')
    await user.click(button('Done'))
    expect(saved()[0].port).toBe(81)
  })
  it('Enter in a field adds it; Escape cancels; the backdrop cancels; the dialog doesn’t', async () => {
    const { user, onSave, onCancel } = show({ nodeId: 'app', spec: base() })
    await user.click(screen.getByPlaceholderText('whoami'))
    await user.keyboard('{Enter}')
    expect(onSave).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.click(document.querySelector('.prompt')!)
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.click(document.querySelector('.modal-back')!)
    expect(onCancel).toHaveBeenCalledTimes(2)
    await user.click(button('Cancel'))
    expect(onCancel).toHaveBeenCalledTimes(3)
  })
  it('Enter with errors shows them instead', async () => {
    const { user, onSave } = show({ nodeId: 'app', spec: { ...base(), name: '' } })
    await user.click(screen.getByPlaceholderText('whoami'))
    await user.keyboard('{Enter}')
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/A name is required/)).toBeInTheDocument()
  })
})

describe('Prompt: each component', () => {
  it('website: a host under the domain, or a full hostname; who reaches it', async () => {
    const { user, saved } = adding('website', 'app', base())
    expect(screen.getByText('https://web.example.com')).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('web'), 'docs')
    expect(screen.getByText('https://docs.example.com')).toBeInTheDocument()
    await user.click(button('LAN only'))
    expect(screen.getByText(/only your LAN/)).toBeInTheDocument()
    await user.click(button('Custom hostname'))
    await user.type(screen.getByPlaceholderText('app.example.org'), 'Wiki.Example.ORG')
    expect(screen.getByText('https://wiki.example.org')).toBeInTheDocument()
    await user.click(button('Add website'))
    expect(saved()[0]).toMatchObject({ hostMode: 'full', hostname: 'wiki.example.org', exposure: 'lan' })
  })
  it('website: a host already served elsewhere is an error once tried', async () => {
    const { user, onSave } = show({ nodeId: 'website', spec: { ...base(), hostMode: 'sub' }, ctx: { hosts: new Map([['web.example.com', 'other']]) } })
    await user.click(button('Add website'))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/already served by other/)).toBeInTheDocument()
  })
  it('sign-in: the proxy, or an OIDC client with callbacks and groups', async () => {
    const { user, saved } = adding('signin', 'website', { ...base(), hostMode: 'sub' })
    expect(screen.getByText(/oauth2-proxy in front/)).toBeInTheDocument()
    await user.click(button('OIDC client'))
    const cb = screen.getByDisplayValue('/auth/callback')
    await user.clear(cb)
    await user.type(cb, 'cb')
    await user.click(button('Add sign-in'))
    expect(screen.getByText(/Callback paths start with/)).toBeInTheDocument()
    await user.clear(cb)
    await user.type(cb, '/cb')
    await user.type(screen.getByPlaceholderText('admins, family'), 'admins')
    await user.click(button('Add sign-in'))
    expect(saved()[0]).toMatchObject({ sso: 'oidc', oidcCallbacks: '/cb', oidcGroups: 'admins' })
  })
  it('health check: a path', async () => {
    const { user, saved } = adding('health', 'app', base())
    const path = screen.getByDisplayValue('/healthz')
    await user.clear(path)
    await user.type(path, 'ready')
    await user.click(button('Add health check'))
    expect(screen.getByText(/A path, starting with/)).toBeInTheDocument()
    await user.clear(path)
    await user.type(path, '/ready')
    await user.click(button('Add health check'))
    expect(saved()[0].healthPath).toBe('/ready')
  })
  it('port: a number is needed; protocol and service port', async () => {
    const { user, saved } = adding('port', 'app', base())
    expect(screen.getByDisplayValue('game')).toBeInTheDocument()
    await user.click(button('Add port'))
    expect(screen.getByText(/game: 1–65535/)).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('25565'), '7777')
    await user.click(button('UDP'))
    await user.type(screen.getAllByRole('spinbutton')[1], '77')
    await user.click(button('Add port'))
    expect(saved()[0].ports).toEqual([{ name: 'game', port: 7777, protocol: 'UDP', servicePort: 77 }])
  })
  it('port on the load balancer: renaming it follows it there; on/off; its only port stays', async () => {
    const sp: Spec = { ...base(), ports: [{ name: 'a', port: 1, protocol: 'TCP', servicePort: '' }, { name: 'b', port: 2, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['a'], preserveSourceIP: false } }
    const { user, saved } = show({ mode: 'edit', nodeId: 'port:0', spec: sp })
    const name = screen.getByDisplayValue('a')
    await user.clear(name)
    await user.type(name, 'java')
    expect(screen.getByText(/the load balancer needs one/)).toBeInTheDocument()
    expect(screen.getByRole('switch')).toBeDisabled()
    await user.click(button('Done'))
    expect(saved()[0].lb.ports).toEqual(['java'])
  })
  it('port off the load balancer, then on it', async () => {
    const sp: Spec = { ...base(), ports: [{ name: 'a', port: 1, protocol: 'TCP', servicePort: '' }, { name: 'b', port: 2, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['a'], preserveSourceIP: false } }
    const { user, saved } = show({ mode: 'edit', nodeId: 'port:1', spec: sp })
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
    await user.click(screen.getByRole('switch'))
    await user.click(button('Done'))
    expect(saved()[0].lb.ports).toEqual(['a', 'b'])
  })
  it('the http port on the load balancer: nothing to set', () => {
    show({ mode: 'edit', nodeId: 'port:http', spec: { ...base(), lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['http'], preserveSourceIP: false } } })
    expect(screen.getByText(/The app's own port, :8080/)).toBeInTheDocument()
  })
  it('load balancer: pool, address (map, next free), ports, client IPs', async () => {
    const sp: Spec = { ...base(), ports: [{ name: 'g', port: 1, protocol: 'TCP', servicePort: '' }] }
    const { user, saved } = adding('lb', 'app', sp)
    expect(screen.getByDisplayValue('192.0.2.201')).toBeInTheDocument()
    // every extra port is on it to start with; the app's own port isn't
    expect(screen.getByRole('switch', { name: 'g on the load balancer' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('switch', { name: 'http on the load balancer' })).toHaveAttribute('aria-checked', 'false')
    // where its traffic goes
    expect(screen.getByText('192.0.2.201:1')).toBeInTheDocument()
    // the address map: the taken one is off; picking one, then again to clear
    expect(screen.getByTitle('192.0.2.200 · x/x')).toBeDisabled()
    await user.click(screen.getByTitle('192.0.2.205 · free'))
    expect(screen.getByDisplayValue('192.0.2.205')).toBeInTheDocument()
    await user.click(screen.getByTitle('192.0.2.205 · free'))
    expect(screen.getByPlaceholderText('auto')).toHaveValue('')
    await user.click(button('next free'))
    expect(screen.getByDisplayValue('192.0.2.201')).toBeInTheDocument()
    await user.selectOptions(screen.getAllByRole('combobox')[0], 'default-pool')
    await user.click(screen.getByRole('switch', { name: 'http on the load balancer' }))
    await user.click(screen.getByRole('switch', { name: 'Keep client IPs' }))
    await user.click(button('Add load balancer'))
    expect(saved()[0].lb).toEqual({ enabled: true, address: '192.0.2.201', pool: 'default-pool', ports: ['http', 'g'], preserveSourceIP: true })
  })
  it('load balancer: an address outside the pools; its only port stays on', async () => {
    const { user, onSave } = adding('lb', 'app', base())
    const a = screen.getByDisplayValue('192.0.2.201')
    await user.clear(a)
    await user.type(a, '198.51.100.250')
    await user.click(button('Add load balancer'))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/isn’t in any MetalLB pool/)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'http on the load balancer' })).toBeDisabled()
  })
  it('load balancer: add a port right there, take http off, open the port to the internet', async () => {
    const { user, saved } = adding('lb', 'app', base(), {}, true)
    await user.click(button('Port'))
    expect(screen.getByDisplayValue('game')).toBeInTheDocument()
    // a port with no number: the load balancer says so, and can't be added
    await user.click(button('Add load balancer'))
    expect(screen.getByText(/game: 1–65535/)).toBeInTheDocument()
    await user.type(screen.getByRole('spinbutton', { name: 'game number' }), '25565')
    await user.selectOptions(screen.getByRole('combobox', { name: 'game protocol' }), 'UDP')
    await user.click(screen.getByRole('switch', { name: 'http on the load balancer' }))
    await user.click(screen.getByRole('switch', { name: 'Open game to the internet' }))
    const wan = screen.getByRole('textbox', { name: 'game WAN port' })
    expect(wan).toHaveValue('25565')
    await user.clear(wan)
    await user.type(wan, '2456')
    expect(screen.getByText('internet :2456')).toBeInTheDocument()
    await user.click(button('Add load balancer'))
    const [sp, inet] = saved()
    expect(sp.ports).toEqual([{ name: 'game', port: 25565, protocol: 'UDP', servicePort: '' }])
    expect(sp.lb.ports).toEqual(['game'])
    expect(inet).toEqual({ 'UDP/25565': { on: true, wan: '2456' } })
  })
  it('load balancer: renaming a port follows it; removing one takes it off', async () => {
    const sp: Spec = { ...base(), ports: [{ name: 'a', port: 1, protocol: 'TCP', servicePort: '' }, { name: 'b', port: 2, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['a', 'b'], preserveSourceIP: false } }
    const { user, saved } = show({ mode: 'edit', nodeId: 'lb', spec: sp })
    const a = screen.getByDisplayValue('a')
    await user.clear(a)
    await user.type(a, 'java')
    await user.click(screen.getByTitle('Remove b'))
    // the only one left can't go
    expect(screen.getByTitle('Remove java')).toBeDisabled()
    await user.click(button('Done'))
    expect(saved()[0].ports.map(p => p.name)).toEqual(['java'])
    expect(saved()[0].lb.ports).toEqual(['java'])
  })
  it('a port on the load balancer opens to the internet from its own prompt too', async () => {
    const sp: Spec = { ...base(), ports: [{ name: 'g', port: 7777, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['g'], preserveSourceIP: false } }
    const { user, saved } = show({ mode: 'edit', nodeId: 'port:0', spec: sp, canForward: true })
    expect(screen.queryByText('router')).toBeNull()
    await user.click(screen.getByRole('switch', { name: 'Open g to the internet' }))
    expect(screen.getByText('internet :7777')).toBeInTheDocument()
    await user.click(button('Done'))
    expect(saved()[1]).toEqual({ 'TCP/7777': { on: true, wan: '7777' } })
  })
  it('a port with no load balancer: only the cluster reaches it', () => {
    show({ mode: 'edit', nodeId: 'port:0', spec: { ...base(), ports: [{ name: 'm', port: 9090, protocol: 'TCP', servicePort: '' }] } })
    expect(screen.getByText(/add a load balancer to the app/)).toBeInTheDocument()
  })
  it('internet forward: a WAN port; a clash with another forward', async () => {
    const sp: Spec = { ...base(), ports: [{ name: 'g', port: 7777, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['g'], preserveSourceIP: false } }
    const { user, saved } = adding('forward', 'port:0', sp)
    expect(screen.getByText('WAN :7777/tcp ⟶ 192.0.2.201:7777 (g)')).toBeInTheDocument()
    const wan = screen.getByDisplayValue('7777')
    await user.clear(wan)
    await user.type(wan, '443')
    await user.click(button('Add internet forward'))
    expect(saved()[1]).toEqual({ 'TCP/7777': { on: true, wan: '443' } })
  })
  it('internet forward: a clash blocks it', async () => {
    const rt = router({ forwards: [forward({ id: 'https', name: 'HTTPS', wanPort: '443', forwardIP: '192.0.2.4' })] })
    const sp: Spec = { ...base(), ports: [{ name: 'g', port: 7777, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['g'], preserveSourceIP: false } }
    const { user, onSave } = show({ nodeId: 'forward:TCP/7777', spec: sp, inet: { 'TCP/7777': { on: true, wan: '443' } }, rt })
    await user.click(button('Add internet forward'))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/taken by HTTPS/)).toBeInTheDocument()
  })
  it('a forward kept elsewhere: shown, not changed', () => {
    const rt = router({ forwards: [forward({ id: 'theirs', wanPort: '7777', forwardIP: '192.0.2.201' })] })
    const sp: Spec = { ...base(), ports: [{ name: 'g', port: 7777, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['g'], preserveSourceIP: false } }
    show({ mode: 'edit', nodeId: 'forward:TCP/7777', spec: sp, rt, remove: true })
    expect(screen.getByText(/kept elsewhere in git: the console shows it/)).toBeInTheDocument()
    expect(button('Close')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull()
  })
  it('postgres: size and instances', async () => {
    const { user, saved } = adding('postgres', 'app', base())
    const size = screen.getByDisplayValue('5Gi')
    await user.clear(size)
    await user.type(size, 'lots')
    await user.click(button('Add postgres'))
    expect(screen.getByText(/Size like 5Gi/)).toBeInTheDocument()
    await user.clear(size)
    await user.type(size, '20Gi')
    await user.click(button('+'))
    await user.click(button('Add postgres'))
    expect(saved()[0].database).toEqual({ enabled: true, instances: 2, size: '20Gi', backup: { ...DB_BACKUP } })
  })
  it('volume: name, size, path; and a note with replicas', async () => {
    const { user, saved } = adding('volume', 'app', { ...base(), replicas: 2 })
    expect(screen.getByText(/One replica can use it at a time/)).toBeInTheDocument()
    const path = screen.getByDisplayValue('/data')
    await user.clear(path)
    await user.type(path, 'srv')
    await user.click(button('Add volume'))
    expect(screen.getByText(/mount path must be absolute/)).toBeInTheDocument()
    await user.clear(path)
    await user.type(path, '/srv')
    const name = screen.getByDisplayValue('data')
    await user.clear(name)
    await user.type(name, 'Media')
    const size = screen.getByDisplayValue('1Gi')
    await user.clear(size)
    await user.type(size, '10Gi')
    await user.click(button('Add volume'))
    expect(saved()[0].volumes).toEqual([{ name: 'media', size: '10Gi', mountPath: '/srv', backup: '' }])
  })
  it('variables: add rows, remove one; empty names aren’t kept', async () => {
    const { user, saved } = adding('env', 'app', base())
    await user.type(screen.getByPlaceholderText('LOG_LEVEL'), 'LOG_LEVEL')
    await user.type(screen.getByPlaceholderText('info'), 'debug')
    await user.click(button('Variable'))
    await user.click(button('Variable'))
    const keys = screen.getAllByPlaceholderText('LOG_LEVEL')
    await user.type(keys[1], 'MODE')
    await user.click(screen.getAllByTitle('Remove')[1])
    expect(screen.getAllByPlaceholderText('LOG_LEVEL')).toHaveLength(2)
    await user.click(button('Add variables'))
    expect(saved()[0].env).toEqual([{ key: 'LOG_LEVEL', value: 'debug' }])
  })
  it('variables: a secret-looking one warns; a bad name errors', async () => {
    const { user, onSave } = show({ mode: 'edit', nodeId: 'env', spec: { ...base(), env: [{ key: 'DB_PASSWORD', value: 'x' }, { key: '1X', value: '' }] } })
    expect(screen.getByText(/DB_PASSWORD looks secret/)).toBeInTheDocument()
    expect(screen.getByText(/1X: not a valid variable name/)).toBeInTheDocument()
    expect(button('Done')).toBeDisabled()
    await user.click(screen.getAllByTitle('Remove')[1])
    await user.click(button('Done'))
    expect(onSave).toHaveBeenCalled()
  })
  it('secret: a store key, and the command to write it', async () => {
    const { user, saved } = adding('secret', 'app', base())
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    const key = screen.getByDisplayValue('web/config')
    await user.clear(key)
    await user.type(key, 'web/db')
    expect(screen.getByText('vault kv put secret/web/db KEY=value')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Copy')) // user-event brings a clipboard of its own
    expect(writeText).toHaveBeenCalledWith('vault kv put secret/web/db KEY=value')
    await user.click(button('Add secret'))
    expect(saved()[0].secretEnv).toEqual(['web/db'])
  })
  it('resources: requests and a limit', async () => {
    const { user, saved } = adding('resources', 'app', base())
    const cpu = screen.getByDisplayValue('50m')
    await user.clear(cpu)
    await user.type(cpu, 'one')
    await user.click(button('Add resources'))
    expect(screen.getByText(/CPU like 100m/)).toBeInTheDocument()
    await user.clear(cpu)
    await user.type(cpu, '250m')
    await user.click(button('Add resources'))
    expect(saved()[0]).toMatchObject({ cpu: '250m', memory: '128Mi', memoryLimit: '256Mi' })
  })
})

describe('Prompt: removing', () => {
  it('asks first, with what it means', async () => {
    const sp: Spec = { ...base(), database: { enabled: true, instances: 1, size: '5Gi', backup: { ...DB_BACKUP } } }
    const { user, onRemove } = show({ mode: 'edit', nodeId: 'postgres', spec: sp, remove: true, removeNote: 'The data is kept.' })
    await user.click(button('Remove'))
    expect(onRemove).not.toHaveBeenCalled()
    // Its backup hangs off it.
    expect(screen.getByText(/Remove this postgres, and what hangs off it\? The data is kept\./)).toBeInTheDocument()
    await user.click(button('Remove it'))
    expect(onRemove).toHaveBeenCalled()
  })
  it('says what hangs off it goes too', async () => {
    const { user } = show({ mode: 'edit', nodeId: 'website', spec: { ...base(), hostMode: 'sub', sso: 'proxy' }, remove: true })
    await user.click(button('Remove'))
    expect(screen.getByText(/Remove this website, and what hangs off it\?/)).toBeInTheDocument()
  })
  it('no remove while adding', () => {
    show({ nodeId: 'health', spec: { ...base(), healthPath: '/h' }, remove: true })
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull()
  })
})
