import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUnits, stagedApps } from '../lib/model'
import { demoRepo, demoSnap } from '../test/api'
import { ClusterScene, heightFor, layoutSites, mainContainer, podHeight, siteName, volumeHeight } from './ClusterScene'
import { Beam, boxFaces, faceMatrix, IsoBox, IsoCylinder, IsoFloor, IsoLabel, IsoSlab, P, pts, T, trafficStyle, wirePath } from './iso'
import { SETTLE_MS, usePanZoom } from './usePanZoom'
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

describe('wires', () => {
  const corners = (d: string) => d.split(' ').map(s => s.slice(1).split(',').map(Number))
  it('along the floor: down, along the first axis, across, up', () => {
    // from a point 1 up to a point 2 up: down, along y, along x, up
    expect(corners(wirePath([0, 0, 1], [3, 2, 2], 'y'))).toEqual([P(0, 0, 1), P(0, 0, 0), P(0, 2, 0), P(3, 2, 0), P(3, 2, 2)].map(p => p.map(v => +v.toFixed(1))))
  })
  it('a lane: turns across there', () => {
    expect(corners(wirePath([0, 0, 0], [3, 4, 0], 'y', 0, 1))).toEqual([P(0, 0), P(0, 1), P(3, 1), P(3, 4)].map(p => p.map(v => +v.toFixed(1))))
  })
  it('a wire beam: no end dot until it lights', () => {
    const svg = (el: React.ReactNode) => render(<svg>{el}</svg>).container
    expect(svg(<Beam from={[0, 0, 0]} to={[2, 2, 0]} wire="x" />).querySelector('circle')).toBeNull()
    expect(svg(<Beam from={[0, 0, 0]} to={[2, 2, 0]} wire="x" active />).querySelector('circle')).not.toBeNull()
  })
})

describe('sites', () => {
  it('are named without the cluster domain', () => {
    expect(siteName('recipes.example.com', 'example.com')).toBe('recipes')
    expect(siteName('b.other.net', 'example.com')).toBe('b.other.net')
    expect(siteName('example.com.evil.io', 'example.com')).toBe('example.com.evil.io')
    expect(siteName('site.example.com')).toBe('site.example.com')
  })
  // A 30-unit plate, its back corner at the origin, with nodes 3 wide on
  // every cell of a 6-unit grid past its 4 nearest diagonals.
  const nodes = Array.from({ length: 25 }, (_, i) => ({ c: i % 5, r: Math.floor(i / 5) }))
    .filter(({ c, r }) => c + r >= 4).map(({ c, r }) => ({ x: c * 6, y: r * 6, w: 3 }))
  const clear = (x: number, y: number) => x > 1 && y > 1 && x < 30 && y < 30 &&
    nodes.every(n => x < n.x - 1 || x > n.x + n.w + 1 || y < n.y - 1 || y > n.y + n.w + 1)
  it.each([1, 7, 30])('%s in rows: in order, apart, clear of the nodes', n => {
    const items = Array.from({ length: n }, (_, i) => i)
    const out = layoutSites(items, { origin: [0, 0], clear, spacing: 2 })
    expect(out.map(o => o.item).sort((a, b) => a - b)).toEqual(items)
    const sx = (o: { x: number; y: number }) => P(o.x, o.y)[0], sy = (o: { x: number; y: number }) => P(o.x, o.y)[1]
    for (const a of out) {
      for (const nd of nodes) expect(a.x < nd.x - 1 || a.x > nd.x + nd.w + 1 || a.y < nd.y - 1 || a.y > nd.y + nd.w + 1).toBe(true)
      for (const b of out) {
        if (a === b) continue
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1.9)
        // in one row, a later item stands to the right
        if (Math.abs(sy(a) - sy(b)) < 1 && a.item < b.item) expect(sx(a)).toBeLessThan(sx(b))
      }
    }
  })
  it('none: nothing', () => expect(layoutSites([], { origin: [0, 0], clear, spacing: 2 })).toEqual([]))
  it('more than fit: the rest left out', () => expect(layoutSites(Array.from({ length: 500 }, (_, i) => i), { origin: [0, 0], clear, spacing: 2, maxD: 20 }).length).toBeLessThan(500))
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
  it('volumes: a little taller the bigger; unknown sizes are small', () => {
    expect(volumeHeight('')).toBe(0.22)
    expect(volumeHeight('junk')).toBe(0.22)
    expect(volumeHeight('1Gi')).toBeGreaterThan(0.22)
    expect(volumeHeight('100Gi')).toBeGreaterThan(volumeHeight('5Gi'))
    expect(volumeHeight('500G')).toBeGreaterThan(volumeHeight('500M'))
    expect(volumeHeight('100Ti')).toBeCloseTo(0.6)
  })
  it("a pod's main container: the biggest that isn't a sidecar", () => {
    const c = (name: string, memory: number, sidecar = false) => ({ name, image: '', sidecar, ready: true, restarts: 0, state: 'running' as const, cpu: 1, memory })
    expect(mainContainer([c('sc-dashboards', 80), c('grafana', 260), c('sc-datasources', 78)]).name).toBe('grafana')
    expect(mainContainer([c('proxy', 900, true), c('app', 20)]).name).toBe('app')
    expect(mainContainer([c('a', 5, true), c('b', 9, true)]).name).toBe('b')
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
    expect(result.current.live().x).toBeCloseTo(v0.x + 50)
    expect(result.current.live().y).toBeCloseTo(v0.y + 30)
    act(() => result.current.handlers.onPointerUp(pe({})))
    act(() => { vi.runAllTimers() })
    expect(result.current.wasDrag()).toBe(false)
    // a right button doesn't pan
    act(() => result.current.handlers.onPointerDown(pe({ button: 2 })))
    act(() => result.current.handlers.onPointerMove(pe({ clientX: 400 })))
    expect(result.current.live().x).toBeCloseTo(v0.x + 50)
    vi.useRealTimers()
  })
  it('zooms with the wheel around the cursor, and with buttons; reset fits again', () => {
    const { result, el } = setup()
    const k0 = result.current.live().k
    act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, clientX: 410, clientY: 320, cancelable: true })) })
    expect(result.current.live().k).toBeGreaterThan(k0)
    act(() => result.current.zoom(0.5))
    expect(result.current.live().k).toBeLessThan(k0)
    act(() => result.current.zoom(100))
    expect(result.current.live().k).toBe(3)
    // after the user moved, a resize doesn't refit
    const k = result.current.live().k
    act(() => ro?.())
    expect(result.current.live().k).toBe(k)
    act(() => result.current.reset())
    expect(result.current.live().k).toBeCloseTo(k0)
    act(() => ro?.())
    expect(result.current.live().k).toBeCloseTo(k0)
  })
  it('a gesture moves the painted layer at once, and redraws the scene once it rests', () => {
    vi.useFakeTimers()
    const { result, el } = setup()
    const layer = document.createElement('div')
    ;(result.current.layer as { current: HTMLDivElement }).current = layer
    const drawn = result.current.view
    // happy-dom's WheelEvent drops clientX/Y
    const wheel = () => Object.defineProperties(new WheelEvent('wheel', { deltaY: -100, cancelable: true }), { clientX: { value: 410 }, clientY: { value: 320 } })
    for (let i = 0; i < 5; i++) act(() => { el.dispatchEvent(wheel()) })
    expect(Number.isFinite(result.current.live().x)).toBe(true)
    expect(result.current.view).toEqual(drawn) // not redrawn mid-gesture
    expect(result.current.live().k).toBeGreaterThan(drawn.k)
    const s = result.current.live().k / drawn.k
    expect(layer.style.transform).toContain(`scale(${s})`)
    act(() => { vi.advanceTimersByTime(SETTLE_MS - 10) })
    expect(result.current.view).toEqual(drawn)
    act(() => { vi.advanceTimersByTime(20) })
    expect(result.current.view).toEqual(result.current.live())
    expect(layer.style.transform).toBe('') // the drawing caught up
    vi.useRealTimers()
  })
  it('pinches with two fingers; the finger left behind pans', () => {
    vi.useFakeTimers()
    const { result } = setup()
    const k0 = result.current.live().k
    const t = (id: number, x: number, y: number) => pe({ pointerType: 'touch', pointerId: id, clientX: x, clientY: y })
    act(() => result.current.handlers.onPointerDown(t(1, 100, 100)))
    act(() => result.current.handlers.onPointerDown(t(2, 200, 100)))
    act(() => result.current.handlers.onPointerMove(t(2, 300, 100)))
    expect(result.current.live().k).toBeCloseTo(Math.min(3, k0 * 2))
    expect(result.current.wasDrag()).toBe(true)
    act(() => result.current.handlers.onPointerUp(t(2, 300, 100)))
    const x = result.current.live().x
    act(() => result.current.handlers.onPointerMove(t(1, 140, 100)))
    expect(result.current.live().x).toBeCloseTo(x + 40)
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

  it('what moves is drawn in the motion layers, so the still ones never repaint', () => {
    show()
    const layers = [...document.querySelectorAll('.scene-layer > svg')].map(e => e.getAttribute('class'))
    expect(layers).toEqual(['scene-back', 'scene-motion', 'scene-front', 'scene-motion'])
    const [under, over] = document.querySelectorAll('.scene-motion')
    expect(under.querySelectorAll('.beam-dots').length).toBeGreaterThan(0) // requests along the wires
    expect(under.querySelector('.wan-line')).not.toBeNull()
    expect(under.querySelectorAll('.bk-flow').length).toBeGreaterThan(0)
    expect(over.querySelectorAll('.update-led').length).toBeGreaterThan(0) // lights that blink
    expect(over.querySelectorAll('.ds-repl-dots')).toHaveLength(2) // WAL to the replicas
    // nothing animated left in the still layers
    for (const still of document.querySelectorAll('.scene-back, .scene-front'))
      expect(still.querySelectorAll('.beam-dots, .beam-flow, .wan-line, .cloud-tether, .update-led, .alarm-mark, .ds-repl-dots')).toHaveLength(0)
  })

  it("a pod's other containers and its volumes stand beside it, on its tile", () => {
    const s = demoSnap()
    const c = (name: string, memory: number, sidecar = false) => ({ name, image: '', sidecar, ready: true, restarts: 0, state: 'running' as const, cpu: 1, memory })
    const p = s.pods!.find(x => !x.perNode && x.status === 'running')!
    p.containers = [c('app', 200 << 20), c('proxy', 30 << 20, true), c('exporter', 20 << 20)]
    p.volumes = ['data', 'gone']
    s.volumes = [...(s.volumes ?? []), { namespace: p.namespace, name: 'data', size: '10Gi', phase: 'Bound' }]
    const plain = s.pods!.find(x => x !== p && !x.perNode && !x.volumes?.length && (x.containers?.length ?? 0) <= 1)!
    render(<ClusterScene snap={s} units={buildUnits(s, repo.apps)} staged={[]} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)
    const g = document.querySelector(`[data-pod="${p.namespace}/${p.name}"]`)!
    expect(g).toHaveClass('grouped')
    expect(g.querySelectorAll('.pod-tile')).toHaveLength(1)
    expect(g.querySelectorAll('.pod-part')).toHaveLength(2) // proxy and exporter, apart
    expect(g.querySelectorAll('.pod-vol')).toHaveLength(2)
    expect(g.querySelectorAll('.pod-vol.unbound')).toHaveLength(1) // a claim the snapshot doesn't know
    expect(g.querySelectorAll('.pod-mount')).toHaveLength(2)
    const one = document.querySelector(`[data-pod="${plain.namespace}/${plain.name}"]`)!
    expect(one).not.toHaveClass('grouped')
    expect(one.querySelector('.pod-tile')).toBeNull()
    // the tooltip lists the volumes
    fireEvent.pointerMove(g.querySelector('.pod-vol path')!, { pointerType: 'mouse', clientX: 10, clientY: 10 })
    expect(document.querySelector('.tooltip')?.textContent).toContain('data10Gi')
  })

  it('draws every node, every pod, the router with its forwards, the gates, and staged apps', () => {
    show()
    for (const n of snap.nodes!) expect(text()).toContain(n.name.toUpperCase())
    expect(document.querySelectorAll('[data-pod]').length).toBe(snap.pods!.filter(p => p.status !== 'completed').length)
    expect(text()).toContain('ROUTER · gateway')
    // forwards that are fine are counted; each is in the tooltip
    expect(text()).toContain('4 port forwards')
    expect(text()).not.toContain(':2222→22 tcp ⟶ pi-01')
    expect(text()).toContain('192.0.2.207') // blocky's gate
    expect(text()).toContain('internet · traefik-wan')
    expect(text()).toContain('STAGED · 1 PR')
    expect(text()).toContain('+ uptime')
    expect(text()).toContain('DRAINED') // pi-04: cordoned, only per-node pods left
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

  it('hovering an ingress gate lights the apps through it, and fades the rest', () => {
    const { rerender, onSelect, onSelectStaged } = show()
    const gates = () => [...document.querySelectorAll('.gate-hit')]
    const wan = () => gates().find(g => g.textContent!.includes('192.0.2.4'))!
    fireEvent.pointerEnter(wan(), { clientX: 1, clientY: 1 })
    const through = units.filter(u => u.ingresses.length && !u.ingresses.every(i => i.lan) && u.pods.length)
    const lit = new Set([...document.querySelectorAll('.pod.lit')].map(e => e.getAttribute('data-pod')!.split('/')[0]))
    expect([...lit].sort()).toEqual(through.map(u => u.id).sort())
    expect(document.querySelectorAll('.pod.dim').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('.beam.active').length).toBeGreaterThan(0)
    expect(gates().filter(g => g.classList.contains('dim-soft'))).toHaveLength(gates().length - 1)
    // a new snapshot rebuilds the gates: the hover still holds
    rerender(<ClusterScene snap={{ ...snap }} units={[...units]} staged={staged} focus={null} filter="all" onSelect={onSelect} onSelectStaged={onSelectStaged} />)
    expect(gates().filter(g => g.classList.contains('dim-soft'))).toHaveLength(gates().length - 1)
    expect(document.querySelector('.tooltip')!.textContent).toMatch(new RegExp(`${through.length} public`))
    fireEvent.pointerLeave(wan())
    expect(document.querySelectorAll('.pod.dim')).toHaveLength(0)
  })

  it("hovering a gate lights only the beams leaving it, not its app's other ways in", () => {
    // An app with its own LoadBalancer and an Ingress too: two ways in.
    const s = demoSnap()
    const lb = s.services!.find(x => x.type === 'LoadBalancer' && x.namespace === 'minecraft')!
    s.ingresses = [...(s.ingresses ?? []), { ...s.ingresses![0], namespace: 'minecraft', name: 'mc-web', backends: [lb.name], lan: false }]
    const us = buildUnits(s, repo.apps)
    const props = { onSelect: vi.fn(), onSelectStaged: vi.fn() }
    const { rerender } = render(<ClusterScene snap={s} units={us} staged={[]} focus="minecraft" filter="all" {...props} />)
    const both = document.querySelectorAll('.beam.active').length // selected: every way in
    rerender(<ClusterScene snap={s} units={us} staged={[]} focus={null} filter="all" {...props} />)
    const gate = [...document.querySelectorAll('.gate-hit')].find(g => g.textContent!.includes(lb.addresses![0]))!
    fireEvent.pointerEnter(gate, { clientX: 1, clientY: 1 })
    const one = document.querySelectorAll('.beam.active').length
    expect(one).toBeGreaterThan(0)
    expect(one).toBeLessThan(both)
    expect(document.querySelectorAll('.gate.lit')).toHaveLength(1) // the internet gate isn't lit
  })

  it('a site per host, below the gates; hovering one lights its gate, itself and its pods', () => {
    show()
    const hosts = [...new Set(units.flatMap(u => u.ingresses.flatMap(i => i.hosts ?? [])))]
    const sites = [...document.querySelectorAll('.site')]
    expect(sites).toHaveLength(hosts.length)
    // named without the cluster domain
    expect(sites.map(s => s.querySelector('.site-text')!.textContent).sort()).toEqual(hosts.map(h => siteName(h, snap.cluster.domain)).sort())
    const u = units.find(x => x.ingresses.some(i => i.hosts?.length) && x.pods.length)!
    const host = u.ingresses.find(i => i.hosts?.length)!.hosts![0]
    const st = sites.find(s => s.querySelector('.site-text')!.textContent === siteName(host, snap.cluster.domain))!
    fireEvent.pointerEnter(st, { clientX: 1, clientY: 1 })
    expect(st).toHaveClass('on')
    expect(document.querySelectorAll('.site.on')).toHaveLength(1)
    expect(document.querySelectorAll('.site.dim')).toHaveLength(sites.length - 1)
    expect(document.querySelectorAll('.gate.lit')).toHaveLength(1)
    const lit = new Set([...document.querySelectorAll('.pod.lit')].map(e => e.getAttribute('data-pod')!.split('/')[0]))
    expect(lit.has(u.id)).toBe(true)
    expect(document.querySelector('.tooltip')!.textContent).toContain(host)
  })

  it("each site's check: its first dot up, slow or down; the tooltip says how it answered", () => {
    show()
    const site = (name: string) => [...document.querySelectorAll('.site')].find(s => s.querySelector('.site-text')!.textContent === name)!
    expect(site('grafana').getAttribute('data-check')).toBe('ok')
    expect(site('grafana').querySelector('.site-dot.t-ok')).not.toBeNull()
    expect(site('prometheus').getAttribute('data-check')).toBe('slow')
    expect(site('alertmanager')).toHaveClass('down')
    expect(site('alertmanager').querySelectorAll('.site-dot.t-bad')).toHaveLength(1)
    fireEvent.pointerEnter(site('alertmanager'), { clientX: 1, clientY: 1 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('down: Bad Gateway')
  })

  it('no checks, no lights', () => {
    show({ snap: { ...snap, sites: undefined } })
    expect(document.querySelectorAll('.site-dot[class*="t-"]')).toHaveLength(0)
    expect(document.querySelectorAll('.site[data-check]')).toHaveLength(0)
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

  it('a Service per Ingress backend, between the sites and the pods; hovering one lights its sites and pods', () => {
    const p = show()
    const want = new Set(units.flatMap(u => u.ingresses.filter(i => i.hosts?.length).flatMap(i => (i.backends ?? []).map(b => u.id + '/' + b))))
    const chips = [...document.querySelectorAll('.svc')]
    expect(chips.map(c => c.getAttribute('data-svc')).sort()).toEqual([...want].sort())
    const argo = document.querySelector('[data-svc="argocd/argocd-server"]')!
    expect(argo.textContent).toBe('argocd-server :443')
    // named, but not among the cluster's Services: dashed
    expect(document.querySelector('[data-svc="monitoring/kps-prometheus"]')).toHaveClass('missing')
    fireEvent.pointerEnter(argo, { clientX: 1, clientY: 1 })
    expect(argo).toHaveClass('on')
    expect(document.querySelectorAll('.svc.on')).toHaveLength(1)
    expect([...document.querySelectorAll('.site.on .site-text')].map(e => e.textContent)).toEqual(['argocd'])
    expect(document.querySelector('.tooltip')!.textContent).toContain('SERVICE · argocd-server')
    expect(document.querySelector('.tooltip')!.textContent).toContain('fromargocd.example.com')
    const lit = new Set([...document.querySelectorAll('.pod.lit')].map(e => e.getAttribute('data-pod')!.split('/')[0]))
    expect([...lit]).toEqual(['argocd'])
    fireEvent.click(argo)
    expect(p.onSelect).toHaveBeenLastCalledWith('argocd')
    fireEvent.pointerEnter(document.querySelector('[data-svc="monitoring/kps-prometheus"]')!, { clientX: 1, clientY: 1 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('not found')
  })

  it('two sites to one Service share its chip', () => {
    const s = demoSnap()
    const ing = s.ingresses!.find(i => i.namespace === 'whoami')!
    s.ingresses!.push({ ...ing, name: 'whoami-2', hosts: ['hello.example.com'] })
    render(<ClusterScene snap={s} units={buildUnits(s, repo.apps)} staged={[]} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)
    expect(document.querySelectorAll('[data-svc="whoami/whoami"]')).toHaveLength(1)
    fireEvent.pointerEnter(document.querySelector('[data-svc="whoami/whoami"]')!, { clientX: 1, clientY: 1 })
    expect([...document.querySelectorAll('.site.on .site-text')].map(e => e.textContent).sort()).toEqual(['hello', 'whoami'])
  })

  it('DNS: every record, where it leads: the internet ones behind the router, LAN-only ones on their gate; a CNAME elsewhere leaves the scene', () => {
    show()
    const recs = [...document.querySelectorAll('.rec')]
    expect(recs.map(r => r.getAttribute('data-record')).sort()).toEqual(snap.records!.map(r => r.name).sort())
    const lanOnly = snap.records!.filter(r => r.targets?.includes('192.0.2.200')).length
    expect(lanOnly).toBeGreaterThan(0)
    // the internet's, behind the router
    expect(text()).toContain('FROM THE INTERNET')
    expect(text()).toContain(`example.com · ${snap.records!.length - lanOnly} records · external-dns`)
    expect([...document.querySelectorAll('.public-dns .rec')].map(r => r.getAttribute('data-record'))).not.toContain('vault.example.com')
    // the LAN's, on their gate, inside the network: no link down from the sky
    const lan = document.querySelector('.lan-dns')!
    expect(lan.textContent).toContain('LAN ONLY')
    expect(lan.textContent).toContain(`${lanOnly} records · inside the network`)
    expect(lan.querySelectorAll('.rec')).toHaveLength(lanOnly)
    expect(lan.querySelector('.rec-pad')).toBeNull()
    const rec = (name: string) => document.querySelector(`[data-record="${name}.example.com"]`)!
    expect(rec('lab')).toHaveClass('wan')
    expect(rec('argocd')).toHaveClass('cname')
    expect(rec('vault')).toHaveClass('gate')
    expect(rec('docs')).toHaveClass('away')
    expect(rec('docs').textContent).toContain('example.github.io')
    // the CNAMEs to lab stand in its column, wired to it
    const col = rec('lab').closest('.rec-col')!
    expect([...col.querySelectorAll('.rec')].map(r => r.getAttribute('data-record'))).toContain('argocd.example.com')
    expect(col.querySelectorAll('.rec-wire:not(.head)')).toHaveLength(5)
    expect(document.querySelectorAll('.public-dns .rec-col.to-wan, .lan-dns .rec-col.to-gate')).toHaveLength(2)
    expect(document.querySelectorAll('.rec-links path, .rec-links line')).not.toHaveLength(0)
  })

  it('hovering a record lights its way in: the records it goes through, the gate, the site, its Service and pods', () => {
    show()
    const rec = (name: string) => document.querySelector(`[data-record="${name}.example.com"]`)!
    fireEvent.pointerEnter(rec('argocd'), { clientX: 1, clientY: 1 })
    expect([...document.querySelectorAll('.rec.on')].map(r => r.getAttribute('data-record')).sort()).toEqual(['argocd.example.com', 'lab.example.com'])
    expect(document.querySelectorAll('.rec.dim').length).toBe(snap.records!.length - 2)
    expect([...document.querySelectorAll('.site.on .site-text')].map(e => e.textContent)).toEqual(['argocd'])
    expect([...document.querySelectorAll('.svc.on')].map(e => e.getAttribute('data-svc'))).toEqual(['argocd/argocd-server'])
    const lit = [...document.querySelectorAll('.gate-hit')].filter(g => g.querySelector('.gate.lit')).map(g => g.querySelector('.gate-ip')!.textContent)
    expect(lit).toEqual(['192.0.2.4']) // in from the internet
    expect(document.querySelector('.wan-line.lit')).not.toBeNull()
    expect(document.querySelector('.tooltip')!.textContent).toContain('lab.example.com, then the router')
    fireEvent.pointerLeave(rec('argocd'))
    expect(document.querySelectorAll('.rec.on')).toHaveLength(0)
    // a LAN-only name: to Traefik's LAN gate
    fireEvent.pointerEnter(rec('vault'), { clientX: 1, clientY: 1 })
    expect([...document.querySelectorAll('.gate-hit')].filter(g => g.querySelector('.gate.lit')).map(g => g.querySelector('.gate-ip')!.textContent)).toEqual(['192.0.2.200'])
    expect(document.querySelector('.wan-line.lit')).toBeNull()
    expect(document.querySelector('.tooltip')!.textContent).toContain('from the LAN only')
    // the record everything public goes through: every site through it
    fireEvent.pointerEnter(rec('lab'), { clientX: 1, clientY: 1 })
    expect([...document.querySelectorAll('.site.on .site-text')].map(e => e.textContent).sort()).toEqual(['argocd', 'grafana', 'pocket-id', 'reader', 'whoami'])
    // somewhere else: nothing in the cluster lit
    fireEvent.pointerEnter(rec('docs'), { clientX: 1, clientY: 1 })
    expect(document.querySelectorAll('.site.on')).toHaveLength(0)
    expect(document.querySelector('.tooltip')!.textContent).toContain('outside the cluster')
  })

  it('hovering a site lights its records too; a record not synced is amber', () => {
    const s = demoSnap()
    s.records!.find(r => r.name === 'grafana.example.com')!.synced = false
    render(<ClusterScene snap={s} units={buildUnits(s, repo.apps)} staged={[]} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)
    expect([...document.querySelectorAll('.rec.unsynced')].map(r => r.getAttribute('data-record'))).toEqual(['grafana.example.com'])
    const site = [...document.querySelectorAll('.site')].find(e => e.querySelector('.site-text')!.textContent === 'grafana')!
    fireEvent.pointerEnter(site, { clientX: 1, clientY: 1 })
    expect([...document.querySelectorAll('.rec.on')].map(r => r.getAttribute('data-record')).sort()).toEqual(['grafana.example.com', 'lab.example.com'])
    fireEvent.pointerEnter(document.querySelector('[data-record="grafana.example.com"]')!, { clientX: 1, clientY: 1 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('not synced yet')
  })

  it('the network the nodes are on: a boundary with its VLAN and zone; none without a firewall or records', () => {
    show()
    const b = document.querySelector('.net-boundary')!
    expect(b.getAttribute('data-network')).toBe('Servers')
    expect(b.textContent).toContain('Servers · VLAN 4 · Servers zone')
    expect(b.textContent).toContain('192.0.2.0/24 · gateway 192.0.2.1: the router')
    cleanup()
    const s = demoSnap({ records: undefined })
    s.router!.firewall = undefined
    render(<ClusterScene snap={s} units={buildUnits(s, repo.apps)} staged={[]} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)
    expect(document.querySelector('.net-boundary')).toBeNull()
    expect(document.querySelector('.public-dns')).toBeNull()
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

describe('ClusterScene: node updates', () => {
  it('lights each node by how up to date it is, signs the ones mid-update, and opens a node on a click', () => {
    const s = demoSnap()
    const names = s.nodes!.map(n => n.name)
    for (const n of s.nodes!) {
      n.upgrades = [{ plan: 'nodes-os', kind: 'os', state: n.name === names[1] ? 'applying' : n.name === names[2] ? 'pending' : 'current' }]
      n.rebootRequired = n.name === names[3]
    }
    const onSelectNode = vi.fn(), onSelect = vi.fn()
    render(<ClusterScene snap={s} units={buildUnits(s, demoRepo().apps)} staged={[]} focus={null} filter="all"
      onSelect={onSelect} onSelectStaged={vi.fn()} onSelectNode={onSelectNode} pickedNode={names[0]} />)
    const tones = [...document.querySelectorAll('.update-led')].map(l => l.getAttribute('class')!.replace('update-led t-', ''))
    expect(tones.sort()).toEqual(['applying', 'current', 'pending', 'reboot', ...Array(names.length - 4).fill('current')].sort())
    const signs = [...document.querySelectorAll('.update-title')].map(t => t.textContent)
    expect(signs).toContain('UPDATING')
    expect(document.querySelector('.node.picked .node-name')!.textContent!.toLowerCase()).toBe(names[0])
    // the hardware on its front, its OS on its side over the meters
    expect(document.querySelector('.chassis-front .node-meta')!.textContent).toMatch(/· \d+(\.\d)? CPU ·/)
    expect(document.querySelector('.chassis-side .node-meta')!.textContent).toContain('Ubuntu 24.04.3')
    // a 2U server: rack ears, four bays, a power light (amber when cordoned)
    expect(document.querySelectorAll('.node')[0].querySelectorAll('.chassis-ear')).toHaveLength(2)
    expect(document.querySelectorAll('.node')[0].querySelectorAll('.chassis-bay')).toHaveLength(4)
    expect(document.querySelectorAll('.power-led').length).toBe(document.querySelectorAll('.chassis-ear').length / 2)
    fireEvent.click(document.querySelectorAll('.node .node-slab polygon')[0])
    expect(onSelectNode).toHaveBeenCalledTimes(1)
    expect(onSelect).not.toHaveBeenCalled() // the node took the click: not a deselect
  })
})
