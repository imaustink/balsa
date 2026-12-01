import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUnits, stagedApps } from '../lib/model'
import { demoRepo, demoSnap } from '../test/api'
import { ClusterScene, heightFor, podHeight } from './ClusterScene'
import { Beam, boxFaces, faceMatrix, IsoBox, IsoCylinder, IsoFloor, IsoLabel, IsoSlab, P, pts, T, trafficStyle } from './iso'
import { usePanZoom } from './usePanZoom'
import { pod } from '../test/fixtures'

describe('iso geometry', () => {
  it('projects x down-right, y down-left, z up', () => {
    expect(P(0, 0, 0)).toEqual([0, 0])
    const [x1, y1] = P(1, 0, 0), [x2, y2] = P(0, 1, 0), [x3, y3] = P(0, 0, 1)
    expect(x1).toBeGreaterThan(0); expect(y1).toBeGreaterThan(0)
    expect(x2).toBeLessThan(0); expect(y2).toBeGreaterThan(0)
    expect(x3).toBeCloseTo(0); expect(y3).toBe(-T)
    expect(pts([[1.234, 2], [3, 4.5678]])).toBe('1.2,2.0 3.0,4.6')
  })
  it('boxes have three faces and a hull; text lies on any face', () => {
    const f = boxFaces(0, 0, 0, 1, 1, 1)
    for (const k of ['top', 'left', 'right'] as const) expect(f[k].split(' ')).toHaveLength(4)
    expect(f.hull.split(' ')).toHaveLength(6)
    for (const face of ['left', 'right', 'top'] as const) expect(faceMatrix(face, 1, 2, 3, 2)).toMatch(/^matrix\(/)
  })
  it.each([
    [0.05, 'pulse'], [1, 'pulse'], [4, 'stream'], [40, 'stream busy'],
  ])('trafficStyle(%s rps): %s', (rps, cls) => {
    const t = trafficStyle(rps, 0.5)
    expect(t.className).toBe(`beam-dots ${cls}`)
    expect(t.style.strokeDasharray).toMatch(/^[\d.]+ [\d.]+$/)
    expect(parseFloat(String(t.style.animationDuration))).toBeGreaterThan(0)
    expect(String(t.style.animationDelay)).toMatch(/^-/)
  })
  it('more traffic: shorter gaps, capped', () => {
    const period = (r: number) => parseFloat(String(trafficStyle(r).style.animationDuration))
    expect(period(1)).toBeGreaterThan(period(4))
    expect(period(100)).toBe(period(1000)) // no more than 12 a second
  })
})

describe('iso shapes', () => {
  const svg = (el: React.ReactNode) => render(<svg>{el}</svg>).container
  it('IsoBox: solid with a glow; wire and holo outlines', () => {
    expect(svg(<IsoBox x={0} y={0} w={1} d={1} h={1} hue={10} glow />).querySelectorAll('polygon')).toHaveLength(4)
    expect(svg(<IsoBox x={0} y={0} w={1} d={1} h={1} hue={10} variant="holo" />).querySelector('polygon')!.getAttribute('stroke-dasharray')).toBe('3 3')
    expect(svg(<IsoBox x={0} y={0} w={1} d={1} h={1} hue={10} variant="wire"><circle /></IsoBox>).querySelector('circle')).not.toBeNull()
  })
  it('IsoSlab: a tile grid; active and dashed', () => {
    const c = svg(<IsoSlab x={0} y={0} w={4} d={3} h={0.5} hue={190} active dashed />)
    expect(c.querySelector('.slab.active')).not.toBeNull()
    expect(c.querySelectorAll('line')).toHaveLength(3 + 2)
  })
  it('IsoCylinder, IsoLabel, IsoFloor', () => {
    expect(svg(<IsoCylinder x={0} y={0} r={1} h={1} hue={262} variant="holo" />).querySelector('ellipse')).not.toBeNull()
    expect(svg(<IsoCylinder x={0} y={0} r={1} h={1} hue={262} />).querySelectorAll('path')).toHaveLength(3)
    const l = svg(<IsoLabel x={1} y={1} dx={5} anchor="start" className="c">hi</IsoLabel>).querySelector('text')!
    expect(l).toHaveAttribute('text-anchor', 'start')
    expect(l.textContent).toBe('hi')
    expect(svg(<IsoFloor x0={0} y0={0} x1={2} y1={3} />).querySelectorAll('line')).toHaveLength(3 + 4)
  })
  it('Beam: still when idle; flowing when active; requests along it', () => {
    const idle = svg(<Beam from={[0, 0, 0]} to={[1, 1, 1]} />)
    expect(idle.querySelector('.beam.active')).toBeNull()
    const busy = svg(<Beam from={[0, 0, 0]} to={[1, 1, 1]} active rps={5} id="b" />)
    expect(busy.querySelector('.beam-flow')).not.toBeNull()
    expect(busy.querySelector('.beam-dots')).not.toBeNull()
    expect(busy.querySelector('[data-id="b"]')).not.toBeNull()
  })
})

describe('pod heights', () => {
  it('log of memory, within bounds; per-node stubs; unknown memory', () => {
    expect(heightFor(8 << 20)).toBeCloseTo(0.38)
    expect(heightFor(64 * 2 ** 30)).toBe(2.3)
    expect(heightFor(256 << 20)).toBeGreaterThan(heightFor(32 << 20))
    expect(podHeight(pod({ perNode: true }))).toBe(0.14)
    expect(podHeight(pod({ memory: 0 }))).toBe(0.55)
    expect(podHeight(pod({ memory: -1, status: 'pending' }))).toBe(0.4)
  })
})

describe('usePanZoom', () => {
  let ro: (() => void) | undefined
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { ro = f } observe() {} disconnect() {} })
  })
  afterEach(() => vi.unstubAllGlobals())
  function setup(bounds = { minX: -100, minY: -50, maxX: 100, maxY: 50 }) {
    const el = document.createElement('div')
    Object.defineProperty(el, 'clientWidth', { value: 800 })
    Object.defineProperty(el, 'clientHeight', { value: 600 })
    el.getBoundingClientRect = () => ({ left: 10, top: 20, width: 800, height: 600 }) as DOMRect
    el.setPointerCapture = vi.fn()
    const h = renderHook(({ b }) => {
      const pz = usePanZoom(b, 40, w => ({ left: w > 500 ? 100 : 0, right: 0, top: 0, bottom: 0 }))
      if (!pz.ref.current) (pz.ref as { current: HTMLDivElement }).current = el
      return pz
    }, { initialProps: { b: bounds } })
    h.rerender({ b: { ...bounds } }) // the ref is set: fit
    h.rerender({ b: { ...bounds, maxX: 101 } })
    return { ...h, el }
  }
  const pe = (o: object) => ({ pointerType: 'mouse', pointerId: 1, button: 0, clientX: 0, clientY: 0, currentTarget: { setPointerCapture: vi.fn() }, ...o }) as unknown as React.PointerEvent

  it('fits the bounds into the space the HUD leaves', () => {
    const { result } = setup()
    const v = result.current.view
    expect(v.k).toBeGreaterThan(1)
    expect(v.k).toBeLessThanOrEqual(1.6)
    // centred in the space right of the 100px inset
    expect(v.x).toBeCloseTo(100 + 700 / 2 - 0.5 * v.k, 0)
  })
  it('drags to pan, past a small threshold; a tap isn’t a drag', () => {
    vi.useFakeTimers()
    const { result } = setup()
    const v0 = result.current.view
    act(() => result.current.handlers.onPointerDown(pe({ clientX: 100, clientY: 100 })))
    act(() => result.current.handlers.onPointerMove(pe({ clientX: 102, clientY: 101 })))
    expect(result.current.wasDrag()).toBe(false)
    act(() => result.current.handlers.onPointerMove(pe({ clientX: 150, clientY: 130 })))
    expect(result.current.wasDrag()).toBe(true)
    expect(result.current.view.x).toBeCloseTo(v0.x + 50)
    expect(result.current.view.y).toBeCloseTo(v0.y + 30)
    act(() => result.current.handlers.onPointerUp(pe({})))
    act(() => { vi.runAllTimers() })
    expect(result.current.wasDrag()).toBe(false)
    // a right button doesn't pan
    act(() => result.current.handlers.onPointerDown(pe({ button: 2 })))
    act(() => result.current.handlers.onPointerMove(pe({ clientX: 400 })))
    expect(result.current.view.x).toBeCloseTo(v0.x + 50)
    vi.useRealTimers()
  })
  it('zooms with the wheel around the cursor, and with buttons; reset fits again', () => {
    const { result, el } = setup()
    const k0 = result.current.view.k
    act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, clientX: 410, clientY: 320, cancelable: true })) })
    expect(result.current.view.k).toBeGreaterThan(k0)
    act(() => result.current.zoom(0.5))
    expect(result.current.view.k).toBeLessThan(k0)
    act(() => result.current.zoom(100))
    expect(result.current.view.k).toBe(3)
    // after the user moved, a resize doesn't refit
    const k = result.current.view.k
    act(() => ro?.())
    expect(result.current.view.k).toBe(k)
    act(() => result.current.reset())
    expect(result.current.view.k).toBeCloseTo(k0)
    act(() => ro?.())
    expect(result.current.view.k).toBeCloseTo(k0)
  })
  it('pinches with two fingers; the finger left behind pans', () => {
    vi.useFakeTimers()
    const { result } = setup()
    const k0 = result.current.view.k
    const t = (id: number, x: number, y: number) => pe({ pointerType: 'touch', pointerId: id, clientX: x, clientY: y })
    act(() => result.current.handlers.onPointerDown(t(1, 100, 100)))
    act(() => result.current.handlers.onPointerDown(t(2, 200, 100)))
    act(() => result.current.handlers.onPointerMove(t(2, 300, 100)))
    expect(result.current.view.k).toBeCloseTo(Math.min(3, k0 * 2))
    expect(result.current.wasDrag()).toBe(true)
    act(() => result.current.handlers.onPointerUp(t(2, 300, 100)))
    const x = result.current.view.x
    act(() => result.current.handlers.onPointerMove(t(1, 140, 100)))
    expect(result.current.view.x).toBeCloseTo(x + 40)
    act(() => result.current.handlers.onPointerUp(t(1, 140, 100)))
    act(() => { vi.runAllTimers() })
    vi.useRealTimers()
  })
})

describe('ClusterScene', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    // happy-dom has no SVG text metrics: say every text fits
    ;(SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 10
  })
  afterEach(() => vi.unstubAllGlobals())
  const snap = demoSnap()
  const repo = demoRepo()
  const units = buildUnits(snap, repo.apps)
  const staged = stagedApps(repo.proposals, repo.apps, 'apps')
  function show(o: Partial<Parameters<typeof ClusterScene>[0]> = {}) {
    const p = { onSelect: vi.fn(), onSelectStaged: vi.fn(), onSelectRouter: vi.fn() }
    const r = render(<ClusterScene snap={snap} units={units} staged={staged} focus={null} filter="all" {...p} {...o} />)
    return { ...p, ...r }
  }
  const text = () => document.querySelector('.scene')!.textContent!

  it('draws every node, every pod, the router with its forwards, the gates, and staged apps', () => {
    show()
    for (const n of snap.nodes!) expect(text()).toContain(n.name.toUpperCase())
    expect(document.querySelectorAll('[data-pod]').length).toBe(snap.pods!.filter(p => p.status !== 'completed').length)
    expect(text()).toContain('ROUTER · gateway')
    expect(text()).toContain(':2222→22 tcp ⟶ pi-01')
    expect(text()).toContain(':443 tcp ⟶ ingress')
    expect(text()).toContain('192.0.2.207') // blocky's gate
    expect(text()).toContain('internet · traefik-wan')
    expect(text()).toContain('STAGED · 1 PR')
    expect(text()).toContain('+ uptime')
    expect(text()).toContain('CORDONED') // pi-04
    expect(document.querySelectorAll('.alarm-mark').length).toBeGreaterThan(0) // the crashing dashboard
  })

  it('clicks: a pod selects its app; empty space clears; the router; a staged app; a load balancer’s gate', () => {
    const p = show()
    const mc = document.querySelector(`[data-pod*="minecraft"]`)!
    fireEvent.click(mc.querySelector('polygon')!)
    expect(p.onSelect).toHaveBeenLastCalledWith('minecraft')
    fireEvent.click(document.querySelector('.scene')!)
    expect(p.onSelect).toHaveBeenLastCalledWith(null)
    fireEvent.click(document.querySelector('.router-box')!)
    expect(p.onSelectRouter).toHaveBeenCalled()
    fireEvent.click(document.querySelector('.holo-app')!)
    expect(p.onSelectStaged).toHaveBeenCalledWith(expect.objectContaining({ name: 'uptime' }))
    const gate = [...document.querySelectorAll('.gate-hit')].find(g => g.textContent!.includes('192.0.2.210'))!
    fireEvent.click(gate)
    expect(p.onSelect).toHaveBeenLastCalledWith('minecraft')
    // an ingress gate doesn't select anything
    const n = p.onSelect.mock.calls.length
    fireEvent.click([...document.querySelectorAll('.gate-hit')].find(g => g.textContent!.includes('192.0.2.200'))!)
    expect(p.onSelect.mock.calls.length).toBe(n + 1) // only the scene's own click: null
    expect(p.onSelect).toHaveBeenLastCalledWith(null)
  })

  it('tooltips: a pod, the router, a gate, a staged app', () => {
    show()
    const scene = document.querySelector('.scene')!
    scene.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect
    const mc = document.querySelector(`[data-pod*="minecraft"] polygon`)!
    fireEvent.pointerMove(mc, { pointerType: 'mouse', clientX: 10, clientY: 10 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('minecraft')
    expect(document.querySelector('.tooltip')!.textContent).toContain('memory')
    fireEvent.pointerMove(scene, { pointerType: 'mouse' })
    expect(document.querySelector('.tooltip')).toBeNull()
    fireEvent.pointerEnter(document.querySelector('.router-box')!, { clientX: 1, clientY: 1 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('ROUTER · gateway')
    expect(document.querySelector('.tooltip')!.textContent).toContain('click to manage')
    fireEvent.pointerLeave(document.querySelector('.router-box')!)
    const gate = [...document.querySelectorAll('.gate-hit')]
    fireEvent.pointerEnter(gate.find(g => g.textContent!.includes('192.0.2.210'))!)
    expect(document.querySelector('.tooltip')!.textContent).toContain('LOAD BALANCER · 192.0.2.210')
    fireEvent.pointerEnter(gate.find(g => g.textContent!.includes('192.0.2.4'))!)
    expect(document.querySelector('.tooltip')!.textContent).toContain('the internet, by the router')
    fireEvent.pointerEnter(gate.find(g => g.textContent!.includes('192.0.2.200'))!)
    expect(document.querySelector('.tooltip')!.textContent).toContain('LAN-only')
    fireEvent.pointerEnter(document.querySelector('.holo-app')!)
    expect(document.querySelector('.tooltip')!.textContent).toContain('NEW · uptime')
    fireEvent.pointerLeave(document.querySelector('.holo-app')!)
    expect(document.querySelector('.tooltip')).toBeNull()
  })

  it('focus lights an app; the filter dims the others', () => {
    show({ focus: 'minecraft', filter: 'tenant' })
    expect(document.querySelector('[data-pod*="minecraft"]')).toHaveClass('lit')
    const platform = [...document.querySelectorAll('[data-pod]')].find(e => e.getAttribute('data-pod')!.includes('argocd'))!
    expect(platform).toHaveClass('dim')
  })

  it('zoom buttons don’t select anything', () => {
    const p = show()
    fireEvent.click(screen.getByTitle('Zoom in'))
    fireEvent.click(screen.getByTitle('Zoom out'))
    fireEvent.click(screen.getByTitle('Fit'))
    expect(p.onSelect).not.toHaveBeenCalled()
  })

  it('no router known; no staged changes; a router not ready; a pending pod and one without a node', () => {
    const s = demoSnap()
    s.router = undefined
    const p0 = s.pods!.find(x => x.namespace === 'whoami')!
    s.pods!.push({ ...p0, name: 'whoami-pending', status: 'pending', node: '' })
    const u = buildUnits(s, repo.apps)
    render(<ClusterScene snap={s} units={u} staged={[]} focus={null} filter="platform" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)
    expect(text()).toContain('port forwards not in git')
    expect(text()).not.toContain('STAGED')
    fireEvent.pointerEnter(document.querySelector('.router-box')!)
    expect(document.querySelector('.tooltip')!.textContent).toContain('port forwards unknown')
    fireEvent.click(document.querySelector('.router-box')!) // no handler: nothing
  })

  it('a router not ready, a forward off, one failing, and one outside the cluster', () => {
    const s = demoSnap()
    s.router!.ready = false
    s.router!.forwards[0] = { ...s.router!.forwards[0], enabled: false }
    s.router!.forwards[1] = { ...s.router!.forwards[1], ready: false }
    s.router!.forwards.push({ id: 'nas', name: 'NAS', protocol: 'tcp_udp', wanPort: '5000', forwardIP: '198.51.100.30', enabled: true, ready: true })
    render(<ClusterScene snap={s} units={buildUnits(s, repo.apps)} staged={staged} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)
    expect(document.querySelector('.fwd-label.off')).not.toBeNull()
    expect(document.querySelector('.fwd-label.warn')).not.toBeNull()
    expect(text()).toContain('198.51.100.30 · not in the cluster')
    expect(text()).toContain(':5000 tcp+udp')
    fireEvent.pointerEnter(document.querySelector('.router-box')!)
    expect(document.querySelector('.tooltip')!.textContent).toContain('NOT READY')
    expect(document.querySelector('.tooltip')!.textContent).toContain('(off)')
  })
})
