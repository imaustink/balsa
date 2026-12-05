import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Spec } from './spec'
import { canAdd, KINDS, PALETTE, targets, walk, type Ctx, type Kind, type Node } from './components'
import { APP_COL, flowOf, flowOfLoose, placeAll, wirePath, ZONES, type FlowExtras } from './flow'
import { KindIcon } from './icons'

const DIMS = { w: 210, zoneW: 140, h: 76, zoneH: 56, gx: 56, gy: 16 }

/** Column headings, by what's in the column. */
function heading(col: number, kinds: Set<Kind>): string {
  switch (col) {
    case 0: return 'From'
    case 1: {
      const h = [kinds.has('forward') && 'Router', kinds.has('policy') && 'Firewall', kinds.has('dns') && 'DNS'].filter(Boolean)
      return h.length ? h.join(' · ') : 'Router'
    }
    case 2: return 'In through'
    case 3: return kinds.has('signin') && kinds.has('port') ? 'Sign-in · port' : kinds.has('signin') ? 'Sign-in' : 'Port'
    case APP_COL: return kinds.has('app') ? 'App' : 'To'
    case 5: return 'Uses'
  }
  return 'Backed up'
}

const GROUPS: { label: string; kinds: Kind[] }[] = [
  { label: 'Core', kinds: ['app'] },
  { label: 'Traffic in', kinds: ['website', 'signin', 'lb', 'port', 'forward', 'policy', 'dns'] },
  { label: 'Data', kinds: ['postgres', 'volume'] },
  { label: 'Config', kinds: ['env', 'secret', 'reload', 'health', 'resources'] },
]

export interface Preset { label: string; hint: string }

interface Props {
  tree: Node | null
  spec: Spec
  ctx: Ctx
  issues: Map<string, { errors: number; warns: number; first?: string }>
  locked: boolean
  presets: Preset[]
  onPreset: (i: number) => void
  onAdd: (kind: Kind, target: Node | null) => void
  onEdit: (n: Node) => void
  /** Components on their own, with where each leads. */
  loose?: { node: Node; dest: { title: string; line: string }; from?: { label: string; block: boolean } }[]
  /** Who reaches the app's way in, and the rules on it. */
  extras?: FlowExtras
}

export function Canvas({ tree, spec, ctx, issues, locked, presets, onPreset, onAdd, onEdit, loose = [], extras }: Props) {
  const [dragging, setDragging] = useState<Kind | null>(null)
  const [over, setOver] = useState<string | null>(null) // node id, or '' for the grid
  const [picking, setPicking] = useState<Kind | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  // The + that opened the menu: the menu floats beside it, kept on screen.
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const m = menuRef.current
    if (!m || !anchor) return
    const gap = 10, pad = 12
    const w = m.offsetWidth, h = m.offsetHeight
    // Right of the +, or left of it when there's no room.
    let x = anchor.right + gap
    if (x + w > innerWidth - pad) x = Math.max(pad, anchor.left - gap - w)
    const y = Math.min(Math.max(pad, anchor.top - 8), Math.max(pad, innerHeight - pad - h))
    m.style.left = `${x}px`; m.style.top = `${y}px`; m.style.visibility = 'visible'
  }, [menu, anchor])
  const scroller = useRef<HTMLDivElement>(null)
  const lay = useMemo(() => {
    const flows = [...(tree ? [flowOf(tree, extras)] : []), ...loose.map(l => flowOfLoose(l.node, l.dest, l.from))]
    return flows.length ? placeAll(flows, DIMS) : null
  }, [tree, loose, extras])
  const active = dragging ?? picking
  const ok = (kind: Kind | null, n: Node | null) => !!kind && canAdd(spec, kind, n, ctx).ok

  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPicking(null); setMenu(null) } }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    addEventListener('click', close)
    // It floats over the page: scrolling the grid would leave it behind.
    addEventListener('scroll', close, true)
    addEventListener('resize', close)
    return () => { removeEventListener('click', close); removeEventListener('scroll', close, true); removeEventListener('resize', close) }
  }, [menu])

  const add = (kind: Kind, n: Node | null) => { setPicking(null); setDragging(null); setOver(null); setMenu(null); onAdd(kind, n) }
  const paletteClick = (kind: Kind) => {
    const ts = targets(spec, kind, tree, ctx)
    if (ts.length === 1) add(kind, ts[0])
    else if (ts.length > 1) setPicking(p => (p === kind ? null : kind))
  }
  // Dropped on the grid itself: one on its own when it can stand alone,
  // else fine when there's only one place it can go.
  const gridTarget = (kind: Kind | null) => {
    if (!kind) return undefined
    if (canAdd(spec, kind, null, ctx).ok) return null
    const ts = targets(spec, kind, tree, ctx)
    return ts.length === 1 ? ts[0] : undefined
  }
  // In pick mode, a click on the grid (not a component) puts it there.
  const gridClick = (e: React.MouseEvent) => {
    if (!picking || (e.target as HTMLElement).closest('.fnode, .fzone, .fdest, .fpick')) return
    if (canAdd(spec, picking, null, ctx).ok) add(picking, null)
  }

  return (
    <div className={`fcanvas ${active ? 'is-active' : ''} ${locked ? 'locked' : ''}`}>
      <aside className="fpalette">
        <div className="fp-title">Components <span>drag onto a component or the grid, or click</span></div>
        {GROUPS.map(g => (
          <div key={g.label} className="fp-group">
            <div className="fp-label">{g.label}</div>
            {g.kinds.map(k => {
              const info = KINDS[k]
              const ts = locked ? [] : targets(spec, k, tree, ctx)
              const why = ts.length ? undefined : whyNot(spec, k, tree, ctx)
              return (
                <button key={k} className={`fp-item ${picking === k ? 'on' : ''}`} style={{ '--hue': info.hue } as React.CSSProperties}
                  disabled={!ts.length} draggable={ts.length > 0} title={why ? `${info.label}: ${why}` : info.hint}
                  onDragStart={e => { e.dataTransfer.setData('application/x-balsa-kind', k); e.dataTransfer.effectAllowed = 'copy'; setDragging(k); setMenu(null) }}
                  onDragEnd={() => { setDragging(null); setOver(null) }}
                  onClick={() => paletteClick(k)}>
                  <span className="fp-icon"><KindIcon kind={k} width={17} /></span>
                  <span className="fp-text"><b>{info.label}</b><i>{why ?? info.hint}</i></span>
                </button>
              )
            })}
          </div>
        ))}
      </aside>

      <div ref={scroller} className={`fgrid ${over === '' ? 'over' : ''}`}
        onDragOver={e => { if (gridTarget(dragging) !== undefined) { e.preventDefault(); setOver('') } }}
        onDragLeave={e => { if (e.target === e.currentTarget) setOver(null) }}
        onDrop={e => { e.preventDefault(); const t = gridTarget(dragging); if (dragging && t !== undefined) add(dragging, t) }}
        onClick={gridClick}>
        {picking && (
          <div className="fpick">
            Pick where the <b>{KINDS[picking].label.toLowerCase()}</b> goes: the lit components take it{canAdd(spec, picking, null, ctx).ok ? ', or click the grid for one on its own' : ''}. <button className="link" onClick={() => setPicking(null)}>cancel</button>
          </div>
        )}

        {!lay && (
          <div className={`fempty ${ok(active, null) ? 'drop-ok' : ''} ${over === '' ? 'over' : ''}`}>
            <div className="fempty-icon"><KindIcon kind="app" width={44} /></div>
            <h3>Drag an <b>App</b> here</h3>
            <p>An app is a container image. Then give it what it needs: a website, ports, a database, volumes, settings.
              Or drop an <b>Internet forward</b> or a <b>DNS record</b> here on its own.</p>
            <div className="fempty-or">or start from</div>
            <div className="presets">
              {presets.map((p, i) => (
                <button key={p.label} className="preset" onClick={() => onPreset(i)}><b>{p.label}</b><span>{p.hint}</span></button>
              ))}
            </div>
          </div>
        )}

        {lay && (
          // The wrapper's padding keeps a margin past the last column when
          // the tree is wider than the grid and scrolls.
          <div className="ftree-wrap">
          <div className="ftree" style={{ width: lay.width, height: lay.height }}>
            {lay.cols.length > 1 && lay.cols.map(c => {
              const kinds = new Set([...lay.boxes.values()].filter(b => b.col === c.col && b.f.node).map(b => b.f.node!.kind))
              return <div key={c.col} className={`fcol-head ${c.col === APP_COL ? 'app' : ''}`} style={{ left: c.x, width: c.w }}>{heading(c.col, kinds)}</div>
            })}
            <svg className="fedges" width={lay.width} height={lay.height}>
              <defs>
                <marker id="farrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,1 L9,5 L0,9 z" />
                </marker>
              </defs>
              {lay.wires.map(w => {
                const to = lay.boxes.get(w.to)!.f
                const from = lay.boxes.get(w.from)!.f
                const hue = to.node ? KINDS[to.node.kind].hue : from.node ? KINDS[from.node.kind].hue : 190
                return <path key={`${w.from}>${w.to}`} className={w.kind} d={wirePath(w.points)} markerEnd={w.kind === 'config' ? undefined : 'url(#farrow)'}
                  style={{ '--hue': hue } as React.CSSProperties} />
              })}
            </svg>
            {[...lay.boxes.values()].map(({ f, x, y, w: width, h: height }) => {
              if (f.dest) {
                return (
                  <div key={f.id} className="fzone fdest" style={{ left: x, top: y, width, height } as React.CSSProperties} title={`${f.dest.title}: ${f.dest.line}`}>
                    <b>{f.dest.title}</b><span>{f.dest.line}</span>
                  </div>
                )
              }
              if (f.zone) {
                const z = ZONES[f.zone]
                const label = f.label ?? z.label, line = f.line ?? z.line
                return (
                  <div key={f.id} className="fzone" style={{ left: x, top: y, width, height, '--hue': z.hue } as React.CSSProperties} title={`${label}: ${line}`}>
                    <b>{label}</b><span>{line}</span>
                  </div>
                )
              }
              const n = f.node!
              const info = KINDS[n.kind]
              const iss = issues.get(n.id)
              const accepts = PALETTE.filter(k => KINDS[k].parents.includes(n.kind as Kind))
              const can = ok(active, n)
              return (
                <div key={n.id} className={`fnode ${n.kind === 'app' ? 'is-app' : ''} ${active ? (can ? 'drop-ok' : 'drop-no') : ''} ${over === n.id ? 'over' : ''} ${n.locked ? 'is-locked' : ''} ${menu === n.id ? 'menu-open' : ''}`}
                  style={{ left: x, top: y, width, height, '--hue': info.hue } as React.CSSProperties}
                  role="button" tabIndex={0} title={n.locked ? `${info.label}: ${n.locked}` : `${info.label}: click to configure`}
                  onClick={() => { if (picking) { if (can) add(picking, n) } else if (!locked) onEdit(n) }}
                  onKeyDown={e => { if (e.key === 'Enter' && !locked) onEdit(n) }}
                  // A component that can't take it refuses the drop: it doesn't
                  // fall through to the grid and land somewhere else.
                  onDragOver={e => { e.stopPropagation(); if (can) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(n.id) } }}
                  onDragLeave={e => { if (!inside(e)) setOver(o => (o === n.id ? null : o)) }}
                  onDrop={e => { e.stopPropagation(); if (can && dragging) { e.preventDefault(); add(dragging, n) } }}>
                  <span className="fn-icon"><KindIcon kind={n.kind} width={20} /></span>
                  <span className="fn-text">
                    <em>{info.label}</em>
                    <b>{n.title}</b>
                    <span>{n.lines.join(' · ')}</span>
                  </span>
                  {iss && (iss.errors || iss.warns) ? <span className={`fn-badge ${iss.errors ? 'bad' : 'warn'}`} title={iss.first}>{iss.errors || '!'}</span> : null}
                  {accepts.length > 0 && !locked && (
                    <button className="fn-add" title={`Add to ${n.title}`} onClick={e => { e.stopPropagation(); setAnchor(e.currentTarget.getBoundingClientRect()); setMenu(m => (m === n.id ? null : n.id)) }}>+</button>
                  )}
                  {menu === n.id && createPortal(
                    <div ref={menuRef} className="fn-menu" style={{ visibility: 'hidden' }} onClick={e => e.stopPropagation()}>
                      <div className="fn-menu-head">Add to {n.title}</div>
                      {accepts.map(k => ({ k, r: canAdd(spec, k, n, ctx) })).sort((a, b) => Number(b.r.ok) - Number(a.r.ok)).map(({ k, r }) => {
                        return (
                          <button key={k} className="fn-menu-item" disabled={!r.ok} style={{ '--hue': KINDS[k].hue } as React.CSSProperties} onClick={() => add(k, n)}>
                            <KindIcon kind={k} width={16} />
                            <span><b>{KINDS[k].label}</b><i>{r.ok ? KINDS[k].hint : r.why}</i></span>
                          </button>
                        )
                      })}
                    </div>,
                    document.body,
                  )}
                </div>
              )
            })}
          </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** A drag event still over its element: dragleave also fires when the pointer
 *  moves onto one of the element's children (and Chromium often leaves
 *  relatedTarget empty), so ask where the pointer is. */
function inside(e: React.DragEvent<HTMLElement>) {
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom
}

/** Why a kind can't be added anywhere right now. */
function whyNot(spec: Spec, kind: Kind, tree: Node | null, ctx: Ctx): string {
  if (kind === 'app') return tree ? 'one per app file' : ''
  if (!tree) return KINDS[kind].parents.includes('grid') ? canAdd(spec, kind, null, ctx).why ?? '' : 'add an app first'
  const parents = KINDS[kind].parents.filter(p => p !== 'grid') as Kind[]
  const have: Node[] = []
  walk(tree, n => { if (parents.includes(n.kind)) have.push(n) })
  if (!have.length) return `goes on a ${parents.map(p => KINDS[p].label.toLowerCase()).join(' or ')}`
  return canAdd(spec, kind, have[0], ctx).why ?? 'nowhere to put it'
}
