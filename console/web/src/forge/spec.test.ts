import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { lb, pool, service, spec, vctx } from '../test/fixtures'
import { effHost, emptySpec, fromValues, reloadWatches, render, suggestAddress, toValues, validate, type Spec, DB_BACKUP } from './spec'

const FULL = {
  name: 'wiki', image: 'ghcr.io/x/wiki:2.5', port: 3000, replicas: 2, host: 'docs', exposure: 'lan', sso: 'oidc',
  oidc: { callbackPaths: ['/cb', '/cb2'], groups: ['admins'] }, health: { path: '/healthz' },
  env: { LOG_LEVEL: 'info', N: 3 }, secretEnv: ['wiki/config'], reload: true,
  ports: [{ name: 'game', port: 7777, protocol: 'UDP', servicePort: 77 }, { name: 'metrics', port: 9100, appProtocol: 'http' }],
  loadBalancer: { enabled: true, address: '192.0.2.201', pool: 'p', ports: ['game'], preserveSourceIP: true },
  database: { enabled: true, instances: 2, size: '10Gi' },
  volumes: { data: { size: '5Gi', mountPath: '/data', storageClass: 'longhorn' } },
  resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { memory: '256Mi' } },
}

describe('fromValues and toValues', () => {
  it('reads every key the form knows', () => {
    const s = fromValues(FULL)
    expect(s).toMatchObject({
      name: 'wiki', image: 'ghcr.io/x/wiki:2.5', port: 3000, replicas: 2, hostMode: 'sub', host: 'docs', exposure: 'lan', sso: 'oidc',
      oidcCallbacks: '/cb, /cb2', oidcGroups: 'admins', healthPath: '/healthz',
      env: [{ key: 'LOG_LEVEL', value: 'info' }, { key: 'N', value: '3' }], secretEnv: ['wiki/config'], reload: true,
      lb: { enabled: true, address: '192.0.2.201', pool: 'p', ports: ['game'], preserveSourceIP: true },
      database: { enabled: true, instances: 2, size: '10Gi', backup: { ...DB_BACKUP } }, cpu: '100m', memory: '128Mi', memoryLimit: '256Mi',
    })
    expect(s.ports).toEqual([
      { name: 'game', port: 7777, protocol: 'UDP', servicePort: 77, extra: {} },
      { name: 'metrics', port: 9100, protocol: 'TCP', servicePort: '', extra: { appProtocol: 'http' } },
    ])
    expect(s.volumes).toEqual([{ name: 'data', size: '5Gi', mountPath: '/data', backup: '', extra: { storageClass: 'longhorn' } }])
  })
  it('round trips', () => {
    const v = toValues(fromValues(FULL))
    expect(JSON.parse(JSON.stringify(v))).toEqual({ ...FULL, env: { LOG_LEVEL: 'info', N: '3' } })
  })
  it.each([
    ['defaults from nothing', {}, { port: 8080, replicas: 1, hostMode: 'none', exposure: 'public', sso: 'none', ports: [], volumes: [] }],
    ['a full hostname', { hostname: 'a.example.org', host: 'x' }, { hostMode: 'full', hostname: 'a.example.org' }],
    ['numbers as strings', { port: '3000', replicas: '3' }, { port: 3000, replicas: 3 }],
    ['junk numbers', { port: 'x', replicas: '' }, { port: 8080, replicas: 1 }],
    ['an unknown sso', { sso: 'magic' }, { sso: 'none' }],
    ['proxy sso', { sso: 'proxy' }, { sso: 'proxy' }],
    ['reload only when true', { reload: 'yes' }, { reload: false }],
    ['lists that aren’t', { ports: 'x', secretEnv: 'y', env: [1], volumes: 'z', oidc: 'q' }, { ports: [], secretEnv: [], env: [], volumes: [] }],
    ['a disabled database keeps its size', { database: { size: '3Gi' } }, { database: { enabled: false, instances: 1, size: '3Gi', backup: { ...DB_BACKUP } } }],
  ])('%s', (_, v, want) => expect(fromValues(v)).toMatchObject(want))
  it('leaves out what’s default or empty', () => {
    const v = toValues({ ...emptySpec(), name: ' web ', image: ' nginx ', hostMode: 'none', env: [{ key: ' ', value: 'x' }], secretEnv: [' '] })
    expect(JSON.parse(JSON.stringify(v))).toEqual({ name: 'web', image: 'nginx', port: 8080 })
  })
  it.each([
    ['sub host: the typed one', { hostMode: 'sub', host: 'docs' }, { host: 'docs' }],
    ['sub host: the name', { hostMode: 'sub', host: '' }, { host: 'web' }],
    ['full hostname', { hostMode: 'full', hostname: ' a.b.org ' }, { hostname: 'a.b.org' }],
    ['oidc with the default callback', { sso: 'oidc', oidcCallbacks: '/auth/callback', oidcGroups: '' }, { sso: 'oidc' }],
    ['a service port equal to the port', { ports: [{ name: 'g', port: 1, protocol: 'TCP', servicePort: 1 }] }, { ports: [{ name: 'g', port: 1 }] }],
    ['an LB with defaults', { lb: { enabled: true, address: '', pool: '', ports: [], preserveSourceIP: false } }, { loadBalancer: { enabled: true } }],
    ['a database with defaults', { database: { enabled: true, instances: 1, size: '', backup: { ...DB_BACKUP } } }, { database: { enabled: true } }],
    ['a limit only', { memory: '', memoryLimit: '1Gi' }, { resources: { limits: { memory: '1Gi' } } }],
  ])('toValues: %s', (_, o, want) => {
    expect(JSON.parse(JSON.stringify(toValues(spec(o as Partial<Spec>))))).toMatchObject(want)
  })
  it('effHost', () => {
    expect(effHost(spec({ host: ' docs ' }))).toBe('docs')
    expect(effHost(spec({ host: '' }))).toBe('web')
  })
})

describe('render', () => {
  it('a new file: a header, then the values', () => {
    const y = render(spec())
    expect(y).toMatch(/^# web: staged by balsa console\.\n# Every option: charts\/app\/values\.yaml in balsa\.\n/)
    expect(parse(y)).toEqual({ name: 'web', image: 'nginx:1.29', port: 8080, resources: { requests: { memory: '64Mi' } } })
  })
  const BASE = `# The wiki. Ask Sam before scaling it.
name: wiki
image: ghcr.io/x/wiki:2.5 # pinned
port: 3000
replicas: 2
oidc: { callbackPaths: [ /cb ], env: { CLIENT: x } }
sso: oidc
database:
  enabled: true
  backup: { schedule: "0 0 3 * * *", remoteKey: backups/other } # nightly
custom: keep me
`
  it('an untouched file stays byte for byte', () => {
    expect(render(fromValues(parse(BASE)), BASE)).toBe(BASE)
  })
  it('an edit changes only that, keeping comments, unknown keys and owned subkeys', () => {
    const s = fromValues(parse(BASE))
    const y = render({ ...s, replicas: 3, database: { ...s.database, size: '20Gi' } }, BASE)
    expect(y).toContain('# The wiki. Ask Sam before scaling it.')
    expect(y).toContain('image: ghcr.io/x/wiki:2.5 # pinned')
    expect(y).toContain('custom: keep me')
    expect(y).toContain('# nightly')
    const o = parse(y)
    expect(o.replicas).toBe(3)
    expect(o.database).toEqual({ enabled: true, backup: { schedule: '0 0 3 * * *', remoteKey: 'backups/other' }, size: '20Gi' })
    expect(o.oidc).toEqual({ callbackPaths: ['/cb'], env: { CLIENT: 'x' } })
  })
  it('removing a sub-owned map keeps the keys the form doesn’t own', () => {
    const s = fromValues(parse(BASE))
    const o = parse(render({ ...s, sso: 'none', database: { ...s.database, enabled: false } }, BASE))
    expect(o.sso).toBeUndefined()
    expect(o.oidc).toEqual({ env: { CLIENT: 'x' } })
    // The schedule is the form's (it goes with the database); remoteKey isn't.
    expect(o.database).toEqual({ backup: { remoteKey: 'backups/other' } })
  })
  it('removing a whole owned map deletes it', () => {
    const base = 'name: a\nimage: b\nloadBalancer:\n  enabled: true\n  ports: [x]\n'
    expect(parse(render({ ...fromValues(parse(base)), lb: { enabled: false, address: '', pool: '', ports: [], preserveSourceIP: false } }, base))).toEqual({ name: 'a', image: 'b' })
  })
  it('a new key goes where it belongs, not at the end', () => {
    const base = 'name: a\nimage: b\nresources:\n  requests: { memory: 1Gi }\n'
    const y = render({ ...fromValues(parse(base)), replicas: 4 }, base)
    expect(Object.keys(parse(y))).toEqual(['name', 'image', 'replicas', 'resources'])
  })
  it('doesn’t restate the chart’s defaults a file leaves out', () => {
    const base = 'name: a\nimage: b\ndatabase:\n  enabled: true\n'
    expect(render(fromValues(parse(base)), base)).toBe(base)
    const y = render({ ...fromValues(parse(base)), replicas: 2 }, base)
    expect(parse(y)).toEqual({ name: 'a', image: 'b', replicas: 2, database: { enabled: true } })
    // but a changed port, or a size, is written
    expect(parse(render({ ...fromValues(parse(base)), port: 3000 }, base)).port).toBe(3000)
    expect(parse(render({ ...fromValues(parse(base)), database: { enabled: true, instances: 1, size: '9Gi', backup: { ...DB_BACKUP } } }, base)).database.size).toBe('9Gi')
    // and an explicit default stays
    expect(render(fromValues(parse('name: a\nimage: b\nport: 8080\n')), 'name: a\nimage: b\nport: 8080\n')).toBe('name: a\nimage: b\nport: 8080\n')
  })
  it('a key that was a scalar becomes a map', () => {
    const base = 'name: a\nimage: b\nhealth: yes\n'
    expect(parse(render({ ...fromValues(parse(base)), healthPath: '/h' }, base)).health).toEqual({ path: '/h' })
  })
  it.each([
    ['padded', 'name: a\nimage: b\nsecretEnv: [ x ]\n', 'secretEnv: [ x ]'],
    ['tight', 'name: a\nimage: b\nsecretEnv: [x]\nports: [{name: g, port: 1}]\n', 'secretEnv: [x]'],
  ])('keeps the file’s flow style: %s', (_, base, want) => {
    const s = fromValues(parse(base))
    expect(render({ ...s, replicas: 2 }, base)).toContain(want)
  })
  it('a base that isn’t a map: a fresh file', () => {
    expect(parse(render(spec(), '- a\n- b\n'))).toMatchObject({ name: 'web' })
  })
  it('a base that isn’t YAML: a fresh file, not a crash', () => {
    expect(parse(render(spec(), 'name: [oops\n'))).toMatchObject({ name: 'web' })
  })
})

describe('validate', () => {
  const msgs = (o: Partial<Spec>, c = vctx()) => validate(spec(o), c).map(i => `${i.level} ${i.field}: ${i.msg}`)
  it('a good spec has nothing to say', () => expect(msgs({})).toEqual([]))
  it.each<[string, Partial<Spec>, string]>([
    ['no name', { name: '' }, 'error name: A name is required'],
    ['bad name', { name: 'Web_1' }, 'error name: Lowercase letters'],
    ['long name', { name: 'a'.repeat(54) }, 'error name: Lowercase'],
    ['no image', { image: ' ' }, 'error image: An image is required'],
    ['spaces in the image', { image: 'a b:1' }, 'error image: No spaces'],
    ['no tag', { image: 'ghcr.io/x/app' }, 'warn image: No tag'],
    ['a registry port is not a tag', { image: 'registry:5000/app' }, 'warn image: No tag'],
    ['latest', { image: 'app:latest' }, 'warn image: “latest”'],
    ['no port', { port: '' }, 'error port: The port'],
    ['port too big', { port: 70000 }, 'error port'],
    ['replicas too many', { replicas: 51 }, 'error replicas: Between 0 and 50'],
    ['replicas below zero', { replicas: -1 }, 'error replicas'],
    ['replicas and volumes', { replicas: 2, volumes: [{ name: 'data', size: '1Gi', mountPath: '/d', backup: '' }] }, 'warn replicas: Volumes are ReadWriteOnce'],
    ['a bad host', { hostMode: 'sub', host: 'Bad_Host' }, 'error host: Lowercase letters'],
    ['a bad hostname', { hostMode: 'full', hostname: 'nodot' }, 'error hostname: A full hostname'],
    ['sign-in without a website', { sso: 'proxy' }, 'error sso: Sign-in needs a website'],
    ['proxy two levels down', { hostMode: 'sub', host: 'a.b', sso: 'proxy' }, 'error sso: The sign-in proxy needs a host directly under example.com'],
    ['proxy outside the domain', { hostMode: 'full', hostname: 'a.example.org', sso: 'proxy' }, 'error sso: The sign-in proxy'],
    ['oidc callbacks without a slash', { hostMode: 'sub', sso: 'oidc', oidcCallbacks: 'cb' }, 'error oidc: Callback paths start with /'],
    ['a health path without a slash', { healthPath: 'healthz' }, 'error health: A path'],
    ['a bad env name', { env: [{ key: '1BAD', value: '' }] }, 'error env.0: 1BAD: not a valid variable name'],
    ['an env set twice', { env: [{ key: 'A', value: '' }, { key: 'A', value: '' }] }, 'error env.1: A is set twice'],
    ['a secret in env', { env: [{ key: 'DB_PASSWORD', value: 'hunter2' }] }, 'warn env.0: DB_PASSWORD looks secret'],
    ['a bad secret key', { secretEnv: ['has space'] }, 'error secretEnv.0: A secret store key'],
    ['a bad port name', { ports: [{ name: 'Game', port: 1, protocol: 'TCP', servicePort: '' }] }, 'error ports.0: Port names'],
    ['a long port name', { ports: [{ name: 'a'.repeat(16), port: 1, protocol: 'TCP', servicePort: '' }] }, 'error ports.0: Port names'],
    ['a port named http', { ports: [{ name: 'http', port: 1, protocol: 'TCP', servicePort: '' }] }, 'error ports.0: “http” is the main port'],
    ['a port twice', { ports: [{ name: 'g', port: 1, protocol: 'TCP', servicePort: '' }, { name: 'g', port: 2, protocol: 'TCP', servicePort: '' }] }, 'error ports.1: g is used twice'],
    ['a port number missing', { ports: [{ name: 'g', port: '', protocol: 'TCP', servicePort: '' }] }, 'error ports.0: g: 1–65535'],
    ['a bad service port', { ports: [{ name: 'g', port: 1, protocol: 'TCP', servicePort: 70000 }] }, 'error ports.0: g: service port'],
    ['an LB with no ports', { lb: { enabled: true, address: '', pool: '', ports: [], preserveSourceIP: false } }, 'error lb: A load balancer needs ports'],
    ['an LB with an unknown port', { lb: { enabled: true, address: '', pool: '', ports: ['http', 'nope'], preserveSourceIP: false } }, 'error lb: nope isn’t a port'],
    ['an LB address that isn’t one', { lb: { enabled: true, address: 'x', pool: '', ports: ['http'], preserveSourceIP: false } }, 'error lb: x isn’t an IPv4'],
    ['an LB address outside the pools', { lb: { enabled: true, address: '198.51.100.1', pool: '', ports: ['http'], preserveSourceIP: false } }, 'error lb: 198.51.100.1 isn’t in any MetalLB pool'],
    ['an LB address in another pool', { lb: { enabled: true, address: '192.0.2.201', pool: 'other', ports: ['http'], preserveSourceIP: false } }, 'error lb: 192.0.2.201 isn’t in pool other'],
    ['a bad database size', { database: { enabled: true, instances: 1, size: 'big', backup: { ...DB_BACKUP } } }, 'error database: Size like 5Gi'],
    ['too many instances', { database: { enabled: true, instances: 6, size: '1Gi', backup: { ...DB_BACKUP } } }, 'error database: 1 to 5 instances'],
    ['a bad volume name', { volumes: [{ name: 'Data', size: '1Gi', mountPath: '/d', backup: '' }] }, 'error volumes.0: Volume names'],
    ['a volume twice', { volumes: [{ name: 'd', size: '1Gi', mountPath: '/d', backup: '' }, { name: 'd', size: '1Gi', mountPath: '/e', backup: '' }] }, 'error volumes.1: d is used twice'],
    ['a bad volume size', { volumes: [{ name: 'd', size: 'x', mountPath: '/d', backup: '' }] }, 'error volumes.0: d: size like 1Gi'],
    ['a relative mount path', { volumes: [{ name: 'd', size: '1Gi', mountPath: 'd', backup: '' }] }, 'error volumes.0: d: mount path must be absolute'],
    ['bad cpu', { cpu: '1 core' }, 'error resources: CPU like 100m'],
    ['bad memory', { memory: '1 GB' }, 'error resources: Memory like 128Mi'],
    ['bad memory limit', { memoryLimit: 'lots' }, 'error resources: Memory limit'],
    ['no memory at all', { memory: '' }, 'warn resources: No memory request or limit'],
  ])('%s', (_, o, want) => expect(msgs(o).join('\n')).toContain(want))

  it('a taken name, only when new', () => {
    const c = vctx({ takenNames: new Set(['web']) })
    expect(msgs({}, c).join()).toContain('“web” is already taken')
    expect(msgs({}, { ...c, editing: true })).toEqual([])
  })
  it('a host served by another app; its own is fine', () => {
    const c = vctx({ hosts: new Map([['web.example.com', 'other'], ['mine.example.com', 'web']]) })
    expect(msgs({ hostMode: 'sub', host: '' }, c).join()).toContain('web.example.com is already served by other')
    expect(msgs({ hostMode: 'sub', host: 'mine' }, c)).toEqual([])
    expect(msgs({ hostMode: 'full', hostname: 'web.example.com' }, c).join()).toContain('error hostname')
  })
  it('an LB address used by another Service; its own is fine', () => {
    const lbs = (address: string) => ({ lb: { enabled: true, address, pool: '', ports: ['http'], preserveSourceIP: false } })
    const c = vctx({ services: [lb('other', 'x', '192.0.2.205'), lb('web', 'web-lb', '192.0.2.206')] })
    expect(msgs(lbs('192.0.2.205'), c).join()).toContain('192.0.2.205 is already used by other/x')
    expect(msgs(lbs('192.0.2.206'), c)).toEqual([])
    expect(msgs(lbs('192.0.2.207'), vctx({ pools: [] }))).toEqual([]) // no pools known: no pool check
  })
  it('reload: says when the cluster has no Reloader, or the app reads no secrets', () => {
    expect(msgs({ reload: true, secretEnv: ['web/config'] }, vctx({ reloader: true }))).toEqual([])
    expect(msgs({ reload: true, secretEnv: ['web/config'] })).toEqual([]) // can't tell: no warning
    expect(msgs({ reload: true, secretEnv: ['web/config'] }, vctx({ reloader: false }))).toEqual([
      'warn reload: The reloader component isn’t on in this cluster: nothing restarts the app until it is (components.reloader.enabled).',
    ])
    expect(msgs({ reload: true }, vctx({ reloader: true }))).toEqual(['warn reload: The app reads no secrets yet: nothing would restart it.'])
  })
  it('reloadWatches: its secrets, database and OIDC client', () => {
    expect(reloadWatches(spec({ secretEnv: ['a/b', ' '], sso: 'oidc', hostMode: 'sub', database: { ...spec().database, enabled: true } })))
      .toEqual(['secret/a/b', 'its database credentials', 'its OIDC client'])
  })
  it('valid ports on an LB', () => {
    expect(msgs({ ports: [{ name: 'g', port: 1, protocol: 'UDP', servicePort: 2 }], lb: { enabled: true, address: '192.0.2.201', pool: 'default-pool', ports: [], preserveSourceIP: true } })).toEqual([])
  })
})

describe('suggestAddress', () => {
  const pools = [pool(['192.0.2.200-192.0.2.202'], 'a'), pool(['192.0.2.210/31'], 'b')]
  it('the next free address in any pool, or the one asked for', () => {
    expect(suggestAddress(pools, [])).toBe('192.0.2.200')
    expect(suggestAddress(pools, [lb('x', 'x', '192.0.2.200'), service({ type: 'LoadBalancer', requested: '192.0.2.201' })])).toBe('192.0.2.202')
    expect(suggestAddress(pools, [], 'b')).toBe('192.0.2.210')
    expect(suggestAddress(pools, ['200', '201', '202'].map(o => lb('x', o, `192.0.2.${o}`)))).toBe('192.0.2.210')
    expect(suggestAddress([], [])).toBe('')
  })
})
