import { fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Node, NodeVPN, Snapshot } from '../lib/api'
import { buildUnits, stagedApps } from '../lib/model'
import { tunnelState, vpnTitle } from '../lib/vpn'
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
// The demo cluster, and a Mac away from home in through WireGuard.
function withMac(v: Partial<NodeVPN> = {}, node: Partial<Node> = {}): Snapshot {
  const s = demoSnap()
  const base = s.nodes![0]
  s.nodes!.push({ ...base, name: 'mac-01', roles: null, ip: '100.64.0.10', os: 'macOS 15.6', upgrades: undefined, vpn: wg(v), ...node })
  return s
}
const scene = (snap: Snapshot) =>
  render(<ClusterScene snap={snap} units={buildUnits(snap, repo.apps)} staged={stagedApps(repo.proposals, repo.apps, 'apps')} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)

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
})

describe('the graph: nodes in through a VPN', () => {
  it('none away: no away plate, no tunnel', () => {
    scene(demoSnap())
    expect(document.querySelector('.vpn-plate')).toBeNull()
    expect(document.querySelector('.vpn-tunnel')).toBeNull()
  })
  it('a Mac away: off the network\'s plate, on its own, a tunnel to it from the router', () => {
    scene(withMac())
    const plate = document.querySelector('.vpn-plate')!
    expect(plate.textContent).toContain('AWAY · WIREGUARD HOME')
    expect(plate.textContent).toContain('100.64.0.10/32 · dials vpn.example.com:51820')
    // the Mac is drawn as a server like the rest
    const names = [...document.querySelectorAll('.node .chassis-front .node-name:not([visibility])')].map(e => e.lastChild!.textContent)
    expect(names).toContain('MAC-01')
    const t = document.querySelector('.vpn-tunnel[data-node="mac-01"]')!
    expect(t.classList).toContain('t-up')
    expect(t.querySelector('.vpn-lock')).not.toBeNull()
    // requests along it, in the motion layer
    expect(document.querySelector('.scene-motion .vpn-dots[data-node="mac-01"]')).not.toBeNull()
  })
  it('hover: what the tunnel is, where it goes, and how it is', () => {
    scene(withMac())
    document.querySelector('.scene')!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect
    const t = document.querySelector('.vpn-tunnel')!
    fireEvent.pointerEnter(t, { clientX: 10, clientY: 10 })
    const tip = document.querySelector('.tooltip')!
    expect(tip.textContent).toContain('WIREGUARD · home')
    expect(tip.textContent).toContain('mac-01 comes in through it')
    expect(tip.textContent).toContain('vpn.example.com:51820')
    expect(tip.textContent).toContain('192.0.2.0/24')
    expect(tip.textContent).toContain('from MacWireGuard mac-system/mac-01')
    expect(document.querySelector('.vpn-tunnel')!.classList).toContain('lit')
  })
  it('a tunnel that failed: dashed red, no dots, and why in its tooltip', () => {
    scene(withMac({ phase: 'Failed', message: 'wg-quick: no such interface' }))
    expect(document.querySelector('.vpn-tunnel')!.classList).toContain('t-down')
    expect(document.querySelector('.vpn-dots')).toBeNull()
    document.querySelector('.scene')!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect
    fireEvent.pointerEnter(document.querySelector('.vpn-tunnel')!, { clientX: 10, clientY: 10 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('failed · wg-quick: no such interface')
  })
  it('two away: one plate, a tunnel each', () => {
    const s = withMac()
    s.nodes!.push({ ...s.nodes!.at(-1)!, name: 'mac-02', vpn: wg({ address: '100.64.0.11/32' }) })
    scene(s)
    expect(document.querySelectorAll('.vpn-plate')).toHaveLength(1)
    expect(document.querySelector('.vpn-plate')!.textContent).toContain('2 nodes in through a VPN')
    expect(document.querySelectorAll('.vpn-tunnel')).toHaveLength(2)
  })
})
