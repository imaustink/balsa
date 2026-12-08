import { fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Node, NodeVPN, RemoteServer, Snapshot } from '../lib/api'
import { buildUnits, stagedApps } from '../lib/model'
import { inSubnet, laneState, remoteLanes, tunnelState, vpnTitle } from '../lib/vpn'
import { demoRepo, demoSnap } from '../test/api'
import { ClusterScene } from './ClusterScene'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;(SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 10
})
afterEach(() => vi.unstubAllGlobals())

const repo = demoRepo()
const wg = (o: Partial<NodeVPN> = {}): NodeVPN => ({
  kind: 'wireguard', name: 'home', address: '100.64.0.10/32', endpoint: 'vpn.example.com:51820',
  networks: ['192.0.2.0/24'], phase: 'Applied', from: 'MacWireGuard mac-system/mac-01', ...o,
})
const servers = (): RemoteServer[] => [
  { type: 'teleport', name: 'Teleport', subnet: '100.64.1.1/24', clients: [{ name: 'travel-router', ip: '100.64.1.6', uptime: 583, rxBytes: 55e6, txBytes: 264e6 }] },
  { type: 'wireguard', name: 'WireGuard', subnet: '100.64.0.1/24', port: 51820, clients: [
    { name: 'mac-01', ip: '100.64.0.10', uptime: 3600 }, { name: 'phone', ip: '100.64.0.12', uptime: 1260 },
  ] },
]
const mac = (base: Node, v: Partial<NodeVPN> = {}, node: Partial<Node> = {}): Node =>
  ({ ...base, name: 'mac-01', roles: null, ip: '100.64.0.10', os: 'macOS 15.6', upgrades: undefined, vpn: wg(v), ...node })
// The demo cluster, with or without the router's ways in, and a Mac away
// from home in through WireGuard.
function snap({ ways = true, v = {}, node = {}, withMac = true }: { ways?: boolean; v?: Partial<NodeVPN>; node?: Partial<Node>; withMac?: boolean } = {}): Snapshot {
  const s = demoSnap()
  if (withMac) s.nodes!.push(mac(s.nodes![0], v, node))
  s.network = { devices: [], wired: 0, wireless: 0, ...(s.network ?? {}), remoteAccess: ways ? servers() : undefined }
  return s
}
const scene = (s: Snapshot) =>
  render(<ClusterScene snap={s} units={buildUnits(s, repo.apps)} staged={stagedApps(repo.proposals, repo.apps, 'apps')} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)
const sized = () => { document.querySelector('.scene')!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect }
const shown = (sel: string) => [...document.querySelectorAll(`${sel}:not([visibility])`)].map(e => e.textContent)

describe('lib/vpn', () => {
  it('a tunnel is up once applied and the node answers; pending while skiff sets it up; down otherwise', () => {
    expect(tunnelState(wg(), true)).toBe('up')
    expect(tunnelState(wg({ phase: undefined }), true)).toBe('up') // an annotation: nothing says otherwise
    expect(tunnelState(wg(), false)).toBe('down')
    expect(tunnelState(wg({ phase: 'Pending' }), true)).toBe('pending')
    expect(tunnelState(wg({ phase: 'Failed' }), true)).toBe('down')
    expect(vpnTitle(wg())).toBe('WireGuard home')
    expect(vpnTitle(wg({ kind: 'tailscale', name: undefined }))).toBe('Tailscale')
  })
  it('subnets', () => {
    expect(inSubnet('192.0.2.10', '192.0.2.1/24')).toBe(true)
    expect(inSubnet('198.51.100.10', '192.0.2.1/24')).toBe(false)
    expect(inSubnet('100.64.0.10/32', '100.64.0.0/16')).toBe(true)
    expect(inSubnet(undefined, '203.0.113.0/24')).toBe(false)
    expect(inSubnet('203.0.113.1', 'nonsense')).toBe(false)
  })
  it('lanes: a node goes to the server holding its address and isn\'t also a client; a tunnel the router doesn\'t report gets its own', () => {
    const base = demoSnap().nodes![0]
    const l = remoteLanes(servers(), [mac(base), mac(base, { kind: 'tailscale', name: undefined, address: '100.100.1.2' }, { name: 'mac-02', ip: '100.100.1.2' })])
    expect(l.map(x => x.title)).toEqual(['Teleport', 'WireGuard', 'Tailscale'])
    expect(l[1].nodes.map(n => n.name)).toEqual(['mac-01'])
    expect(l[1].clients.map(c => c.name)).toEqual(['phone'])
    expect(l[2].server).toBeUndefined()
    expect(l.map(laneState)).toEqual(['up', 'up', 'up'])
    expect(laneState(remoteLanes([{ ...servers()[0], clients: [] }], [])[0])).toBe('idle')
  })
})

describe('the graph: from away', () => {
  it('no ways in and none away: no away plate, no tunnel', () => {
    scene(snap({ ways: false, withMac: false }))
    expect(document.querySelector('.vpn-plate')).toBeNull()
    expect(document.querySelector('.vpn-tunnel')).toBeNull()
  })
  it('the router\'s ways in, each a lane with a tunnel from the router; its clients in it; the Mac in WireGuard\'s', () => {
    scene(snap())
    const plate = document.querySelector('.vpn-plate')!
    expect(plate.textContent).toContain('FROM AWAY')
    expect(plate.textContent).toContain('2 ways in · 3 connected')
    expect(shown('.vpn-lane-head .plate-name')).toEqual(['TELEPORT', 'WIREGUARD · :51820'])
    expect(shown('.vpn-lane-head .plate-sub')).toEqual(['1 connected', '2 connected'])
    // the Mac stands as a server like the rest, not as a client too
    const names = shown('.node .chassis-front .node-name')
    expect(names.some(n => n?.includes('MAC-01'))).toBe(true)
    expect([...document.querySelectorAll('.remote-client')].map(e => e.getAttribute('data-ip'))).toEqual(['100.64.1.6', '100.64.0.12'])
    for (const k of ['teleport/Teleport', 'wireguard/WireGuard']) {
      const t = document.querySelector(`.vpn-tunnel[data-lane="${k}"]`)!
      expect(t.classList).toContain('t-up')
      expect(t.querySelector('.vpn-lock')).not.toBeNull()
      expect(document.querySelector(`.scene-motion .vpn-dots[data-lane="${k}"]`)).not.toBeNull()
    }
  })
  it('a way in with no one on it: faint, dashed, no dots', () => {
    const s = snap({ withMac: false })
    s.network!.remoteAccess![0].clients = []
    scene(s)
    expect(document.querySelector('.vpn-tunnel[data-lane="teleport/Teleport"]')!.classList).toContain('t-idle')
    expect(document.querySelector('.vpn-dots[data-lane="teleport/Teleport"]')).toBeNull()
    expect(shown('.vpn-lane-head .plate-sub')[0]).toBe('no one connected')
  })
  it('hover a tunnel: what it is, and who\'s on it', () => {
    scene(snap())
    sized()
    fireEvent.pointerEnter(document.querySelector('.vpn-tunnel[data-lane="wireguard/WireGuard"]')!, { clientX: 10, clientY: 10 })
    const tip = document.querySelector('.tooltip')!.textContent
    expect(tip).toContain('WIREGUARD')
    expect(tip).toContain('100.64.0.1/24')
    expect(tip).toContain('mac-01 (node)')
    expect(tip).toContain('phone100.64.0.12 · 21m')
    expect(tip).toContain('from MacWireGuard mac-system/mac-01')
    expect(document.querySelector('.vpn-tunnel[data-lane="wireguard/WireGuard"]')!.classList).toContain('lit')
  })
  it('hover a client: its address, how long, and its traffic', () => {
    scene(snap())
    sized()
    fireEvent.pointerEnter(document.querySelector('.remote-client[data-ip="100.64.1.6"]')!, { clientX: 10, clientY: 10 })
    const tip = document.querySelector('.tooltip')!.textContent
    expect(tip).toContain('travel-router')
    expect(tip).toContain('through Teleport')
    expect(tip).toContain('9m')
    expect(document.querySelector('.vpn-tunnel[data-lane="teleport/Teleport"]')!.classList).toContain('lit')
  })
  it('a node whose tunnel failed: its lane dashed red, no dots, and why in its tooltip', () => {
    scene(snap({ ways: false, v: { phase: 'Failed', message: 'wg-quick: no such interface' } }))
    const t = document.querySelector('.vpn-tunnel')!
    expect(t.getAttribute('data-lane')).toBe('node/WireGuard home')
    expect(t.classList).toContain('t-down')
    expect(document.querySelector('.vpn-dots')).toBeNull()
    sized()
    fireEvent.pointerEnter(t, { clientX: 10, clientY: 10 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('failed · wg-quick: no such interface')
  })
})
