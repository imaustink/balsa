import { describe, expect, it } from 'vitest'
import { DB_BACKUP } from './spec'
import { parse } from 'yaml'
import type { Snapshot } from '../lib/api'
import { file, forward, lb as lbService, pool, repoState, router, snapshot, spec } from '../test/fixtures'
import {
  addTo, buildTree, canAdd, forwardChanges, inetRows, KINDS, lbPorts, nodeOfIssue, PALETTE, removalNote, removeNode, targets, walk,
  type Inet, type Kind, type Node,
} from './components'
import type { Spec } from './spec'

const snap = snapshot({ pools: [pool(['192.0.2.200-192.0.2.210'])], services: [lbService('x', 'x', '192.0.2.200')] })
const ctx = { placed: true, canForward: true }
const tree = (s: Spec, inet: Inet = {}, rt = router(), repo = repoState()) => buildTree(s, inetRows(s, inet, s.lb.address, rt, repo), 'example.com')
const find = (t: Node, id: string) => { let f: Node | undefined; walk(t, n => { if (n.id === id) f = n }); return f! }
const ids = (t: Node) => { const out: string[] = []; walk(t, (n, p) => out.push(p ? `${p.id}>${n.id}` : n.id)); return out }
const LB = (o: Partial<Spec['lb']> = {}): Spec['lb'] => ({ enabled: true, address: '192.0.2.201', pool: '', ports: [], preserveSourceIP: false, ...o })
const port = (name: string, n: number, protocol: 'TCP' | 'UDP' = 'TCP') => ({ name, port: n, protocol, servicePort: '' as const })

describe('the catalog', () => {
  it('every kind is in the palette once, with a hint and parents', () => {
    expect([...PALETTE].sort()).toEqual(Object.keys(KINDS).sort())
    for (const k of PALETTE) expect(KINDS[k].parents.length).toBeGreaterThan(0)
  })
})

describe('buildTree', () => {
  it('a bare app', () => {
    const t = tree(spec({ memory: '' }))
    expect(t).toMatchObject({ id: 'app', kind: 'app', title: 'web', lines: ['nginx:1.29', ':8080 · 1 replica'], children: [] })
    expect(tree(spec({ name: '', image: '', port: '', replicas: 3 })).lines).toEqual(['no image yet', ':? · 3 replicas'])
    expect(tree(spec({ name: '' })).title).toBe('new app')
  })
  it('every component, where it belongs', () => {
    const s = spec({
      hostMode: 'sub', host: 'docs', sso: 'oidc', oidcGroups: 'admins', healthPath: '/h',
      ports: [port('game', 7777), port('metrics', 9100)], lb: LB({ ports: ['http', 'game'] }),
      database: { enabled: true, instances: 2, size: '5Gi', backup: { ...DB_BACKUP } }, volumes: [{ name: 'data', size: '1Gi', mountPath: '/d', backup: '' }],
      env: [{ key: 'A', value: '1' }, { key: '', value: '' }], secretEnv: ['web/config'], cpu: '10m', memoryLimit: '1Gi',
    })
    const t = tree(s, { 'TCP/7777': { on: true, wan: '7777' } })
    expect(ids(t)).toEqual([
      'app', 'app>website', 'website>signin', 'app>health', 'app>lb', 'lb>port:http', 'lb>port:0', 'port:0>forward:TCP/7777',
      'app>port:1', 'app>postgres', 'postgres>backup:postgres', 'app>volume:0', 'app>env', 'app>secret:0', 'app>resources',
    ])
    expect(find(t, 'backup:postgres')).toMatchObject({ kind: 'backup', title: 'daily at 02:30', lines: ['keeps 30d · WAL continuously'] })
    expect(find(t, 'website')).toMatchObject({ title: 'docs.example.com', lines: ['public'] })
    expect(find(t, 'signin')).toMatchObject({ title: 'OIDC client', lines: ['groups: admins'] })
    expect(find(t, 'lb').title).toBe('192.0.2.201')
    expect(find(t, 'port:http').lines[0]).toContain("8080/tcp · the app's own port")
    expect(find(t, 'forward:TCP/7777')).toMatchObject({ title: 'WAN :7777', lines: ['→ game :7777/tcp'], locked: undefined })
    expect(find(t, 'postgres').lines).toEqual(['5Gi · 2 instances'])
    expect(find(t, 'env')).toMatchObject({ title: '1 variable', lines: ['A'] })
    expect(find(t, 'resources').lines).toEqual(['10m cpu · 64Mi mem · ≤ 1Gi'])
    expect(find(t, 'port:1').row).toBeUndefined()
  })
  it('labels: full hostname, LAN only, proxy sign-in, a service port, the pool', () => {
    const t = tree(spec({
      hostMode: 'full', hostname: 'a.example.org', exposure: 'lan', sso: 'proxy',
      ports: [{ name: 'g', port: 1, protocol: 'UDP', servicePort: 2 }], lb: LB({ address: '', pool: 'p' }),
      env: [{ key: '', value: '' }], secretEnv: [''], volumes: [{ name: '', size: '1Gi', mountPath: '', backup: '' }],
    }))
    expect(find(t, 'website')).toMatchObject({ title: 'a.example.org', lines: ['LAN only'] })
    expect(find(t, 'signin').lines).toEqual(['oauth2-proxy in front'])
    expect(find(t, 'lb')).toMatchObject({ title: 'auto address', lines: ['pool p'] })
    expect(find(t, 'port:0').lines).toEqual(['1/udp · service 2'])
    expect(find(t, 'env')).toMatchObject({ title: '0 variables', lines: ['—'] })
    expect(find(t, 'secret:0').title).toBe('secret')
    expect(find(t, 'volume:0')).toMatchObject({ title: 'volume', lines: ['1Gi → ?'] })
    expect(tree(spec({ hostMode: 'sub', host: '', name: '' })).children[0].title).toBe('website')
  })
  it('a forward kept elsewhere in git is locked; the console’s own isn’t', () => {
    const s = spec({ ports: [port('java', 25565), port('bedrock', 19132, 'UDP')], lb: LB({ address: '192.0.2.210' }) })
    const rt = router({ forwards: [forward({ id: 'theirs', forwardIP: '192.0.2.210', wanPort: '25565' }), forward({ id: 'mine', forwardIP: '192.0.2.210', wanPort: '19132', protocol: 'udp' })] })
    const rs = repoState({ forwards: [file('mine', 'x', { path: 'router/portforward-mine.yaml' })] })
    const t = tree(s, {}, rt, rs)
    expect(find(t, 'forward:TCP/25565').locked).toBe('kept elsewhere in git')
    expect(find(t, 'forward:UDP/19132').locked).toBeUndefined()
  })
})

describe('inetRows', () => {
  const s = spec({ port: 3000, ports: [port('game', 7777), port('off', 1)], lb: LB({ ports: ['http', 'game'] }) })
  it('one row per load-balanced port, nothing forwarded yet', () => {
    expect(inetRows(s, {}, '192.0.2.201', router(), repoState()).map(r => [r.key, r.label, r.on, r.wan])).toEqual([
      ['TCP/3000', 'http', false, '3000'], ['TCP/7777', 'game', false, '7777'],
    ])
  })
  it('no load balancer: none', () => {
    expect(inetRows(spec({ ports: [port('g', 1)] }), {}, '', router(), null)).toEqual([])
  })
  it('the forwards already there, by port and protocol', () => {
    const rt = router({ forwards: [
      forward({ id: 'a', forwardIP: '192.0.2.201', wanPort: '80', forwardPort: '3000' }),
      forward({ id: 'b', forwardIP: '192.0.2.201', wanPort: '7777', protocol: 'udp' }), // wrong protocol
      forward({ id: 'c', forwardIP: '192.0.2.9', wanPort: '7777' }), // another address
    ] })
    const rows = inetRows(s, {}, '192.0.2.201', rt, repoState())
    expect(rows[0]).toMatchObject({ on: true, wan: '80', existing: { id: 'a' }, file: undefined })
    expect(rows[1]).toMatchObject({ on: false, existing: undefined })
    // a forward kept elsewhere stays on whatever the form says
    expect(inetRows(s, { 'TCP/3000': { on: false, wan: '80' } }, '192.0.2.201', rt, repoState())[0].on).toBe(true)
    // the console's own can be turned off
    const mine = repoState({ forwards: [file('a', 'x')] })
    expect(inetRows(s, { 'TCP/3000': { on: false, wan: '80' } }, '192.0.2.201', rt, mine)[0].on).toBe(false)
  })
  it('a tcp_udp forward counts for either', () => {
    const rt = router({ forwards: [forward({ id: 'a', forwardIP: '192.0.2.201', wanPort: '7777', protocol: 'tcp_udp' })] })
    expect(inetRows(s, {}, '192.0.2.201', rt, null)[1].existing?.id).toBe('a')
  })
  it('lbPorts: the listed ones, or every extra port', () => {
    expect(lbPorts(spec({ ports: [port('a', 1), port('b', 2)] }))).toEqual(['a', 'b'])
    expect(lbPorts(spec({ ports: [port('a', 1)], lb: LB({ ports: ['http'] }) }))).toEqual(['http'])
  })
})

describe('forwardChanges', () => {
  const s = spec({ name: 'mc', ports: [port('java', 25565), port('bedrock', 19132, 'UDP')], lb: LB({ address: '192.0.2.210' }) })
  const sn: Snapshot = { ...snapshot(), router: router() }
  const run = (inet: Inet, o: { rt?: ReturnType<typeof router>; repo?: ReturnType<typeof repoState>; lbIP?: string; live?: string[]; can?: boolean; spec?: Spec } = {}) => {
    const sp = o.spec ?? s
    const snp = { ...sn, router: o.rt ?? sn.router }
    const rows = inetRows(sp, inet, o.lbIP ?? '192.0.2.210', snp.router, o.repo ?? repoState())
    return forwardChanges(rows, 'mc', o.lbIP ?? '192.0.2.210', o.live ?? [], snp, o.repo ?? repoState(), o.can ?? true)
  }
  it('nothing on: nothing', () => expect(run({})).toEqual({ changes: [], issues: [], lines: [] }))
  it('a new forward: a file and a line', () => {
    const r = run({ 'TCP/25565': { on: true, wan: '25565' }, 'UDP/19132': { on: true, wan: '19133' } })
    expect(r.issues).toEqual([])
    expect(r.changes.map(c => c.path)).toEqual(['router/portforward-mc-java.yaml', 'router/portforward-mc-bedrock.yaml'])
    expect(parse(r.changes[1].content!).spec).toMatchObject({ name: 'mc bedrock', protocol: 'udp', wanPort: '19133', forwardIP: '192.0.2.210', forwardPort: '19132', deletionPolicy: 'Delete' })
    expect(r.lines).toEqual(['- Router port forward: WAN :25565/tcp to 192.0.2.210:25565', '- Router port forward: WAN :19133/udp to 192.0.2.210:19132'])
  })
  it('an unchanged forward of the console’s own: nothing; changed: rewritten', () => {
    const rt = router({ forwards: [forward({ id: 'mc-java', name: 'mc java', forwardIP: '192.0.2.210', wanPort: '25565' })] })
    const repo = repoState({ forwards: [file('mc-java', 'old', { path: 'router/portforward-mc-java.yaml' })] })
    expect(run({}, { rt, repo }).changes).toEqual([])
    const r = run({ 'TCP/25565': { on: true, wan: '2222' } }, { rt, repo })
    expect(r.changes).toHaveLength(1)
    expect(r.changes[0]).toMatchObject({ path: 'router/portforward-mc-java.yaml', before: 'old' })
    expect(r.lines[0]).toContain('(changed)')
  })
  it('turning the console’s forward off, or dropping the address: it’s deleted', () => {
    const rt = router({ forwards: [forward({ id: 'mc-java', forwardIP: '192.0.2.210', wanPort: '25565' })] })
    const repo = repoState({ forwards: [file('mc-java', 'old', { path: 'router/portforward-mc-java.yaml' })] })
    const off = run({ 'TCP/25565': { on: false, wan: '25565' } }, { rt, repo })
    expect(off.changes).toEqual([{ path: 'router/portforward-mc-java.yaml', delete: true, before: 'old' }])
    expect(off.lines[0]).toContain('Removes the router port forward')
    // the LB gone: its live address's forwards go
    const gone = run({}, { rt, repo, spec: { ...s, lb: { ...s.lb, enabled: false } }, lbIP: '', live: ['192.0.2.210'] })
    expect(gone.changes.map(c => c.delete)).toEqual([true])
  })
  it('never touches forwards kept elsewhere', () => {
    const rt = router({ forwards: [forward({ id: 'theirs', forwardIP: '192.0.2.210', wanPort: '25565' })] })
    expect(run({ 'TCP/25565': { on: false, wan: '1' } }, { rt })).toEqual({ changes: [], issues: [], lines: [] })
    expect(run({}, { rt, spec: { ...s, lb: { ...s.lb, enabled: false } }, live: ['192.0.2.210'] }).changes).toEqual([])
  })
  it('issues: no address; a clash', () => {
    expect(run({ 'TCP/25565': { on: true, wan: '25565' } }, { lbIP: '' }).issues[0]).toContain('needs a fixed address')
    const rt = router({ forwards: [forward({ id: 'ssh', name: 'SSH', wanPort: '22', forwardIP: '192.0.2.9' })] })
    expect(run({ 'TCP/25565': { on: true, wan: '22' } }, { rt }).issues.join()).toContain('taken by SSH')
    // two of its own on the same WAN port
    expect(run({ 'TCP/25565': { on: true, wan: '5000' }, 'UDP/19132': { on: true, wan: '5000' } }).issues).toEqual([])
    const both = spec({ name: 'mc', ports: [port('a', 1), port('b', 2)], lb: LB({ address: '192.0.2.210' }) })
    expect(run({ 'TCP/1': { on: true, wan: '5000' }, 'TCP/2': { on: true, wan: '5000' } }, { spec: both }).issues.join()).toContain('taken by mc a')
  })
  it('can’t write forwards: nothing', () => {
    expect(run({ 'TCP/25565': { on: true, wan: '25565' } }, { can: false })).toEqual({ changes: [], issues: [], lines: [] })
    const r = forwardChanges([], 'mc', '', [], snapshot(), null, true)
    expect(r.changes).toEqual([])
  })
})

describe('canAdd and targets', () => {
  const none = spec()
  const t0 = tree(none)
  it.each<[Kind, boolean, string?]>([
    ['website', true], ['signin', false, "doesn't go on app"], ['health', true], ['port', true], ['lb', true],
    ['forward', false, "doesn't go on app"], ['postgres', true], ['volume', true], ['env', true], ['secret', true], ['resources', false, 'has resources'],
    ['app', false, "doesn't go on app"],
  ])('%s on a bare app: %s', (k, ok, why) => {
    const r = canAdd(none, k, t0, ctx)
    expect(r.ok).toBe(ok)
    if (why) expect(r.why).toBe(why)
  })
  it.each<[string, Partial<Spec>, Kind, string]>([
    ['a website', { hostMode: 'sub' }, 'website', 'has a website'],
    ['a health check', { healthPath: '/h' }, 'health', 'has a health check'],
    ['a load balancer', { lb: LB({ ports: ['http'] }) }, 'lb', 'has a load balancer'],
    ['a database', { database: { enabled: true, instances: 1, size: '1Gi', backup: { ...DB_BACKUP } } }, 'postgres', 'has a database'],
    ['variables', { env: [{ key: 'A', value: '' }] }, 'env', 'has variables: add to them'],
  ])('one of each: %s', (_, o, k, why) => expect(canAdd(spec(o), k, tree(spec(o)), ctx)).toEqual({ ok: false, why }))
  it('the grid takes one app', () => {
    expect(canAdd(none, 'app', null, { ...ctx, placed: false }).ok).toBe(true)
    expect(canAdd(none, 'app', null, ctx)).toEqual({ ok: false, why: 'an app file holds one app' })
    expect(canAdd(none, 'website', null, ctx)).toEqual({ ok: false, why: 'goes on a component' })
  })
  it('a sign-in on a website, once', () => {
    const s = spec({ hostMode: 'sub' })
    expect(canAdd(s, 'signin', find(tree(s), 'website'), ctx).ok).toBe(true)
    const s2 = spec({ hostMode: 'sub', sso: 'proxy' })
    expect(canAdd(s2, 'signin', find(tree(s2), 'website'), ctx)).toEqual({ ok: false, why: 'has a sign-in' })
  })
  it('a forward on a load-balanced port, once, if the console can write them', () => {
    const s = spec({ ports: [port('g', 1), port('h', 2)], lb: LB({ ports: ['g'] }) })
    const t = tree(s)
    expect(canAdd(s, 'forward', find(t, 'port:0'), ctx).ok).toBe(true)
    expect(canAdd(s, 'forward', find(t, 'port:1'), ctx).why).toBe('put the port on the load balancer first')
    expect(canAdd(s, 'forward', find(t, 'port:0'), { ...ctx, canForward: false }).why).toBe("the console can't write router forwards")
    const on = tree(s, { 'TCP/1': { on: true, wan: '1' } })
    expect(canAdd(s, 'forward', find(on, 'port:0'), ctx).why).toBe('forwarded already')
  })
  it('targets: everywhere a kind can go', () => {
    const s = spec({ hostMode: 'sub', lb: LB({ ports: ['http'] }) })
    const t = tree(s)
    expect(targets(s, 'port', t, ctx).map(n => n?.id)).toEqual(['app', 'lb'])
    expect(targets(s, 'signin', t, ctx).map(n => n?.id)).toEqual(['website'])
    // on the grid by itself, or on a port on the load balancer
    expect(targets(s, 'forward', t, ctx).map(n => n?.id)).toEqual([undefined, 'port:http'])
    expect(targets(s, 'app', null, { ...ctx, placed: false })).toEqual([null])
    expect(targets(s, 'website', t, ctx)).toEqual([])
  })
  it('a forward and a DNS record stand on their own, when the console can write them', () => {
    const s = spec()
    expect(canAdd(s, 'forward', null, ctx)).toEqual({ ok: true })
    expect(canAdd(s, 'forward', null, { ...ctx, canForward: false }).why).toBe("the console can't write router forwards")
    expect(canAdd(s, 'dns', null, { ...ctx, canDNS: true })).toEqual({ ok: true })
    expect(canAdd(s, 'dns', null, ctx).why).toBe("the console can't write DNS records")
    expect(canAdd(s, 'dns', find(tree(s), 'app'), { ...ctx, canDNS: true }).ok).toBe(false)
    expect(canAdd(s, 'volume', null, ctx).why).toBe('goes on a component')
  })
})

describe('addTo', () => {
  const add = (s: Spec, k: Kind, target: string | null = 'app', inet: Inet = {}) => addTo(s, inet, k, target ? find(tree(s, inet), target) : null, snap)
  it.each<[Kind, Partial<Spec>]>([
    ['website', { hostMode: 'sub', exposure: 'public' }],
    ['health', { healthPath: '/healthz' }],
    ['postgres', { database: { enabled: true, instances: 1, size: '5Gi', backup: { ...DB_BACKUP } } }],
    ['env', { env: [{ key: '', value: '' }] }],
    ['resources', { cpu: '50m', memory: '128Mi', memoryLimit: '256Mi' }],
    ['reload', { reload: true }],
  ])('%s', (k, want) => {
    const r = add(spec(), k)
    expect(r.spec).toMatchObject(want)
    expect(r.id).toBe(k)
  })
  it('a sign-in: the proxy', () => expect(add(spec({ hostMode: 'sub' }), 'signin', 'website').spec.sso).toBe('proxy'))
  it('doesn’t touch the spec it was given', () => {
    const s = spec()
    add(s, 'volume')
    expect(s.volumes).toEqual([])
  })
  it('a load balancer: the next free address; http when there are no other ports', () => {
    expect(add(spec(), 'lb').spec.lb).toEqual({ enabled: true, address: '192.0.2.201', pool: '', ports: ['http'], preserveSourceIP: false })
    expect(add(spec({ ports: [port('g', 1)] }), 'lb').spec.lb.ports).toEqual([])
  })
  it('ports: unique names; game first', () => {
    let r = add(spec(), 'port')
    expect([r.id, r.spec.ports[0].name]).toEqual(['port:0', 'game'])
    r = add(r.spec, 'port')
    expect(r.spec.ports.map(p => p.name)).toEqual(['game', 'port'])
    r = add(r.spec, 'port')
    expect(r.spec.ports.map(p => p.name)).toEqual(['game', 'port', 'port2'])
  })
  it('a port on the load balancer goes on it; on the app, it stays off', () => {
    const explicit = spec({ ports: [port('a', 1)], lb: LB({ ports: ['http', 'a'] }) })
    expect(add(explicit, 'port', 'lb').spec.lb.ports).toEqual(['http', 'a', 'port'])
    expect(add(explicit, 'port', 'app').spec.lb.ports).toEqual(['http', 'a'])
    // "every extra port": on the LB it stays implicit; on the app it pins the list
    const implicit = spec({ ports: [port('a', 1)], lb: LB() })
    expect(add(implicit, 'port', 'lb').spec.lb.ports).toEqual([])
    expect(add(implicit, 'port', 'app').spec.lb.ports).toEqual(['a'])
  })
  it('a forward: on, at the same WAN port', () => {
    const s = spec({ ports: [port('g', 7777)], lb: LB() })
    const r = add(s, 'forward', 'port:0')
    expect(r.inet).toEqual({ 'TCP/7777': { on: true, wan: '7777' } })
    expect(r.id).toBe('forward:TCP/7777')
  })
  it('volumes: data at /data, then unique names', () => {
    let r = add(spec(), 'volume')
    expect(r.spec.volumes).toEqual([{ name: 'data', size: '1Gi', mountPath: '/data', backup: '' }])
    r = add(r.spec, 'volume')
    expect(r.spec.volumes[1]).toEqual({ name: 'data2', size: '1Gi', mountPath: '', backup: '' })
    expect(r.id).toBe('volume:1')
  })
  it('secrets: <name>/config, then unique', () => {
    let r = add(spec(), 'secret')
    expect(r.spec.secretEnv).toEqual(['web/config'])
    r = add(r.spec, 'secret')
    expect(r.spec.secretEnv).toEqual(['web/config', 'web/config2'])
    expect(add(spec({ name: '' }), 'secret').spec.secretEnv).toEqual(['app/config'])
  })
})

describe('removeNode', () => {
  const full = spec({
    hostMode: 'sub', sso: 'proxy', healthPath: '/h', ports: [port('a', 1), port('b', 2)], lb: LB({ ports: ['http', 'a'] }),
    database: { enabled: true, instances: 2, size: '9Gi', backup: { ...DB_BACKUP } }, volumes: [{ name: 'x', size: '1Gi', mountPath: '/x', backup: '' }, { name: 'y', size: '1Gi', mountPath: '/y', backup: '' }],
    env: [{ key: 'A', value: '' }], secretEnv: ['s1', 's2'], cpu: '1', memory: '1Gi', memoryLimit: '2Gi',
  })
  const t = tree(full, { 'TCP/1': { on: true, wan: '1' } })
  const rm = (id: string) => removeNode(full, { 'TCP/1': { on: true, wan: '1' } }, find(t, id))
  it.each<[string, (s: Spec) => unknown, unknown]>([
    ['website', s => [s.hostMode, s.sso], ['none', 'none']],
    ['signin', s => [s.hostMode, s.sso], ['sub', 'none']],
    ['health', s => s.healthPath, ''],
    ['port:0', s => [s.ports.map(p => p.name), s.lb.ports], [['b'], ['http']]],
    ['port:1', s => [s.ports.map(p => p.name), s.lb.ports], [['a'], ['http', 'a']]],
    ['port:http', s => s.lb.ports, ['a']],
    ['lb', s => s.lb, { enabled: false, address: '', pool: '', ports: [], preserveSourceIP: false }],
    ['postgres', s => s.database, { enabled: false, instances: 2, size: '9Gi', backup: { ...DB_BACKUP } }],
    ['volume:0', s => s.volumes.map(v => v.name), ['y']],
    ['env', s => s.env, []],
    ['secret:1', s => s.secretEnv, ['s1']],
    ['resources', s => [s.cpu, s.memory, s.memoryLimit], ['', '', '']],
  ])('%s', (id, get, want) => expect(get(rm(id).spec)).toEqual(want))
  it('a forward: off, its WAN port kept', () => {
    expect(rm('forward:TCP/1').inet).toEqual({ 'TCP/1': { on: false, wan: '1' } })
    expect(full.healthPath).toBe('/h') // the original is untouched
  })
  it('without the load balancer, its ports go back to the app', () => {
    const s = rm('lb').spec
    expect(tree(s).children.filter(c => c.kind === 'port').map(c => c.id)).toEqual(['port:0', 'port:1'])
  })
  it.each([['postgres', 'never prunes'], ['volume:0', 'never prunes'], ['website', 'certificate'], ['lb', 'back to the pool'], ['forward:TCP/1', 'closes'], ['env', ''], ['app', '']])('removalNote(%s)', (id, want) => {
    const note = removalNote(find(t, id))
    if (want) expect(note).toContain(want)
    else expect(note).toBe('')
  })
})

describe('nodeOfIssue', () => {
  const issue = (field: string) => ({ field, msg: '', level: 'error' as const })
  it.each<[string, Partial<Spec>, string]>([
    ['name', {}, 'app'], ['image', {}, 'app'], ['port', {}, 'app'], ['replicas', {}, 'app'],
    ['host', {}, 'website'], ['hostname', {}, 'website'], ['sso', {}, 'website'], ['sso', { sso: 'proxy' }, 'signin'], ['oidc', { sso: 'oidc' }, 'signin'],
    ['health', {}, 'health'], ['ports.2', {}, 'port:2'], ['lb', {}, 'lb'], ['database', {}, 'postgres'], ['volumes.1', {}, 'volume:1'],
    ['env.0', {}, 'env'], ['secretEnv.3', {}, 'secret:3'], ['resources', { cpu: '' , memory: '', memoryLimit: '' }, 'app'], ['resources', { cpu: 'x' }, 'resources'],
  ])('%s → %s', (field, o, want) => expect(nodeOfIssue(issue(field), spec(o))).toBe(want === undefined ? 'app' : want))
})
