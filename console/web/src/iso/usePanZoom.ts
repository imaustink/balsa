import { useCallback, useEffect, useRef, useState } from 'react'

export interface View { x: number; y: number; k: number }
export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

export interface Insets { left: number; right: number; top: number; bottom: number }

/** Drag to pan, wheel to zoom around the cursor, fit to bounds on demand.
 * insets: screen space the HUD covers, kept clear when fitting. */
export function usePanZoom(bounds: Bounds, pad = 40, insets?: (w: number) => Insets) {
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 })
  const userMoved = useRef(false)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)

  const fit = useCallback(() => {
    const el = ref.current
    if (!el) return
    const W = el.clientWidth, H = el.clientHeight
    const ins = insets?.(W) ?? { left: 0, right: 0, top: 0, bottom: 0 }
    const w = Math.max(200, W - ins.left - ins.right), h = Math.max(200, H - ins.top - ins.bottom)
    const bw = bounds.maxX - bounds.minX + pad * 2, bh = bounds.maxY - bounds.minY + pad * 2
    const k = Math.min(1.6, Math.max(0.3, Math.min(w / bw, h / bh)))
    setView({ k, x: ins.left + w / 2 - ((bounds.minX + bounds.maxX) / 2) * k, y: ins.top + h / 2 - ((bounds.minY + bounds.maxY) / 2) * k })
  }, [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, pad]) // eslint-disable-line react-hooks/exhaustive-deps

  // Refit when the scene grows or shrinks, until the user takes over.
  useEffect(() => { if (!userMoved.current) fit() }, [fit])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => { if (!userMoved.current) fit() })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      userMoved.current = true
      const r = el.getBoundingClientRect()
      const mx = e.clientX - r.left, my = e.clientY - r.top
      setView(v => {
        const k = Math.min(3, Math.max(0.25, v.k * Math.exp(-e.deltaY * 0.0015)))
        return { k, x: mx - (mx - v.x) * (k / v.k), y: my - (my - v.y) * (k / v.k) }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    if (!d.moved) { d.moved = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
    userMoved.current = true
    setView(v => ({ ...v, x: d.vx + dx, y: d.vy + dy }))
  }
  const onPointerUp = () => { setTimeout(() => { drag.current = null }, 0) }
  const wasDrag = () => !!drag.current?.moved

  const reset = () => { userMoved.current = false; fit() }
  const zoom = (f: number) => {
    const el = ref.current
    if (!el) return
    userMoved.current = true
    const mx = el.clientWidth / 2, my = el.clientHeight / 2
    setView(v => {
      const k = Math.min(3, Math.max(0.25, v.k * f))
      return { k, x: mx - (mx - v.x) * (k / v.k), y: my - (my - v.y) * (k / v.k) }
    })
  }

  return { ref, view, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerLeave: onPointerUp }, wasDrag, reset, zoom }
}
