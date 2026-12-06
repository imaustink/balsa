import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface View { x: number; y: number; k: number }
export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

export interface Insets { left: number; right: number; top: number; bottom: number }

/** How long a gesture rests before the scene is redrawn at its new view. */
export const SETTLE_MS = 140

/** Drag to pan, wheel or pinch to zoom around the cursor (or between the
 *  fingers), fit to bounds on demand.
 * insets: screen space the HUD covers, kept clear when fitting.
 *
 * A big SVG can't be repainted at every step of a gesture: re-rasterizing
 * it takes longer than a frame, and the page flashes unpainted tiles. So
 * while a gesture moves, only `layer` moves, by a CSS transform the GPU does
 * on what's already painted. Once it rests, `view` (the transform to draw
 * the scene with) catches up, and the scene repaints once, sharp. */
export function usePanZoom(bounds: Bounds, pad = 40, insets?: (w: number) => Insets) {
  const ref = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 })
  const drawn = useRef(view) // what the scene is drawn at
  const live = useRef(view) // where the gesture has got to
  const settle = useRef<ReturnType<typeof setTimeout>>()
  const userMoved = useRef(false)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ d: number; mx: number; my: number; v: View } | null>(null)

  // The layer's CSS transform: from the view it's drawn at to the live one.
  const place = () => {
    const el = layer.current
    if (!el) return
    const d = drawn.current, v = live.current
    if (d.x === v.x && d.y === v.y && d.k === v.k) {
      el.style.transform = ''
      return
    }
    const s = v.k / d.k
    el.style.transform = `translate(${v.x - s * d.x}px,${v.y - s * d.y}px) scale(${s})`
  }
  // Draw at a view now (fit, the buttons, a gesture at rest).
  const commit = useCallback((v: View) => {
    clearTimeout(settle.current)
    live.current = v
    setView(v)
  }, [])
  // Move with a gesture: the layer now, the drawing when it rests.
  const move = (f: (v: View) => View) => {
    userMoved.current = true
    live.current = f(live.current)
    place()
    clearTimeout(settle.current)
    settle.current = setTimeout(() => setView(live.current), SETTLE_MS)
  }
  // The new drawing and the layer's reset reach the screen together.
  useLayoutEffect(() => { drawn.current = view; place() }, [view])
  useEffect(() => () => clearTimeout(settle.current), [])

  const fit = useCallback(() => {
    const el = ref.current
    if (!el) return
    const W = el.clientWidth, H = el.clientHeight
    const ins = insets?.(W) ?? { left: 0, right: 0, top: 0, bottom: 0 }
    const w = Math.max(200, W - ins.left - ins.right), h = Math.max(200, H - ins.top - ins.bottom)
    const bw = bounds.maxX - bounds.minX + pad * 2, bh = bounds.maxY - bounds.minY + pad * 2
    const k = Math.min(1.6, Math.max(0.3, Math.min(w / bw, h / bh)))
    commit({ k, x: ins.left + w / 2 - ((bounds.minX + bounds.maxX) / 2) * k, y: ins.top + h / 2 - ((bounds.minY + bounds.maxY) / 2) * k })
  }, [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, pad, commit]) // eslint-disable-line react-hooks/exhaustive-deps

  // Refit when the scene grows or shrinks, until the user takes over.
  useEffect(() => { if (!userMoved.current) fit() }, [fit])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => { if (!userMoved.current) fit() })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  const zoomAt = (v: View, k: number, mx: number, my: number): View => {
    k = Math.min(3, Math.max(0.25, k))
    return { k, x: mx - (mx - v.x) * (k / v.k), y: my - (my - v.y) * (k / v.k) }
  }

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      move(v => zoomAt(v, v.k * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const local = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const startPinch = () => {
    const [a, b] = [...touches.current.values()]
    pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, v: live.current }
    if (drag.current) drag.current.moved = true // not a tap
  }
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch') {
      touches.current.set(e.pointerId, local(e))
      if (touches.current.size === 2) { startPinch(); return }
    }
    if (e.button !== 0) return
    drag.current = { x: e.clientX, y: e.clientY, vx: live.current.x, vy: live.current.y, moved: false }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, local(e))
    const pc = pinch.current
    if (pc && touches.current.size >= 2) {
      const [a, b] = [...touches.current.values()]
      const f = Math.hypot(a.x - b.x, a.y - b.y) / pc.d
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
      // Zoom around where the pinch started, and follow the fingers' midpoint.
      move(() => {
        const z = zoomAt(pc.v, pc.v.k * f, pc.mx, pc.my)
        return { ...z, x: z.x + mx - pc.mx, y: z.y + my - pc.my }
      })
      return
    }
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    if (!d.moved) { d.moved = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
    move(v => ({ ...v, x: d.vx + dx, y: d.vy + dy }))
  }
  const onPointerUp = (e?: React.PointerEvent) => {
    if (e) touches.current.delete(e.pointerId)
    if (touches.current.size < 2 && pinch.current) {
      pinch.current = null
      // The finger left behind pans from here.
      const rest = [...touches.current.values()][0]
      if (rest && drag.current) {
        const r = ref.current!.getBoundingClientRect()
        drag.current = { x: rest.x + r.left, y: rest.y + r.top, vx: live.current.x, vy: live.current.y, moved: true }
        return
      }
    }
    setTimeout(() => { drag.current = null }, 0)
  }
  const wasDrag = () => !!drag.current?.moved

  const reset = () => { userMoved.current = false; fit() }
  const zoom = (f: number) => {
    const el = ref.current
    if (!el) return
    userMoved.current = true
    commit(zoomAt(live.current, live.current.k * f, el.clientWidth / 2, el.clientHeight / 2))
  }

  return {
    ref, layer, view, live: () => live.current,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onPointerLeave: onPointerUp },
    wasDrag, reset, zoom,
  }
}
