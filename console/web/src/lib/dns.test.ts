import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { ingress, lb, proposal, repo, snapshot } from '../test/fixtures'
import type { Answer } from './api'
import {
  applyDNSEdits, blockyAddress, byName, clusterHosts, coveringRecord, diffRecords, fmtLookup, ingressAddress, isPrivate,
  nameIssues, parseRecord, readBlocky, recordIssues, recordState, serverIssues, stagedDNS,
} from './dns'

const FILE = `# Blocky's config for this cluster.
config:
  conditional:
    mapping:
      lan: 192.0.2.1 # the router
      1.168.192.in-addr.arpa: 192.0.2.1
  customDNS:
    customTTL: 1h
    mapping:
      printer.lan: 192.0.2.31
      nas.lan: 192.0.2.30,2001:db8::30
      wiki.example.com: CNAME(nas.lan)
resources:
  limits: { memory: 256Mi }
`

describe('parseRecord', () => {
  it.each([
    ['192.0.2.1', { addrs: ['192.0.2.1'], other: [] }],
    ['192.0.2.1, 2001:db8::1', { addrs: ['192.0.2.1', '2001:db8::1'], other: [] }],
    ['CNAME(other.lan.)', { addrs: [], cname: 'other.lan', other: [] }],
    ['cname( a.b )', { addrs: [], cname: 'a.b', other: [] }],
    ['TXT(hello),192.0.2.1', { addrs: ['192.0.2.1'], other: ['TXT(hello)'] }],
    ['', { addrs: [], other: [] }],
  ])('%j', (value, want) => {
    expect(parseRecord('x', value)).toEqual({ name: 'x', value, ...want })
  })
})

describe('readBlocky', () => {
  it('reads records, forwarding, sorted by domain', () => {
    const v = readBlocky(FILE)
    expect(v.records.map(r => [r.name, r.value])).toEqual([
      ['wiki.example.com', 'CNAME(nas.lan)'], ['nas.lan', '192.0.2.30,2001:db8::30'], ['printer.lan', '192.0.2.31'],
    ])
    expect(v.records[0].cname).toBe('nas.lan')
    expect(v.conditional).toEqual([{ domain: '1.168.192.in-addr.arpa', servers: '192.0.2.1' }, { domain: 'lan', servers: '192.0.2.1' }])
    expect(v.upstreams).toBeUndefined()
    expect(v.blocking).toBeUndefined()
    expect(v.error).toBeUndefined()
  })
  it('reads upstreams and blocking', () => {
    const v = readBlocky(`config:
  upstreams:
    groups:
      default: [tcp-tls:1.1.1.1:853, 9.9.9.9]
      kids: [9.9.9.11]
  blocking:
    denylists:
      ads: [https://example.com/hosts]
      malware: [https://example.com/bad]
    clientGroupsBlock:
      default: [ads]
      kids: [ads, malware]
`)
    expect(v.upstreams).toEqual(['tcp-tls:1.1.1.1:853', '9.9.9.9', '9.9.9.11'])
    expect(v.blocking).toEqual({ lists: ['ads', 'malware'], groups: { default: ['ads'], kids: ['ads', 'malware'] } })
  })
  it.each([[undefined], [''], ['  \n'], ['# only a comment\n']])('an empty file (%j) has nothing', content => {
    expect(readBlocky(content)).toEqual({ records: [], conditional: [] })
  })
  it('a file that isn’t YAML: the error', () => {
    expect(readBlocky('config: [a\n').error).toBeTruthy()
  })
  it('odd shapes are ignored, not fatal', () => {
    const v = readBlocky('config: [1, 2]\n')
    expect(v).toEqual({ records: [], conditional: [] })
    expect(readBlocky('config:\n  customDNS:\n    mapping:\n      a.lan: ~\n').records[0].value).toBe('')
  })
})

describe('applyDNSEdits', () => {
  it('no edits: the same file', () => {
    expect(applyDNSEdits(FILE, [])).toBe(FILE)
  })
  it('adds a record and keeps comments and other keys', () => {
    const out = applyDNSEdits(FILE, [{ kind: 'record', name: 'grafana.example.com', value: '192.0.2.200' }])
    expect(out).toContain("# Blocky's config for this cluster.")
    expect(out).toContain('lan: 192.0.2.1 # the router')
    expect(out).toContain('customTTL: 1h')
    expect(out).toContain('limits: { memory: 256Mi }')
    expect(parse(out).config.customDNS.mapping['grafana.example.com']).toBe('192.0.2.200')
    // nothing else changes
    expect(out.split('\n').filter(l => !FILE.split('\n').includes(l))).toEqual(['      grafana.example.com: 192.0.2.200'])
  })
  it('changes and removes records and forwarding', () => {
    const out = applyDNSEdits(FILE, [
      { kind: 'record', name: 'nas.lan', value: '192.0.2.40' },
      { kind: 'record', name: 'printer.lan', value: null },
      { kind: 'forward', domain: 'lan', servers: '192.0.2.2,192.0.2.3' },
      { kind: 'forward', domain: '1.168.192.in-addr.arpa', servers: null },
    ])
    const v = readBlocky(out)
    expect(v.records.map(r => [r.name, r.value])).toEqual([['wiki.example.com', 'CNAME(nas.lan)'], ['nas.lan', '192.0.2.40']])
    expect(v.conditional).toEqual([{ domain: 'lan', servers: '192.0.2.2,192.0.2.3' }])
  })
  it('leaves no empty maps behind, but keeps maps with other keys', () => {
    const out = applyDNSEdits(FILE, ['printer.lan', 'nas.lan', 'wiki.example.com'].map(name => ({ kind: 'record' as const, name, value: null })))
    const o = parse(out)
    expect(o.config.customDNS).toEqual({ customTTL: '1h' })
    const bare = applyDNSEdits('config:\n  customDNS:\n    mapping:\n      a.lan: 192.0.2.1\n', [{ kind: 'record', name: 'a.lan', value: null }])
    expect(bare).toBe('')
  })
  it('removing what isn’t there changes nothing', () => {
    expect(parse(applyDNSEdits(FILE, [{ kind: 'record', name: 'nope.lan', value: null }]))).toEqual(parse(FILE))
  })
  it.each([[undefined], [''], ['- not\n- a map\n']])('starts a new file (%j) with a header', base => {
    const out = applyDNSEdits(base, [{ kind: 'record', name: 'nas.lan', value: '192.0.2.30' }])
    expect(out).toMatch(/^# Blocky's config for this cluster/)
    expect(parse(out)).toEqual({ config: { customDNS: { mapping: { 'nas.lan': '192.0.2.30' } } } })
  })
  it('round trips through readBlocky', () => {
    const out = applyDNSEdits('', [{ kind: 'forward', domain: 'home.arpa', servers: '192.0.2.1' }, { kind: 'record', name: 'x.home.arpa', value: 'CNAME(y.home.arpa)' }])
    const v = readBlocky(out)
    expect(v.conditional).toEqual([{ domain: 'home.arpa', servers: '192.0.2.1' }])
    expect(v.records[0]).toMatchObject({ name: 'x.home.arpa', cname: 'y.home.arpa' })
  })
})

describe('coveringRecord', () => {
  const rs = ['example.com', 'wiki.example.com', 'lan'].map(n => parseRecord(n, '192.0.2.1'))
  it.each([
    ['wiki.example.com', 'wiki.example.com'], ['a.wiki.example.com', 'wiki.example.com'], ['grafana.example.com', 'example.com'],
    ['example.com', 'example.com'], ['nas.lan', 'lan'], ['notexample.com', undefined], ['other.org', undefined],
  ])('%s is covered by %s', (name, want) => expect(coveringRecord(rs, name)?.name).toBe(want))
})

describe('issues', () => {
  it.each([
    ['nas.lan', []], ['a', []], ['_dmarc.example.com', []], ['', ['A name is needed']],
    ['Nas.lan', ['Nas.lan: lowercase letters, digits, dashes and dots']], ['a..b', 1], ['-a.lan', 1], ['a'.repeat(254), 1], [`${'a'.repeat(64)}.lan`, 1],
  ])('nameIssues(%j)', (name, want) => {
    const got = nameIssues(name as string)
    if (typeof want === 'number') expect(got).toHaveLength(want)
    else expect(got).toEqual(want)
  })
  it.each([
    ['192.0.2.1', 0], ['192.0.2.1,2001:db8::1', 0], ['CNAME(a.lan)', 0], ['TXT(v=spf1)', 0],
    ['', 'An address'], ['CNAME(a.lan),192.0.2.1', 'stands alone'], ['CNAME(Bad Name)', 'not a name'], ['nas', 'not an IPv4'],
  ])('recordIssues(%j)', (value, want) => {
    const got = recordIssues(value as string)
    if (want === 0) expect(got).toEqual([])
    else expect(got.join()).toContain(want)
  })
  it.each([
    ['192.0.2.1', 0], ['192.0.2.1, 192.0.2.2', 0], ['tcp-tls:1.1.1.1:853', 0], ['https://dns.example/dns-query', 0], ['[2001:db8::1]:53', 0], ['tcp-tls:9.9.9.9:853#dns.quad9.net', 0],
    ['', 'At least one'], [' , ', 'At least one'], ['bad server!', 'not a resolver'],
  ])('serverIssues(%j)', (s, want) => {
    const got = serverIssues(s as string)
    if (want === 0) expect(got).toEqual([])
    else expect(got.join()).toContain(want)
  })
})

describe('recordState', () => {
  const ans = (lan: Answer['lan']): Answer => ({ name: 'x', lan })
  it.each([
    ['live', parseRecord('x', '192.0.2.1'), ans({ addrs: ['192.0.2.1', '192.0.2.9'] }), 'live'],
    ['not yet', parseRecord('x', '192.0.2.1'), ans({ addrs: ['198.51.100.1'] }), 'pending'],
    ['nx', parseRecord('x', '192.0.2.1'), ans({ nx: true }), 'pending'],
    ['no answer yet', parseRecord('x', '192.0.2.1'), undefined, 'unknown'],
    ['Blocky unreachable', parseRecord('x', '192.0.2.1'), ans({ error: 'timeout' }), 'unknown'],
    ['cname live', parseRecord('x', 'CNAME(Nas.lan)'), ans({ cname: 'nas.lan', addrs: ['192.0.2.30'] }), 'live'],
    ['cname not yet', parseRecord('x', 'CNAME(nas.lan)'), ans({ addrs: ['192.0.2.30'] }), 'pending'],
    ['IPv6 only: can’t tell', parseRecord('x', '2001:db8::1'), ans({ addrs: ['2001:db8::1'] }), 'unknown'],
  ])('%s', (_, r, a, want) => expect(recordState(r, a)).toBe(want))
})

describe('stagedDNS and diffRecords', () => {
  it('finds proposals that change the DNS file', () => {
    const p1 = proposal(1, [{ path: 'balsa/blocky/values.yaml', content: 'config: {}' }])
    const p2 = proposal(2, [{ path: 'apps/x.yaml', content: '' }])
    expect(stagedDNS([p1, p2], repo()).map(s => [s.proposal.number, s.content])).toEqual([[1, 'config: {}']])
    expect(stagedDNS([p1], repo({ dnsFile: undefined }))).toEqual([])
  })
  it('diffs records: added, changed, removed', () => {
    const before = readBlocky(FILE)
    const after = readBlocky(applyDNSEdits(FILE, [
      { kind: 'record', name: 'new.lan', value: '192.0.2.9' },
      { kind: 'record', name: 'nas.lan', value: '192.0.2.40' },
      { kind: 'record', name: 'printer.lan', value: null },
    ]))
    expect(diffRecords(before, after)).toEqual([
      { name: 'nas.lan', was: '192.0.2.30,2001:db8::30', now: '192.0.2.40' },
      { name: 'new.lan', was: undefined, now: '192.0.2.9' },
      { name: 'printer.lan', was: '192.0.2.31' },
    ])
    expect(diffRecords(before, before)).toEqual([])
  })
})

describe('helpers', () => {
  it('byName sorts by domain, then label', () => {
    expect(['b.lan', 'a.example.com', 'lan', 'example.com', 'a.lan'].sort(byName)).toEqual(['example.com', 'a.example.com', 'lan', 'a.lan', 'b.lan'])
  })
  it.each([
    ['10.1.2.3', true], ['192.168.4.1', true], ['172.16.0.1', true], ['172.31.255.1', true], ['172.32.0.1', false], // check-public: ok (private addresses are what this tests)
    ['100.64.0.1', true], ['100.127.0.1', true], ['100.128.0.1', false], ['fd00::1', true], ['FC00::1', true],
    ['8.8.8.8', false], ['192.0.2.1', false], ['2001:db8::1', false],
  ])('isPrivate(%s) = %s', (ip, want) => expect(isPrivate(ip)).toBe(want))
  it.each([
    [undefined, '—'], [{ error: 'timeout' }, 'no answer'], [{ nx: true }, 'no such name'],
    [{ addrs: ['192.0.2.1', '192.0.2.2'] }, '192.0.2.1 192.0.2.2'], [{ cname: 'b.lan', addrs: ['192.0.2.1'] }, '→ b.lan 192.0.2.1'], [{}, ''],
  ])('fmtLookup(%j) = %j', (l, want) => expect(fmtLookup(l)).toBe(want))

  it('finds Blocky’s and the ingress’s LAN addresses', () => {
    const s = snapshot({ services: [lb('blocky-system', 'blocky-lb', '192.0.2.53'), lb('kube-system', 'traefik-wan', '192.0.2.4'), lb('kube-system', 'traefik', '192.0.2.200')] })
    expect(blockyAddress(s)).toBe('192.0.2.53')
    expect(ingressAddress(s)).toBe('192.0.2.200')
    expect(ingressAddress(snapshot({ services: [lb('kube-system', 'traefik-lan', '192.0.2.5')] }))).toBe('192.0.2.5')
    expect(ingressAddress(snapshot())).toBeUndefined()
    expect(blockyAddress(snapshot({ services: null }))).toBeUndefined()
  })
  it('lists the cluster’s hostnames once each, sorted, without wildcards', () => {
    const s = snapshot({
      ingresses: [
        ingress('grafana', ['grafana.example.com']),
        ingress('vault', ['vault.example.com', '*.example.com'], { lan: true }),
        ingress('grafana2', ['grafana.example.com'], { lan: true }),
        ingress('empty', [], {}),
        { ...ingress('nohosts', []), hosts: null },
      ],
    })
    expect(clusterHosts(s)).toEqual([
      { host: 'grafana.example.com', lan: false, ns: 'grafana' },
      { host: 'vault.example.com', lan: true, ns: 'vault' },
    ])
  })
})
