import { useEffect, useMemo, useRef, useState } from 'react'
import type { Spec } from './spec'
import { canAdd, KINDS, PALETTE, targets, walk, type Ctx, type Kind, type Node } from './components'
import { KindIcon } from './icons'

const W = 218, H = 76, GX = 58, GY = 16

interface Placed { node: Node; x: number; y: number; depth: number; parent?: Node }

/** A tidy tree, left to right: leaves stacked, each parent level with the
 *  middle of its children. */
function layout(root: Node) {
  const out = new Map<string, Placed>()
  let next = 0, depth = 0
  const place = (n: Node, d: number, parent?: Node): number => {
    depth = Math.max(depth, d)
    let y: number
    if (!n.children.length) y = next++ * (H + GY)
    else {
      const ys = n.children.map(c => place(c, d + 1, n))
      y = (ys[0] + ys[ys.length - 1]) / 2
    }
    out.set(n.id, { node: n, x: d * (W + GX), y, depth: d, parent })
    return y
  }
  place(root, 0)
  return { nodes: out, width: (depth + 1) * (W + GX) - GX, height: Math.max(1, next) * (H + GY) - GY }
}

const GROUPS: { label: string; kinds: Kind[] }[] = [
  { label: 'Core', kinds: ['app'] },
  { label: 'Traffic', kinds: ['website', 'signin', 'port', 'lb', 'forward'] },
  { label: 'Data', kinds: ['postgres', 'volume'] },
  { label: 'Config', kinds: ['env', 'secret', 'health', 'resources'] },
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
}

export function Canvas({ tree, spec, ctx, issues, locked, presets, onPreset, onAdd, onEdit }: Props) {
  const [dragging, setDragging] = useState<Kind | null>(null)
  const [over, setOver] = useState<string | null>(null) // node id, or '' for the grid
  const [picking, setPicking] = useState<Kind | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const lay = useMemo(() => (tree ? layout(tree) : null), [tree])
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
    return () => removeEventListener('click', close)
  }, [menu])

  const add = (kind: Kind, n: Node | null) => { setPicking(null); setDragging(null); setOver(null); setMenu(null); onAdd(kind, n) }
  const paletteClick = (kind: Kind) => {
    const ts = targets(spec, kind, tree, ctx)
    if (ts.length === 1) add(kind, ts[0])
    else if (ts.length > 1) setPicking(p => (p === kind ? null : kind))
  }
  // Dropped on the grid itself: fine when there's only one place it can go.
  const gridTarget = (kind: Kind | null) => {
    if (!kind) return undefined
    const ts = targets(spec, kind, tree, ctx)
    return ts.length === 1 ? ts[0] : undefined
  }

  return (
    <div className={`fcanvas ${active ? 'is-active' : ''} ${locked ? 'locked' : ''}`}>
      <aside className="fpalette">
        <div className="fp-title">Components <span>drag onto the app, or click</span></div>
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
        onDrop={e => { e.preventDefault(); const t = gridTarget(dragging); if (dragging && t !== undefined) add(dragging, t) }}>
        {picking && (
          <div className="fpick">
            Pick where the <b>{KINDS[picking].label.toLowerCase()}</b> goes: the lit components take it. <button className="link" onClick={() => setPicking(null)}>cancel</button>
          </div>
        )}

        {!tree && (
          <div className={`fempty ${ok(active, null) ? 'drop-ok' : ''} ${over === '' ? 'over' : ''}`}>
            <div className="fempty-icon"><KindIcon kind="app" width={44} /></div>
            <h3>Drag an <b>App</b> here</h3>
            <p>An app is a container image. Then give it what it needs: a website, ports, a database, volumes, settings.</p>
            <div className="fempty-or">or start from</div>
            <div className="presets">
              {presets.map((p, i) => (
                <button key={p.label} className="preset" onClick={() => onPreset(i)}><b>{p.label}</b><span>{p.hint}</span></button>
              ))}
            </div>
          </div>
        )}

        {tree && lay && (
          // The wrapper's padding keeps a margin past the last column when
          // the tree is wider than the grid and scrolls.
          <div className="ftree-wrap">
          <div className="ftree" style={{ width: lay.width, height: lay.height }}>
            <svg className="fedges" width={lay.width} height={lay.height}>
              {[...lay.nodes.values()].filter(p => p.parent).map(p => {
                const q = lay.nodes.get(p.parent!.id)!
                const x1 = q.x + W, y1 = q.y + H / 2, x2 = p.x, y2 = p.y + H / 2
                return <path key={p.node.id} d={`M${x1},${y1} C${x1 + GX * 0.6},${y1} ${x2 - GX * 0.6},${y2} ${x2},${y2}`}
                  style={{ '--hue': KINDS[p.node.kind].hue } as React.CSSProperties} />
              })}
            </svg>
            {[...lay.nodes.values()].map(({ node: n, x, y }) => {
              const info = KINDS[n.kind]
              const iss = issues.get(n.id)
              const accepts = PALETTE.filter(k => KINDS[k].parents.includes(n.kind as Kind))
              const can = ok(active, n)
              return (
                <div key={n.id} className={`fnode ${active ? (can ? 'drop-ok' : 'drop-no') : ''} ${over === n.id ? 'over' : ''} ${n.locked ? 'is-locked' : ''} ${menu === n.id ? 'menu-open' : ''}`}
                  style={{ left: x, top: y, width: W, height: H, '--hue': info.hue } as React.CSSProperties}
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
                    <button className="fn-add" title={`Add to ${n.title}`} onClick={e => { e.stopPropagation(); setMenu(m => (m === n.id ? null : n.id)) }}>+</button>
                  )}
                  {menu === n.id && (
                    <div className="fn-menu" onClick={e => e.stopPropagation()}>
                      <div className="fn-menu-head">Add to {n.title}</div>
                      {accepts.map(k => ({ k, r: canAdd(spec, k, n, ctx) })).sort((a, b) => Number(b.r.ok) - Number(a.r.ok)).map(({ k, r }) => {
                        return (
                          <button key={k} disabled={!r.ok} style={{ '--hue': KINDS[k].hue } as React.CSSProperties} onClick={() => add(k, n)}>
                            <KindIcon kind={k} width={16} />
                            <span><b>{KINDS[k].label}</b><i>{r.ok ? KINDS[k].hint : r.why}</i></span>
                          </button>
                        )
                      })}
                    </div>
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
  if (!tree) return 'add an app first'
  const parents = KINDS[kind].parents.filter(p => p !== 'grid') as Kind[]
  const have: Node[] = []
  walk(tree, n => { if (parents.includes(n.kind)) have.push(n) })
  if (!have.length) return `goes on a ${parents.map(p => KINDS[p].label.toLowerCase()).join(' or ')}`
  return canAdd(spec, kind, have[0], ctx).why ?? 'nowhere to put it'
}
