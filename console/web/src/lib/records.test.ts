import { describe, expect, it } from 'vitest'
import type { DNSRecord } from './api'
import { demoSnap } from '../test/api'
import { firewall, lb, network, zone } from '../test/fixtures'
import { chainDown, chainUp, classifyRecords, goesLabel, networkLabel, nodeNetwork, subnetParts } from './records'
import { columnOffsets, recName, recordColumns } from '../iso/PublicDNS'

const rec = (name: string, type: string, ...targets: string[]): DNSRecord => ({ name, type, targets, endpoint: 'external-dns/x', synced: true })
const traefik = lb('kube-system', 'traefik', '192.0.2.200')
const records = [
  rec('lab.example.com', 'A', '198.51.100.23'),
  rec('www.example.com', 'CNAME', 'lab.example.com'),
  rec('deep.example.com', 'CNAME', 'www.example.com'),
  rec('vault.example.com', 'A', '192.0.2.200'),
  rec('docs.example.com', 'CNAME', 'example.github.io'),
  rec('nas.example.com', 'A', '192.0.2.50'),
  rec('other.example.com', 'A', '203.0.113.9'),
  rec('txt.example.com', 'TXT', 'hello'),
  rec('loop-a.example.com', 'CNAME', 'loop-b.example.com'),
  rec('loop-b.example.com', 'CNAME', 'loop-a.example.com'),
]
const recs = classifyRecords(records, { wanIP: '198.51.100.23', lbs: [traefik], lanCIDRs: ['192.0.2.0/24'] })
const by = (name: string) => recs.find(x => x.r.name === name)!

describe('public DNS records', () => {
  it('where each goes: the internet, a gate, another record, or away', () => {
    expect(by('lab.example.com').goes).toEqual({ kind: 'wan' })
    expect(by('vault.example.com').goes).toMatchObject({ kind: 'gate', ip: '192.0.2.200', service: traefik })
    expect(by('www.example.com').goes).toEqual({ kind: 'record', to: 'lab.example.com' })
    expect(by('docs.example.com').goes).toEqual({ kind: 'away', to: 'example.github.io' })
    // a LAN address no Service has: away; a public one: taken for the internet's
    expect(by('nas.example.com').goes).toEqual({ kind: 'away', to: '192.0.2.50' })
    expect(by('other.example.com').goes).toEqual({ kind: 'wan' })
    expect(by('txt.example.com').goes).toEqual({ kind: 'none' })
  })
  it('without the router’s address, a public one is it; a private one is the LAN', () => {
    const r = classifyRecords([rec('a.example.com', 'A', '198.51.100.7'), rec('b.example.com', 'A', '10.42.0.9')], { lbs: [] })
    expect(r.map(x => x.goes.kind)).toEqual(['wan', 'away'])
  })
  it('CNAMEs end at the record they resolve to; a loop ends nowhere', () => {
    expect(by('deep.example.com').root).toBe('lab.example.com')
    expect(by('www.example.com').root).toBe('lab.example.com')
    expect(by('lab.example.com').root).toBe('lab.example.com')
    expect(by('loop-a.example.com').root).toBe('loop-a.example.com')
    expect(by('loop-b.example.com').root).toBe('loop-b.example.com')
  })
  it('chains: down to where a name ends, up from everything through it', () => {
    expect(chainDown(recs, 'deep.example.com').map(x => x.r.name)).toEqual(['deep.example.com', 'www.example.com', 'lab.example.com'])
    expect(chainUp(recs, 'lab.example.com').map(x => x.r.name).sort()).toEqual(['deep.example.com', 'lab.example.com', 'www.example.com'])
    expect(chainDown(recs, 'nothing.example.com')).toEqual([])
    expect(chainDown(recs, 'loop-a.example.com')).toHaveLength(2)
  })
  it('says where a record ends up', () => {
    expect(goesLabel(recs, by('deep.example.com'))).toBe('the router')
    expect(goesLabel(recs, by('vault.example.com'))).toBe('192.0.2.200')
    expect(goesLabel(recs, by('docs.example.com'))).toBe('example.github.io')
    expect(goesLabel(recs, by('txt.example.com'))).toBe('hello')
  })
  it('columns: a record CNAMEs end at, with them above it; the rest by where they go', () => {
    const cols = recordColumns(recs, 'example.com')
    const lab = cols.find(c => c.key === 'r:lab.example.com')!
    expect(lab.recs.map(x => x.r.name)).toEqual(['lab.example.com', 'www.example.com', 'deep.example.com'])
    expect(lab.to).toEqual({ kind: 'wan' })
    expect(cols.find(c => c.key === 'wan')!.recs.map(x => x.r.name)).toEqual(['other.example.com'])
    expect(cols.find(c => c.key === 'g:kube-system/traefik')!.recs.map(x => x.r.name)).toEqual(['vault.example.com'])
    expect(cols.find(c => c.key === 'away')!.recs.map(x => x.r.name).sort())
      .toEqual(['docs.example.com', 'loop-a.example.com', 'loop-b.example.com', 'nas.example.com', 'txt.example.com'])
    // every record, once
    expect(cols.flatMap(c => c.recs).length).toBe(recs.length)
    for (const c of cols) expect(c.w).toBeGreaterThan(0)
    // side by side; one centered on 0
    const off = columnOffsets(cols, 1)
    expect(off[1]).toBe(0)
    expect(off).toEqual([...off].sort((a, b) => a - b))
    expect(columnOffsets([])).toEqual([])
  })
  it('names without the cluster domain', () => {
    expect(recName('a.example.com', 'example.com')).toBe('a')
    expect(recName('example.com', 'example.com')).toBe('example.com')
    expect(recName('a.other.net', 'example.com')).toBe('a.other.net')
  })
})

describe('the nodes’ network', () => {
  it('the one most nodes are on, its VLAN and zone', () => {
    const n = nodeNetwork(demoSnap())!
    expect(n.net.name).toBe('Servers')
    expect(networkLabel(n)).toBe('Servers · VLAN 4 · Servers zone')
    expect(n.others).toBe(0)
  })
  it('a network in no custom zone is in Internal; nodes elsewhere are counted', () => {
    const s = demoSnap()
    s.router!.firewall = firewall({ zones: [zone('IoT', ['IoT'])], networks: [network('Lab', '192.0.2.1/25'), network('Rest', '192.0.2.129/25', { vlan: 9 })] })
    s.nodes = s.nodes!.map((n, i) => ({ ...n, ip: i === 0 ? '192.0.2.200' : '192.0.2.' + (10 + i) }))
    const n = nodeNetwork(s)!
    expect(networkLabel(n)).toBe('Lab · Internal zone')
    expect(n.others).toBe(1)
  })
  it('no firewall, or no node in a network it knows: none', () => {
    expect(nodeNetwork(demoSnap({ router: undefined }))).toBeUndefined()
    const s = demoSnap()
    s.router!.firewall = firewall({ networks: [network('Far', '203.0.113.1/25')] })
    expect(nodeNetwork(s)).toBeUndefined()
  })
  it('a subnet: its CIDR and the gateway', () => {
    expect(subnetParts('192.0.2.1/24')).toEqual({ cidr: '192.0.2.0/24', gateway: '192.0.2.1' })
    expect(subnetParts('192.0.2.0/24')).toEqual({ cidr: '192.0.2.0/24', gateway: undefined })
    expect(subnetParts('bogus')).toEqual({ cidr: 'bogus' })
    expect(subnetParts(undefined)).toBeUndefined()
  })
})
