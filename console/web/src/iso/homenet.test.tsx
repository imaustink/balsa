import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Node, NodeLAN, NodeVPN, Snapshot } from '../lib/api'
import { buildUnits, stagedApps } from '../lib/model'
import { nodeNetwork, nodesElsewhere } from '../lib/records'
import { homeIP, isAway, lanPlace } from '../lib/vpn'
import { demoRepo, demoSnap } from '../test/api'
import { ClusterScene } from './ClusterScene'
import { homeNodeLine } from './HomeNet'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;(SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 10
})
afterEach(() => vi.unstubAllGlobals())

const repo = demoRepo()
const wg: NodeVPN = { kind: 'wireguard', name: 'home', address: '100.64.0.10/32', phase: 'Applied', from: 'MacWireGuard mac-system/mac-01' }
const wifi: NodeLAN = { ip: '198.51.100.42', mac: '00:00:5e:00:53:a2', device: 'Hallway AP', wired: false, essid: 'home' }
const mac = (base: Node, o: Partial<Node>): Node =>
  ({ ...base, name: 'mac-01', roles: null, ip: '100.64.0.10', os: 'macOS 26.1', upgrades: undefined, vpn: wg, ...o })
// The demo cluster (its nodes on Servers, 192.0.2.0/24), and a Mac.
function snap(o: Partial<Node>): Snapshot {
  const s = demoSnap()
  s.nodes!.push(mac(s.nodes![0], o))
  return s
}
const scene = (s: Snapshot) =>
  render(<ClusterScene snap={s} units={buildUnits(s, repo.apps)} staged={stagedApps(repo.proposals, repo.apps, 'apps')} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)

describe('where a node is', () => {
  it('a tunnelled node the router sees is at home, at the address it sees; one it doesn\'t is away', () => {
    const base = demoSnap().nodes![0]
    expect(isAway(mac(base, {}))).toBe(true)
    expect(homeIP(mac(base, {}))).toBeUndefined()
    expect(isAway(mac(base, { lan: wifi }))).toBe(false)
    expect(homeIP(mac(base, { lan: wifi }))).toBe('198.51.100.42')
    expect(homeIP(base)).toBe(base.ip)
    expect(lanPlace(wifi)).toBe('Hallway AP, Wi-Fi home')
    expect(lanPlace({ mac: 'x', device: 'Rack switch', wired: true, port: 4, portName: 'Port 4' })).toBe('Rack switch port 4')
    expect(lanPlace({ mac: 'x', device: 'Rack switch', wired: true, port: 4, portName: 'kube0' })).toBe('Rack switch port 4 (kube0)')
    expect(homeNodeLine(mac(base, { lan: wifi }))).toBe('mac-01 · Hallway AP, Wi-Fi home · WireGuard up too')
  })

  it('nodes on other networks than the cluster\'s, by network; away and unknown ones aren\'t', () => {
    const base = demoSnap().nodes![0]
    const s = demoSnap()
    s.nodes!.push(
      mac(base, { lan: wifi }), // at home on Default, tunnel up
      mac(base, { name: 'mac-02', vpn: undefined, ip: '203.0.113.20' }), // on IoT, no tunnel
      mac(base, { name: 'mac-03' }), // away
      mac(base, { name: 'mac-04', vpn: undefined, ip: '100.64.9.9' }), // on no network the firewall knows
    )
    const net = nodeNetwork(s)!
    expect(net.net.name).toBe('Servers')
    expect(net.others).toBe(3) // mac-01, mac-02 and mac-04 at home off it; mac-03 away isn't counted
    const e = nodesElsewhere(s, net.net)
    expect(e.map(x => [x.net.name, x.nodes.map(n => n.name)])).toEqual([['Default', ['mac-01']], ['IoT', ['mac-02']]])
    expect(nodesElsewhere(s, undefined)).toEqual([])
  })

  it('draws a plate for each other network, with its nodes; the away plate keeps only those away', () => {
    scene(snap({ lan: wifi }))
    const plate = document.querySelector('.home-net[data-network="Default"]')!
    expect(plate).not.toBeNull()
    expect(plate.textContent).toContain('198.51.100.0/24 · 1 node here')
    expect(plate.textContent).toContain('mac-01 · Hallway AP, Wi-Fi home · WireGuard up too')
    expect([...document.querySelectorAll('.node-name')].map(e => e.textContent)).toContain('MAC-01')
    expect(document.querySelector('.vpn-plate')).toBeNull() // no one away, no way in reported
  })

  it('without the router seeing it, the Mac stays away and no home plate is drawn', () => {
    scene(snap({}))
    expect(document.querySelector('.home-net')).toBeNull()
    expect(document.querySelector('.vpn-plate')).not.toBeNull()
  })
})
