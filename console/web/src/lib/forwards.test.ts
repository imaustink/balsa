import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { file, forward, forwardTemplate, lb, proposal, repo, repoState, router, service } from '../test/fixtures'
import {
  canWriteForwards, forwardFile, forwardIssues, forwardPath, forwardsTo, forwardTargets, forwardYAML, fwdTargetLabel,
  slugID, stagedForwards, toProto, type ForwardDraft,
} from './forwards'

const draft = (o: Partial<ForwardDraft> = {}): ForwardDraft => ({
  id: 'game', name: 'Game', protocol: 'tcp', wanPort: '25565', forwardIP: '192.0.2.210', forwardPort: '', ...o,
})

describe('canWriteForwards', () => {
  it.each([
    ['all there', repo(), router(), true],
    ['no folder', repo({ forwardsPath: '' }), router(), false],
    ['read-only', repo({ writable: false }), router(), false],
    ['no template to copy', repo(), router({ template: undefined }), false],
    ['no router', repo(), undefined, false],
  ])('%s', (_, r, rt, want) => expect(canWriteForwards(r, rt)).toBe(want))
})

describe('paths and files', () => {
  it('names a forward file after the forward', () => {
    expect(forwardPath(repo(), 'game')).toBe('router/portforward-game.yaml')
  })
  it('finds the console’s own file', () => {
    const f = file('game', 'x', { path: 'router/portforward-game.yaml' })
    expect(forwardFile(repoState({ forwards: [f] }), 'game')).toBe(f)
    expect(forwardFile(repoState({ forwards: [f] }), 'other')).toBeUndefined()
    expect(forwardFile(null, 'game')).toBeUndefined()
  })
})

describe('forwardYAML', () => {
  it('copies the template, with this forward’s settings, and Delete', () => {
    const y = forwardYAML(router(), draft({ forwardPort: '25566' }), 'For minecraft.')
    const o = parse(y)
    expect(o).toEqual({
      apiVersion: 'router.example.com/v1alpha1', kind: 'PortForward', metadata: { name: 'game', namespace: 'router' },
      spec: { controllerRef: { name: 'gw' }, deletionPolicy: 'Delete', mode: 'Manage', name: 'Game', protocol: 'tcp', wanPort: '25565', forwardIP: '192.0.2.210', forwardPort: '25566', enabled: true },
    })
    expect(y).toMatch(/^# Router port forward, staged by balsa console\. For minecraft\./)
    expect(y).toContain('deletionPolicy: Delete: deleting this file')
  })
  it('leaves deletionPolicy out when the template has none, and the namespace when there is none', () => {
    const t = forwardTemplate({ namespace: undefined, spec: { controllerRef: { name: 'gw' } } })
    const o = parse(forwardYAML(router({ template: t }), draft({ name: ' ' }), ''))
    expect(o.metadata).toEqual({ name: 'game' })
    expect(o.spec.deletionPolicy).toBeUndefined()
    expect(o.spec.name).toBe('game') // no name: the id
  })
  it('drops a forward port equal to the WAN port', () => {
    expect(parse(forwardYAML(router(), draft({ forwardPort: '25565' }), '')).spec.forwardPort).toBeUndefined()
  })
})

describe('forwardIssues', () => {
  const rt = router({
    forwards: [
      forward({ id: 'https', name: 'HTTPS', protocol: 'tcp', wanPort: '443' }),
      forward({ id: 'dns', name: 'DNS', protocol: 'tcp_udp', wanPort: '53' }),
      forward({ id: 'range', name: 'Range', protocol: 'udp', wanPort: '27000-27010' }),
      forward({ id: 'off', name: 'Off', protocol: 'tcp', wanPort: '8080', enabled: false }),
    ],
  })
  it('accepts a good draft', () => expect(forwardIssues(draft(), rt)).toEqual([]))
  it.each([
    ['bad id', { id: 'Game!' }, 'lowercase letters'],
    ['empty id', { id: '' }, 'The id'],
    ['bad WAN port', { wanPort: 'x' }, 'WAN port x'],
    ['WAN port 0', { wanPort: '0' }, 'WAN port 0'],
    ['WAN port too big', { wanPort: '70000' }, 'WAN port 70000'],
    ['backwards range', { wanPort: '10-5' }, 'WAN port 10-5'],
    ['bad forward port', { forwardPort: 'abc' }, 'Forward port abc'],
    ['not IPv4', { forwardIP: 'nas.lan' }, 'nas.lan: an IPv4'],
    ['no target', { forwardIP: '' }, 'The target'],
    ['name taken', { id: 'https', wanPort: '9000' }, "there's a forward by that name"],
    ['same port and protocol', { wanPort: '443' }, 'taken by HTTPS'],
    ['tcp vs tcp_udp', { wanPort: '53' }, 'taken by DNS'],
    ['inside a range', { protocol: 'udp' as const, wanPort: '27005' }, 'taken by Range'],
    ['a range overlapping a port', { wanPort: '440-450' }, 'taken by HTTPS'],
    ['tcp_udp vs tcp', { protocol: 'tcp_udp' as const, wanPort: '443' }, 'taken by HTTPS'],
  ])('%s', (_, o, want) => {
    expect(forwardIssues(draft(o), rt).join('\n')).toContain(want)
  })
  it.each([
    ['udp next to tcp', { protocol: 'udp' as const, wanPort: '443' }],
    ['tcp next to a udp range', { wanPort: '27005' }],
    ['a disabled forward’s port', { wanPort: '8080' }],
    ['a range', { wanPort: '30000-30010' }],
  ])('allows %s', (_, o) => expect(forwardIssues(draft(o), rt)).toEqual([]))
  it('ignores the forwards it replaces', () => {
    expect(forwardIssues(draft({ id: 'https', wanPort: '443' }), rt, ['https'])).toEqual([])
  })
  it('checks against other drafts staged with it', () => {
    const other = draft({ id: 'other', name: 'Other', wanPort: '25565' })
    const out = forwardIssues(draft(), rt, [], [other])
    expect(out.join()).toContain('taken by Other')
    expect(forwardIssues(draft({ id: 'other', wanPort: '1' }), rt, [], [other]).join()).toContain("by that name")
  })
  it('without a router: only the draft itself', () => {
    expect(forwardIssues(draft(), undefined)).toEqual([])
  })
})

describe('forwardTargets', () => {
  it('lists LoadBalancer addresses with their ports, then nodes', () => {
    const t = forwardTargets(
      [lb('mc', 'mc-lb', '192.0.2.210', [[25565, 'TCP', 'java'], [19132, 'UDP']]), service({ name: 'internal' }), service({ type: 'LoadBalancer', name: 'pending' })],
      [{ name: 'n1', ip: '192.0.2.11' } as never, { name: 'n2', ip: '' } as never],
    )
    expect(t).toEqual([
      { ip: '192.0.2.210', label: 'mc/mc-lb', ports: [{ port: 25565, protocol: 'TCP', name: 'java' }, { port: 19132, protocol: 'UDP', name: undefined }] },
      { ip: '192.0.2.11', label: 'node n1', ports: [] },
    ])
  })
  it('labels a forward by its target', () => {
    const t = forwardTargets([lb('mc', 'mc-lb', '192.0.2.210')], [])
    expect(fwdTargetLabel(forward({ forwardIP: '192.0.2.210' }), t)).toBe('mc/mc-lb')
    expect(fwdTargetLabel(forward({ forwardIP: '192.0.2.99' }), t)).toBe('outside the cluster')
  })
})

describe('forwardsTo', () => {
  it('finds the forwards to an address', () => {
    const rt = router({ forwards: [forward({ id: 'a', forwardIP: '192.0.2.1' }), forward({ id: 'b', forwardIP: '192.0.2.2' })] })
    expect(forwardsTo(rt, '192.0.2.1').map(f => f.id)).toEqual(['a'])
    expect(forwardsTo(undefined, '192.0.2.1')).toEqual([])
  })
})

describe('stagedForwards', () => {
  it('reads forward files out of open pull requests', () => {
    const p = proposal(7, [
      { path: 'router/portforward-game.yaml', content: 'spec:\n  wanPort: "25565"\n  forwardIP: 192.0.2.210\n' },
      { path: 'router/portforward-old.yaml', delete: true },
      { path: 'router/firewall-x.yaml', content: 'x' },
      { path: 'apps/web.yaml', content: 'name: web' },
    ])
    expect(stagedForwards([p], repo()).map(({ proposal: _, ...s }) => s)).toEqual([
      { id: 'game', deleting: false, wanPort: '25565', forwardIP: '192.0.2.210' },
      { id: 'old', deleting: true, wanPort: undefined, forwardIP: undefined },
    ])
  })
  it('none without a folder', () => {
    expect(stagedForwards([proposal(1, [{ path: 'router/portforward-x.yaml' }])], repo({ forwardsPath: undefined }))).toEqual([])
  })
})

describe('slugID and toProto', () => {
  it.each([
    ['Minecraft Java!', 'minecraft-java'], ['--a--b--', 'a-b'], ['ÄBC', 'bc'], ['x'.repeat(80), 'x'.repeat(63)],
  ])('slugID(%j) = %j', (s, want) => expect(slugID(s)).toBe(want))
  it.each([['UDP', 'udp'], ['udp', 'udp'], ['TCP_UDP', 'tcp_udp'], ['TCP', 'tcp'], ['sctp', 'tcp']])('toProto(%j) = %j', (s, want) => expect(toProto(s)).toBe(want))
})
