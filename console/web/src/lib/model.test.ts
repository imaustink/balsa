import { describe, expect, it } from 'vitest'
import { app, file, ingress, lb, pod, proposal, service, snapshot } from '../test/fixtures'
import { diffLines, diffStats } from './diff'
import {
  ago, appHealth, buildUnits, fileShape, fmtBytes, fmtCPU, forwards, hashStr, healthColor, issues, podLimits, podRank, servedPods, stagedApps, unitHue,
} from './model'

describe('fileShape', () => {
  it.each([
    ['an interface app', 'name: web\nimage: nginx\n', { byo: false, namespace: 'web' }],
    ['its own chart', 'name: web\nchart: { name: x }\n', { byo: true, namespace: 'web' }],
    ['manifests in a namespace', 'name: web\nnamespace: shared\nmanifests: deploy\n', { byo: true, namespace: 'shared' }],
    ['sources, no namespace', 'name: web\nnamespace: ~\nsources: []\n', { byo: true, namespace: null }],
    ['source', 'name: web\nsource: {}\n', { byo: true, namespace: 'web' }],
    ['not YAML', 'name: [web\n', { byo: false, namespace: 'web' }],
    ['empty', '', { byo: false, namespace: 'web' }],
  ])('%s', (_, content, want) => expect(fileShape(file('web', content))).toEqual(want))
  it('is cached by path and sha', () => {
    const f = file('web', 'name: web\n')
    expect(fileShape(f)).toBe(fileShape({ ...f }))
  })
})

describe('appHealth and podRank', () => {
  it.each([
    [{ health: 'Degraded' }, 'degraded'], [{ health: 'Missing', operation: 'Failed' }, 'degraded'],
    [{ health: 'Progressing' }, 'progressing'], [{ health: 'Missing' }, 'progressing'], [{ sync: 'OutOfSync' }, 'progressing'],
    [{ operation: 'Running' }, 'progressing'], [{ health: 'Healthy' }, 'healthy'], [{ health: 'Unknown' }, 'unknown'],
  ])('%j: %s', (o, want) => expect(appHealth(app(o))).toBe(want))
  it('ranks failing pods first', () => {
    expect((['crash', 'error', 'pending', 'starting', 'terminating', 'running', 'completed'] as const).map(podRank)).toEqual([0, 0, 1, 1, 2, 3, 4])
  })
})

describe('buildUnits', () => {
  const snap = snapshot({
    apps: [
      app({ name: 'web', namespace: 'web' }),
      app({ name: 'monitoring', kind: 'platform', component: 'monitoring', namespace: 'monitoring', health: 'Progressing' }),
      app({ name: 'traefik-config', kind: 'platform', component: 'traefik', namespace: 'kube-system' }),
      app({ name: 'balsa', kind: 'root', namespace: 'argocd' }),
      app({ name: 'tenants', kind: 'platform', namespace: 'argocd' }),
      app({ name: 'shared-a', kind: 'tenant', namespace: 'shared' }),
    ],
    pods: [
      pod({ namespace: 'web', name: 'web-1', cpu: 10, memory: 100 }),
      pod({ namespace: 'web', name: 'web-2', cpu: -1, memory: 50 }),
      pod({ namespace: 'web', name: 'job', status: 'completed', cpu: 999 }),
      pod({ namespace: 'monitoring', name: 'prom', cpu: 5, memory: 5 }),
      pod({ namespace: 'kube-system', name: 'coredns' }),
      pod({ namespace: 'broken', name: 'b', status: 'crash' }),
      pod({ namespace: 'loose', name: 'l' }),
    ],
    services: [service({ namespace: 'web', name: 'web' }), service({ namespace: 'ghost', name: 'nothing-else' })],
    ingresses: [ingress('web', ['web.example.com'])],
    volumes: [{ namespace: 'web', name: 'data', size: '1Gi', phase: 'Bound' }],
    traffic: { rps: 3, services: [{ namespace: 'web', service: 'web', rps: 2.5 }, { namespace: 'nowhere', service: 'x', rps: 9 }] },
  })
  const units = buildUnits(snap, [file('web', 'name: web\nimage: nginx\n'), file('db', 'name: db\nnamespace: loose\nchart: {}\n')])
  const by = Object.fromEntries(units.map(u => [u.id, u]))
  it('groups by namespace, tenants first', () => {
    expect(units.map(u => u.id)).toEqual(['loose', 'shared', 'web', 'argocd', 'broken', 'monitoring', 'kube-system'])
    expect(by.ghost).toBeUndefined() // a Service alone isn't a unit
  })
  it('sums usage, skips completed pods and unknown usage', () => {
    expect([by.web.cpu, by.web.memory, by.web.pods.length]).toEqual([10, 150, 2])
    expect(by.web.rps).toBe(2.5)
    expect([by.web.services.length, by.web.ingresses.length, by.web.volumes.length]).toEqual([1, 1, 1])
  })
  it('labels and kinds', () => {
    expect(by.web).toMatchObject({ kind: 'tenant', label: 'web', health: 'healthy' })
    expect(by.web.file?.name).toBe('web')
    expect(by.loose).toMatchObject({ kind: 'tenant', label: 'db' }) // a file running in another namespace
    expect(by.shared).toMatchObject({ kind: 'tenant', label: 'shared-a' })
    expect(by.monitoring).toMatchObject({ kind: 'platform', label: 'monitoring', component: 'monitoring', health: 'progressing' })
    expect(by['kube-system']).toMatchObject({ kind: 'system', label: 'traefik · kube-system', component: 'traefik' })
    expect(by.broken.health).toBe('degraded')
    expect(by.argocd.health).toBe('unknown') // only the root and tenants
  })
  it('hues: tenants from their palette, platform in the cyan band', () => {
    expect(unitHue('web', 'tenant')).toBe(by.web.hue)
    for (const u of units.filter(x => x.kind !== 'tenant')) expect(u.hue).toBeGreaterThanOrEqual(186)
    expect(hashStr('a')).toBe(hashStr('a'))
    expect(hashStr('a')).not.toBe(hashStr('b'))
  })
  it('handles an empty snapshot', () => {
    expect(buildUnits(snapshot({ apps: null, pods: null, services: null, ingresses: null, volumes: null }), [])).toEqual([])
  })
})

describe('issues', () => {
  const now = Date.parse('2026-11-30T12:00:00Z')
  const units = buildUnits(snapshot({
    apps: [
      app({ name: 'crashy', namespace: 'crashy' }), app({ name: 'twice', namespace: 'twice' }),
      app({ name: 'deg', namespace: 'deg', health: 'Degraded', message: 'out of memory' }), app({ name: 'syncfail', namespace: 'syncfail', operation: 'Failed' }),
      app({ name: 'err', namespace: 'err', operation: 'Error', health: 'Healthy' }),
      app({ name: 'stuck', namespace: 'stuck' }), app({ name: 'busy', namespace: 'busy', health: 'Progressing' }), app({ name: 'fine', namespace: 'fine' }),
    ],
    pods: [
      pod({ namespace: 'crashy', name: 'c1', status: 'crash', reason: 'CrashLoopBackOff' }),
      pod({ namespace: 'twice', name: 't1', status: 'error' }), pod({ namespace: 'twice', name: 't2', status: 'crash' }),
      pod({ namespace: 'stuck', name: 's1', status: 'pending', reason: 'Unschedulable', created: '2026-11-30T11:30:00Z' }),
      pod({ namespace: 'busy', name: 'b1', status: 'starting', created: '2026-11-30T11:59:00Z' }),
    ],
  }), [])
  const r = issues(units, now)
  const what = Object.fromEntries(r.list.map(i => [i.unit.id, [i.level, i.what]]))
  it('says what’s wrong', () => {
    expect(what).toEqual({
      crashy: ['bad', 'c1: CrashLoopBackOff'],
      twice: ['bad', '2 pods failing: error'],
      deg: ['bad', 'out of memory'],
      syncfail: ['bad', 'syncfail: sync failed'],
      err: ['bad', 'err: sync failed'],
      stuck: ['stuck', 's1 pending for 30m: Unschedulable'],
    })
    expect(r.busy.map(u => u.id)).toEqual(['busy'])
  })
  it('a degraded app without a message', () => {
    const u = buildUnits(snapshot({ apps: [app({ name: 'd', namespace: 'd', health: 'Degraded' })] }), [])
    expect(issues(u, now).list[0].what).toBe('d: Degraded')
  })
  it('several stuck pods', () => {
    const u = buildUnits(snapshot({ pods: ['a', 'b'].map(n => pod({ namespace: 's', name: n, status: 'starting', created: '2026-11-29T00:00:00Z' })) }), [])
    expect(issues(u, now).list[0].what).toBe('2 pods starting for 1d')
  })
})

describe('podLimits and servedPods', () => {
  const c = (o: object) => ({ name: 'c', image: 'i', ready: true, restarts: 0, state: 'running' as const, cpu: 0, memory: 0, ...o })
  it.each([
    ['every container limited', [c({ memoryLimit: 100, cpuLimit: 200 }), c({ memoryLimit: 50, cpuLimit: 100 })], { memLimit: 150, cpuCap: 300, cpuIsLimit: true }],
    ['one without: no ceiling; CPU from requests', [c({ memoryLimit: 100, cpuRequest: 10 }), c({ cpuRequest: 20 })], { memLimit: 0, cpuCap: 30, cpuIsLimit: false }],
    ['nothing set', [c({})], { memLimit: 0, cpuCap: 0, cpuIsLimit: false }],
    ['no containers', [], { memLimit: 0, cpuCap: 0, cpuIsLimit: false }],
  ])('%s', (_, containers, want) => expect(podLimits(pod({ containers }))).toEqual(want))
  it('null containers', () => expect(podLimits(pod({ containers: null })).memLimit).toBe(0))
  it('servedPods: from Services, else the workloads', () => {
    const [u] = buildUnits(snapshot({
      apps: [app()],
      pods: [pod({ name: 'a' }), pod({ name: 'b' }), pod({ name: 'agent', perNode: true })],
      services: [service({ namespace: 'web', name: 'one', pods: ['a'] }), service({ namespace: 'web', name: 'two', pods: ['b'] })],
    }), [])
    expect([...servedPods(u)]).toEqual(['a', 'b'])
    expect([...servedPods(u, ['two'])]).toEqual(['b'])
    expect([...servedPods(u, ['nope'])]).toEqual(['a', 'b'])
  })
})

describe('stagedApps', () => {
  it('reads app files out of proposals', () => {
    const p = proposal(5, [
      { path: 'apps/new.yaml', content: 'name: new\nreplicas: 3\nhost: new\ndatabase: { enabled: true }\nloadBalancer: { enabled: true }\n' },
      { path: 'apps/web.yml', content: 'name: web\nhostname: web.example.org\n' },
      { path: 'apps/gone.yaml', delete: true },
      { path: 'apps/bad.yaml', content: 'name: [bad' },
      { path: 'router/portforward-x.yaml', content: 'x' },
    ])
    const s = stagedApps([p], [file('web', ''), file('gone', '')], 'apps').map(({ proposal: _, ...x }) => x)
    expect(s).toEqual([
      { name: 'new', deleting: false, isNew: true, replicas: 3, db: true, lb: true, host: 'new' },
      { name: 'web', deleting: false, isNew: false, replicas: 1, db: false, lb: false, host: 'web.example.org' },
      { name: 'gone', deleting: true, isNew: false, replicas: 1, db: false, lb: false, host: undefined },
      { name: 'bad', deleting: false, isNew: true, replicas: 1, db: false, lb: false, host: undefined },
    ])
  })
})

describe('formatting', () => {
  it.each([[-1, '—'], [0, '0B'], [512, '512B'], [1536, '1.5Ki'], [10 * 1024, '10Ki'], [3 * 1024 ** 3, '3.0Gi'], [5 * 1024 ** 5, '5120Ti']])('fmtBytes(%d) = %s', (b, want) => expect(fmtBytes(b)).toBe(want))
  it.each([[-1, '—'], [0, '0m'], [250.4, '250m'], [1500, '1.5 cores'], [12000, '12 cores']])('fmtCPU(%d) = %s', (m, want) => expect(fmtCPU(m)).toBe(want))
  const now = Date.parse('2026-11-30T12:00:00Z')
  it.each([[now - 5000, '5s'], [now + 5000, '0s'], [now - 120000, '2m'], [now - 3 * 3600e3, '3h'], [now - 2 * 86400e3, '2d'], ['2026-11-30T11:59:00Z', '1m']])('ago(%j) = %s', (t, want) => expect(ago(t, now)).toBe(want))
  it.each([['healthy', 'var(--ok)'], ['progressing', 'var(--warn)'], ['degraded', 'var(--bad)'], ['staged', 'var(--holo)'], ['unknown', 'var(--dim)']])('healthColor(%s)', (h, want) => expect(healthColor(h)).toBe(want))
})

describe('forwards (router rules for LoadBalancers)', () => {
  it('lists each LoadBalancer port, at its address or the requested one', () => {
    expect(forwards([
      lb('mc', 'mc', '192.0.2.210', [[25565], [19132, 'UDP']]),
      service({ name: 'req', type: 'LoadBalancer', requested: '192.0.2.9', ports: [{ port: 53, protocol: 'UDP' }] }),
      service({ name: 'none', type: 'LoadBalancer', ports: [{ port: 1, protocol: 'TCP' }] }),
      service({ name: 'cluster', ports: [{ port: 80, protocol: 'TCP' }] }),
    ])).toEqual([
      { proto: 'TCP', port: 25565, to: '192.0.2.210', svc: 'mc' },
      { proto: 'UDP', port: 19132, to: '192.0.2.210', svc: 'mc' },
      { proto: 'UDP', port: 53, to: '192.0.2.9', svc: 'req' },
    ])
  })
})

describe('diffLines', () => {
  const ops = (a: string, b: string) => diffLines(a, b).map(l => l.op + l.text)
  it.each([
    ['same', 'a\nb\n', 'a\nb\n', [' a', ' b']],
    ['a line added', 'a\nc\n', 'a\nb\nc\n', [' a', '+b', ' c']],
    ['a line removed', 'a\nb\nc', 'a\nc', [' a', '-b', ' c']],
    ['a line changed', 'a\nb\nc\n', 'a\nB\nc\n', [' a', '-b', '+B', ' c']],
    ['from nothing', '', 'a\nb', ['+a', '+b']],
    ['to nothing', 'a\nb', '', ['-a', '-b']],
    ['both empty', '', '', []],
    ['tail added', 'a', 'a\nb\nc', [' a', '+b', '+c']],
  ])('%s', (_, a, b, want) => expect(ops(a, b)).toEqual(want))
  it('numbers lines on both sides', () => {
    expect(diffLines('a\nb\nc', 'a\nX\nc')).toEqual([
      { op: ' ', text: 'a', a: 1, b: 1 }, { op: '-', text: 'b', a: 2 }, { op: '+', text: 'X', b: 2 }, { op: ' ', text: 'c', a: 3, b: 3 },
    ])
  })
  it('counts', () => expect(diffStats(diffLines('a\nb\nc', 'a\nX\nY\nc'))).toEqual({ add: 2, del: 1 }))
})
