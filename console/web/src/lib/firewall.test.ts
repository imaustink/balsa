import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { file, firewall, network, policy, proposal, repo, repoState, zone } from '../test/fixtures'
import {
  between, canWritePolicies, defaultVerdict, describeEndpoint, draftFrom, emptyDraft, evaluate, ipRange, isCustomZone, networkOf,
  networkZone, policyFile, policyIssues, policyMatches, policyPath, policyYAML, setPolicyEnabled, stagedPolicies, zoneNames, zoneOfIP,
  type Flow, type PolicyDraft,
} from './firewall'

const n = (ip: string) => ip.split('.').reduce((a, o) => a * 256 + +o, 0)

describe('ipRange', () => {
  it.each([
    ['192.0.2.5', [n('192.0.2.5'), n('192.0.2.5')]],
    ['192.0.2.0/24', [n('192.0.2.0'), n('192.0.2.255')]],
    ['192.0.2.77/24', [n('192.0.2.0'), n('192.0.2.255')]],
    ['0.0.0.0/0', [0, 2 ** 32 - 1]],
    ['192.0.2.1/32', [n('192.0.2.1'), n('192.0.2.1')]],
    ['192.0.2.10-192.0.2.20', [n('192.0.2.10'), n('192.0.2.20')]],
    [' 192.0.2.1 ', [n('192.0.2.1'), n('192.0.2.1')]],
  ])('%s', (s, want) => expect(ipRange(s)).toEqual(want))
  it.each(['x', '192.0.2.0/33', '192.0.2.0/x', '192.0.2.20-192.0.2.10', '192.0.2.1-x', '300.0.0.1', ''])('%j is not a range', s => expect(ipRange(s)).toBeNull())
})

describe('zones and networks', () => {
  const fw = firewall({
    networks: [network('Default', '198.51.100.1/24'), network('Servers', '192.0.2.1/24'), network('Tiny', '192.0.2.129/28'), network('Guest', '203.0.113.129/25', { purpose: 'guest' }), network('Nosub', '')],
    zones: [zone('Servers', ['Servers', 'Tiny'])],
  })
  it('a network’s zone: its custom zone, else UniFi’s default for its purpose', () => {
    expect(fw.networks.map(x => networkZone(fw, x))).toEqual(['Internal', 'Servers', 'Servers', 'Hotspot', 'Internal'])
  })
  it.each([
    ['192.0.2.130', 'Tiny'], ['192.0.2.10', 'Servers'], ['198.51.100.9', 'Default'], ['10.0.0.1', undefined], ['bogus', undefined], // check-public: ok (private addresses are what this tests)
  ])('networkOf(%s) is the smallest subnet: %s', (ip, want) => expect(networkOf(fw, ip)?.name).toBe(want))
  it.each([
    ['192.0.2.10', 'Servers'], ['198.51.100.9', 'Internal'], ['203.0.113.200', 'Hotspot'],
    ['8.8.8.8', 'External'], ['10.1.1.1', undefined], ['192.168.1.1', undefined], ['172.20.0.1', undefined], ['127.0.0.1', undefined], ['nope', undefined], // check-public: ok (private addresses are what this tests)
  ])('zoneOfIP(%s) = %s', (ip, want) => expect(zoneOfIP(fw, ip)).toBe(want))
  it('lists built-in zones, then custom ones and any a policy names, once', () => {
    const f = firewall({ zones: [zone('Servers', []), zone('IoT', [])], policies: [policy({ source: { zone: 'Lab' }, destination: { zone: 'Servers' } })] })
    expect(zoneNames(f)).toEqual(['Internal', 'External', 'Gateway', 'Vpn', 'Hotspot', 'Dmz', 'Servers', 'IoT', 'Lab'])
    expect(isCustomZone(f, 'IoT')).toBe(true)
    expect(isCustomZone(f, 'Internal')).toBe(false)
  })
})

describe('policyMatches', () => {
  const flow = (o: Partial<Flow> = {}): Flow => ({ src: 'Internal', dst: 'Servers', dstIP: '192.0.2.43', port: 22, protocol: 'tcp', ...o })
  it.each([
    ['a zone-to-zone policy', policy(), flow(), true],
    ['another source zone', policy({ source: { zone: 'Vpn' } }), flow(), false],
    ['another destination zone', policy({ destination: { zone: 'External' } }), flow(), false],
    ['disabled', policy({ enabled: false }), flow(), false],
    ['tcp policy, tcp flow', policy({ protocol: 'tcp' }), flow(), true],
    ['udp policy, tcp flow', policy({ protocol: 'udp' }), flow(), false],
    ['tcp_udp, udp flow', policy({ protocol: 'tcp_udp' }), flow({ protocol: 'udp' }), true],
    ['tcp_udp, icmp flow', policy({ protocol: 'tcp_udp' }), flow({ protocol: 'icmp', port: undefined }), false],
    ['icmp policy, icmp flow', policy({ protocol: 'icmp' }), flow({ protocol: 'icmp' }), true],
    ['no protocol set: all', policy({ protocol: '' }), flow(), true],
    ['its address', policy({ destination: { zone: 'Servers', ips: ['192.0.2.43'] } }), flow(), true],
    ['in its CIDR', policy({ destination: { zone: 'Servers', ips: ['192.0.2.0/26'] } }), flow(), true],
    ['in its range', policy({ destination: { zone: 'Servers', ips: ['192.0.2.40-192.0.2.50'] } }), flow(), true],
    ['not its address', policy({ destination: { zone: 'Servers', ips: ['192.0.2.44'] } }), flow(), false],
    ['inverted: every other address', policy({ destination: { zone: 'Servers', ips: ['192.0.2.44'], invertIPs: true } }), flow(), true],
    ['inverted, its own address', policy({ destination: { zone: 'Servers', ips: ['192.0.2.43'], invertIPs: true } }), flow(), false],
    ['addresses, flow to the whole zone', policy({ destination: { zone: 'Servers', ips: ['192.0.2.43'] } }), flow({ dstIP: undefined }), false],
    ['its port', policy({ destination: { zone: 'Servers', port: '22,445' } }), flow(), true],
    ['in its port range', policy({ destination: { zone: 'Servers', port: '20-25' } }), flow(), true],
    ['not its port', policy({ destination: { zone: 'Servers', port: '80,443' } }), flow(), false],
    ['inverted port', policy({ destination: { zone: 'Servers', port: '80', invertPorts: true } }), flow(), true],
    ['inverted, its own port', policy({ destination: { zone: 'Servers', port: '22', invertPorts: true } }), flow(), false],
    ['a port, flow with none', policy({ destination: { zone: 'Servers', port: '22' } }), flow({ port: undefined }), false],
    ['source address matches', policy({ source: { zone: 'Internal', ips: ['198.51.100.29'] } }), flow({ srcIP: '198.51.100.29' }), true],
    ['source address, flow from the whole zone', policy({ source: { zone: 'Internal', ips: ['198.51.100.29'] } }), flow(), false],
    ['a source port never decides', policy({ source: { zone: 'Internal', port: '1024-65535' } }), flow(), false],
  ])('%s', (_, p, f, want) => expect(policyMatches(p, f)).toBe(want))
})

describe('defaultVerdict', () => {
  const fw = firewall({ zones: [zone('Servers', []), zone('IoT', [])] })
  it.each([
    ['External', 'Internal', 'block'], ['External', 'Servers', 'block'], ['External', 'External', undefined],
    ['Internal', 'External', 'allow'], ['Servers', 'External', 'allow'], ['Hotspot', 'External', 'allow'],
    ['Internal', 'Gateway', 'allow'], ['Servers', 'Gateway', 'allow'], ['Hotspot', 'Gateway', undefined], ['Gateway', 'Gateway', undefined],
    ['Internal', 'Servers', 'block'], ['Servers', 'Internal', 'block'], ['Servers', 'Servers', 'block'], ['IoT', 'Servers', 'block'],
    ['Internal', 'Internal', 'allow'], ['Vpn', 'Internal', 'allow'], ['Internal', 'Vpn', 'allow'],
    ['Hotspot', 'Internal', 'block'], ['Hotspot', 'Hotspot', undefined], ['Internal', 'Dmz', undefined], ['Gateway', 'Internal', undefined],
  ])('%s → %s: %s', (src, dst, want) => expect(defaultVerdict(fw, src, dst)).toBe(want))
})

describe('evaluate', () => {
  const allow = policy({ id: 'a', action: 'ALLOW', destination: { zone: 'Servers', port: '22' } })
  const block = policy({ id: 'b', action: 'BLOCK', destination: { zone: 'Servers', ips: ['192.0.2.43'] } })
  const f: Flow = { src: 'Internal', dst: 'Servers', dstIP: '192.0.2.43', port: 22, protocol: 'tcp' }
  it.each([
    ['allowed', [allow], 'allow', ['a']],
    ['blocked', [block], 'block', ['b']],
    ['reject counts as block', [{ ...block, action: 'REJECT' }], 'block', ['b']],
    ['both: the order decides', [allow, block], 'conflict', ['a', 'b']],
  ])('%s', (_, policies, verdict, ids) => {
    const r = evaluate(firewall({ policies }), f)
    expect(r.verdict).toBe(verdict)
    expect(r.matches.map(p => p.id)).toEqual(ids)
    expect(r.fallback).toBeUndefined()
  })
  it('no policy: the default, where known', () => {
    expect(evaluate(firewall(), f)).toEqual({ verdict: 'default', matches: [], fallback: 'block' })
    expect(evaluate(firewall(), { ...f, src: 'Internal', dst: 'Dmz' }).fallback).toBeUndefined()
  })
  it('between: the policies from one zone to another', () => {
    const fw = firewall({ policies: [allow, policy({ id: 'c', source: { zone: 'Vpn' } })] })
    expect(between(fw, 'Internal', 'Servers').map(p => p.id)).toEqual(['a'])
    expect(between(fw, 'Servers', 'Internal')).toEqual([])
  })
})

describe('policy files', () => {
  const d = (o: Partial<PolicyDraft> = {}): PolicyDraft => ({ ...emptyDraft(), id: 'lan-to-nas', name: 'LAN to NAS', dst: { zone: 'Servers', ips: '192.0.2.30, 192.0.2.31', port: '445' }, ...o })
  it('writes the object, copying the template, with Delete', () => {
    const y = policyYAML(firewall(), d({ logging: true }), 'For the NAS.')
    expect(y).toMatch(/^# Firewall policy, staged by balsa console\. For the NAS\./)
    expect(y).toContain('deletionPolicy: Delete: deleting this file removes the policy')
    expect(parse(y)).toEqual({
      apiVersion: 'router.example.com/v1alpha1', kind: 'FirewallPolicy', metadata: { name: 'lan-to-nas', namespace: 'router' },
      spec: {
        controllerRef: { name: 'gw' }, deletionPolicy: 'Delete', mode: 'Manage', name: 'LAN to NAS', action: 'ALLOW', protocol: 'tcp',
        source: { zone: 'Internal' }, destination: { zone: 'Servers', ips: ['192.0.2.30', '192.0.2.31'], port: '445' }, logging: true, enabled: true,
      },
    })
  })
  it('no port for all or ICMP, no ips when empty, no deletionPolicy when the template has none, the id as the name', () => {
    const fw = firewall({ template: { apiVersion: 'v', kind: 'FirewallPolicy', spec: { mode: 'Manage' } } })
    const o = parse(policyYAML(fw, d({ name: '', protocol: 'all', src: { zone: 'Vpn', ips: '' } }), ''))
    expect(o.metadata).toEqual({ name: 'lan-to-nas' })
    expect(o.spec).toEqual({ mode: 'Manage', name: 'lan-to-nas', action: 'ALLOW', protocol: 'all', source: { zone: 'Vpn' }, destination: { zone: 'Servers', ips: ['192.0.2.30', '192.0.2.31'] }, enabled: true })
    expect(parse(policyYAML(fw, d({ protocol: 'icmp' }), '')).spec.destination.port).toBeUndefined()
  })
  it('turns a policy on and off, keeping its comments', () => {
    const y = '# mine\napiVersion: v\nkind: FirewallPolicy\nspec:\n  action: ALLOW # allow it\n  enabled: true\n'
    const off = setPolicyEnabled(y, false)
    expect(off).toContain('# mine')
    expect(off).toContain('# allow it')
    expect(parse(off).spec.enabled).toBe(false)
    expect(parse(setPolicyEnabled('spec:\n  action: ALLOW\n', true)).spec.enabled).toBe(true)
  })
  it('a draft from a policy', () => {
    expect(draftFrom(policy({ id: 'x', name: 'X', action: 'BLOCK', protocol: 'tcp_udp', logging: true, source: { zone: 'IoT', ips: ['a', 'b'] }, destination: { zone: 'External', port: '53' } }))).toEqual({
      id: 'x', name: 'X', action: 'BLOCK', protocol: 'tcp_udp', src: { zone: 'IoT', ips: 'a, b' }, dst: { zone: 'External', ips: '', port: '53' }, logging: true,
    })
    const odd = draftFrom(policy({ action: '', protocol: 'icmpv6' }))
    expect([odd.action, odd.protocol, odd.dst.port, odd.logging]).toEqual(['ALLOW', 'all', '', false])
  })
  it.each([
    ['good', {}, []],
    ['bad id', { id: 'Bad' }, ['Bad: lowercase']],
    ['no id', { id: '' }, ['The id']],
    ['no source zone', { src: { zone: '', ips: '' } }, ['From: pick a zone']],
    ['no destination zone', { dst: { zone: '', ips: '', port: '' } }, ['To: pick a zone']],
    ['bad address', { dst: { zone: 'Servers', ips: '192.0.2.1, nas', port: '' } }, ['nas: an IPv4 address']],
    ['bad port', { dst: { zone: 'Servers', ips: '', port: '80;443' } }, ['Port 80;443']],
    ['spaces in a port list are fine', { dst: { zone: 'Servers', ips: '', port: '80, 443' } }, []],
    ['a port without TCP or UDP', { protocol: 'all' as const, dst: { zone: 'Servers', ips: '', port: '80' } }, ['Ports need TCP or UDP']],
    ['a name taken', { id: 'taken' }, ["taken: there's a policy by that name"]],
  ])('policyIssues: %s', (_, o, want) => {
    const fw = firewall({ policies: [policy({ id: 'taken' })] })
    const got = policyIssues(d(o), fw)
    expect(got).toHaveLength(want.length)
    want.forEach((w, i) => expect(got[i]).toContain(w))
  })
  it('editing a policy keeps its own name', () => {
    expect(policyIssues(d({ id: 'taken' }), firewall({ policies: [policy({ id: 'taken' })] }), 'taken')).toEqual([])
  })
  it('paths, files, staged policies', () => {
    expect(policyPath(repo(), 'x')).toBe('router/firewall-x.yaml')
    const f = file('x', 'y', { path: 'router/firewall-x.yaml' })
    expect(policyFile(repoState({ policies: [f] }), 'x')).toBe(f)
    expect(policyFile(null, 'x')).toBeUndefined()
    const p = proposal(3, [{ path: 'router/firewall-x.yaml', content: 'c' }, { path: 'router/firewall-y.yaml', delete: true }, { path: 'router/portforward-z.yaml', content: '' }])
    expect(stagedPolicies([p], repo()).map(({ proposal: _, ...s }) => s)).toEqual([
      { id: 'x', deleting: false, content: 'c' }, { id: 'y', deleting: true, content: '' },
    ])
    expect(stagedPolicies([p], repo({ forwardsPath: '' }))).toEqual([])
  })
  it.each([
    ['all there', repo(), firewall(), true], ['read-only', repo({ writable: false }), firewall(), false],
    ['no folder', repo({ forwardsPath: undefined }), firewall(), false], ['nothing to copy', repo(), firewall({ template: undefined }), false], ['no firewall', repo(), undefined, false],
  ])('canWritePolicies: %s', (_, r, fw, want) => expect(canWritePolicies(r, fw)).toBe(want))
  it.each([
    [{ zone: 'Servers' }, true, 'Servers'],
    [{ zone: 'Servers', ips: ['192.0.2.1', '192.0.2.2'], port: '22' }, true, 'Servers 192.0.2.1, 192.0.2.2 :22'],
    [{ zone: 'Servers', ips: ['192.0.2.1'], invertIPs: true, port: '22', invertPorts: true }, true, 'Servers not 192.0.2.1 :not 22'],
    [{ zone: 'Servers', port: '22' }, false, 'Servers'],
  ])('describeEndpoint(%j)', (e, withPort, want) => expect(describeEndpoint(e, withPort)).toBe(want))
})
