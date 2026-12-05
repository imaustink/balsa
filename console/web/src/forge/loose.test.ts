import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { demoRepo, demoSnap } from '../test/api'
import { flowOfLoose, placeAll } from './flow'
import { canWriteDNS, canWriteRules, looseChanges, looseDest, looseIssues, looseNode, newLoose, replaces, ruleOn, withForwardID, withPolicyID, type Loose } from './loose'

const snap = demoSnap()
const repo = demoRepo()
const fwd = (d: Partial<Extract<Loose, { kind: 'forward' }>['d']>): Loose => {
  const l = newLoose('forward') as Extract<Loose, { kind: 'forward' }>
  return withForwardID({ ...l, d: { ...l.d, ...d } })
}
const rec = (name: string, value: string): Loose => ({ ...(newLoose('dns') as Extract<Loose, { kind: 'dns' }>), name, value })

describe('loose: components on their own', () => {
  it('a forward to an address outside the cluster', () => {
    const l = fwd({ name: 'NAS', wanPort: '5001', forwardIP: '192.0.2.50' })
    expect(l.kind === 'forward' && l.d.id).toBe('nas-5001')
    expect(looseNode(l)).toMatchObject({ kind: 'forward', title: 'WAN :5001', lines: ['→ 192.0.2.50:5001/tcp'] })
    expect(looseDest(l, snap)).toEqual({ title: '192.0.2.50:5001', line: 'outside the cluster' })
    expect(looseIssues([l], snap).get(l.key)).toEqual([])
  })
  it('a forward to something the console knows says what it is', () => {
    expect(looseDest(fwd({ wanPort: '8080', forwardIP: '192.0.2.210' }), snap).line).toBe('minecraft/minecraft-lb')
    expect(looseDest(rec('x.example.com', '192.0.2.200'), snap).line).toBe('the ingress')
    expect(looseDest(rec('x.example.com', 'CNAME(y.example.com)'), snap)).toEqual({ title: 'y.example.com', line: 'another name' })
  })
  it('a WAN port the router uses already, or two on the grid at once, is an issue', () => {
    const a = fwd({ wanPort: '443', forwardIP: '192.0.2.50' })
    expect(looseIssues([a], snap).get(a.key)!.join()).toMatch(/WAN :443 tcp is taken/)
    const b = fwd({ wanPort: '7000', forwardIP: '192.0.2.50' }), c = fwd({ wanPort: '7000', forwardIP: '192.0.2.51', name: 'other' })
    expect(looseIssues([b, c], snap).get(c.key)!.join()).toMatch(/is taken/)
  })
  it('a record: a name and an answer; the same name twice is an issue', () => {
    const a = rec('nas.example.com', '192.0.2.50'), b = rec('nas.example.com', '192.0.2.51')
    expect(looseIssues([a], snap).get(a.key)).toEqual([])
    expect(looseIssues([a, b], snap).get(b.key)).toContain('nas.example.com is on the grid twice')
    expect(looseIssues([rec('', '')], snap).values().next().value).toEqual(['A name is needed', 'An address, or CNAME(name)'])
  })
  it('stages a forward file each, and one change to Blocky for every record', () => {
    expect(canWriteDNS(snap, repo)).toBe(true)
    expect(canWriteDNS(snap, { ...repo, dns: undefined })).toBe(false)
    const out = looseChanges([fwd({ name: 'NAS', wanPort: '5001', forwardIP: '192.0.2.50' }), rec('nas.example.com', '192.0.2.50'), rec('cam.example.com', '192.0.2.51')], snap, repo)
    expect(out.changes.map(c => c.path)).toEqual(['router/forwards/portforward-nas-5001.yaml', 'balsa/blocky/values.yaml'])
    expect(parse(out.changes[0].content!).spec).toMatchObject({ wanPort: '5001', forwardIP: '192.0.2.50', name: 'NAS' })
    const blocky = parse(out.changes[1].content!)
    expect(blocky.config.customDNS.mapping).toMatchObject({ 'nas.example.com': '192.0.2.50', 'cam.example.com': '192.0.2.51' })
    // the file's other settings stay
    expect(blocky.config.conditional.mapping.lan).toBe('198.51.100.1')
    expect(out.changes[1].before).toBe(repo.dns!.content)
    expect(out.lines).toEqual([
      '- Router port forward: WAN :5001/tcp to 192.0.2.50:5001',
      '- DNS record: nas.example.com → 192.0.2.50',
      '- DNS record: cam.example.com → 192.0.2.51',
    ])
  })
  it('a record Blocky has already: replaced, and said so', () => {
    const name = Object.keys(parse(repo.dns!.content).config.customDNS.mapping)[0]
    const l = rec(name, '192.0.2.99')
    expect(replaces(l, repo)).toBeDefined()
    expect(looseChanges([l], snap, repo).lines[0]).toMatch(/\(was .+\)$/)
  })
  it('drawn under the app, in the same columns: internet → forward → where it goes', () => {
    const l = fwd({ wanPort: '5001', forwardIP: '192.0.2.50' })
    const fl = flowOfLoose(looseNode(l), looseDest(l, snap))
    expect(fl.edges.map(e => `${e.from}>${e.to}`)).toEqual([`loose:${l.key}:zone>loose:${l.key}`, `loose:${l.key}>loose:${l.key}:dest`])
    const app = { nodes: [{ id: 'app', col: 4 }, { id: 'x', col: 5 }], edges: [] }
    const p = placeAll([app, fl], { w: 200, zoneW: 120, h: 70, zoneH: 50, gx: 60, gy: 16 })
    expect(p.cols.map(c => c.col)).toEqual([0, 1, 4, 5])
    const box = (id: string) => p.boxes.get(id)!
    expect(box(`loose:${l.key}:dest`).x).toBe(box('app').x)
    expect(box(`loose:${l.key}`).y).toBeGreaterThan(box('app').y + 70)
  })

  describe('firewall rules', () => {
    const fw = snap.router!.firewall!
    it('on a load balancer: an allow from a zone to its address and ports', () => {
      const l = ruleOn('lb', 'minecraft', '192.0.2.210', [{ port: 25565, protocol: 'TCP' }, { port: 19132, protocol: 'UDP' }], 'IoT', fw)
      expect(l).toMatchObject({ kind: 'policy', on: 'lb', d: { action: 'ALLOW', protocol: 'tcp_udp', name: 'IoT to minecraft', id: 'iot-to-minecraft', src: { zone: 'IoT', ips: '' }, dst: { zone: 'Servers', ips: '192.0.2.210', port: '25565,19132' } } })
      expect(looseNode(l)).toMatchObject({ kind: 'policy', title: 'Allow IoT', lines: ['tcp+udp :25565,19132'] })
      expect(looseDest(l, snap)).toEqual({ title: '192.0.2.210', line: 'Servers zone · minecraft/minecraft-lb' })
      expect(looseIssues([l], snap).get(l.key)).toEqual([])
    })
    it('on its own: a block of a whole zone, its name following what it says', () => {
      const l = newLoose('policy') as Extract<Loose, { kind: 'policy' }>
      const b = withPolicyID({ ...l, d: { ...l.d, action: 'BLOCK', protocol: 'all', src: { zone: 'Hotspot', ips: '' }, dst: { zone: 'Servers', ips: '', port: '' } } })
      expect(b.d.id).toBe('hotspot-to-servers')
      expect(looseNode(b).title).toBe('Block Hotspot')
      expect(looseDest(b, snap)).toEqual({ title: 'all of Servers', line: 'Servers zone' })
      const fl = flowOfLoose(looseNode(b), looseDest(b, snap), { label: 'Hotspot', block: true })
      expect(fl.edges.map(e => e.kind)).toEqual(['traffic', 'blocked'])
      expect(fl.nodes.find(n => n.zone)).toMatchObject({ label: 'Hotspot' })
    })
    it('two rules by one name is an issue', () => {
      const a = ruleOn('lb', 'x', '192.0.2.210', [{ port: 1, protocol: 'tcp' }], 'IoT', fw)
      const b = ruleOn('website', 'x', '192.0.2.200', [{ port: 443, protocol: 'tcp' }], 'IoT', fw)
      expect(looseIssues([a, b], snap).get(b.key)).toContain('iot-to-x: two rules by that name')
    })
    it('stages a policy file next to the forwards', () => {
      expect(canWriteRules(snap)).toBe(true)
      const l = ruleOn('website', 'wiki', '192.0.2.200', [{ port: 443, protocol: 'tcp' }], 'IoT', fw)
      const out = looseChanges([l], snap, repo)
      expect(out.changes.map(c => c.path)).toEqual(['router/forwards/firewall-iot-to-wiki.yaml'])
      expect(parse(out.changes[0].content!).spec).toMatchObject({ action: 'ALLOW', source: { zone: 'IoT' }, destination: { zone: 'Servers', ips: ['192.0.2.200'], port: '443' } })
      expect(out.lines).toEqual(['- Firewall policy: allow tcp from IoT to 192.0.2.200 :443'])
    })
  })
})
