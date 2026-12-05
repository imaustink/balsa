import type { Kind, Node } from './components'
import type { Reach } from './reach'

// The app drawn the way traffic reaches it, left to right: who connects (the
// internet, the LAN, other apps in the cluster), through the router, into a
// website or the load balancer, through a sign-in or a port, to the app. Then
// what the app uses: its data (and the data's backups) and its config.
//
// The component tree (buildTree) still says what hangs off what, for adding
// and removing; this is only how it's drawn.

export type Zone = 'internet' | 'lan' | 'cluster'

export const ZONES: Record<Zone, { label: string; line: string; hue: number }> = {
  internet: { label: 'Internet', line: 'via your router', hue: 38 },
  lan: { label: 'LAN', line: 'your network', hue: 318 },
  cluster: { label: 'Cluster', line: 'other apps', hue: 210 },
}

/** Which column each kind stands in. */
const COL: Record<Kind, number> = {
  forward: 1, policy: 1, dns: 1, website: 2, lb: 2, signin: 3, port: 3, app: 4,
  postgres: 5, volume: 5, env: 5, secret: 5, reload: 5, health: 5, resources: 5, backup: 6,
}
export const APP_COL = COL.app

/** traffic: requests on their way to the app. data: the app's own
 *  connections to its storage, and backups leaving it. config: what the app
 *  is set up with. blocked: traffic a firewall rule stops. */
export type EdgeKind = 'traffic' | 'data' | 'config' | 'blocked'

/** A box on the drawing: a component (node), where traffic comes from
 *  (zone), or where a standalone component leads (dest). */
export interface FlowNode {
  id: string; col: number; node?: Node; zone?: Zone; dest?: { title: string; line: string }
  /** A zone of the router's firewall, in place of the zone's own name. */
  label?: string; line?: string
}

/** What the firewall adds to the drawing: which of your zones reach the
 *  load balancer and the website, and the rules staged on them. */
export interface FlowExtras {
  reach?: (n: Node) => Reach[] | undefined
  rules?: { node: Node; on: 'lb' | 'website'; from: string; block: boolean }[]
}
export interface FlowEdge { from: string; to: string; kind: EdgeKind }
export interface Flow { nodes: FlowNode[]; edges: FlowEdge[] }

export function flowOf(app: Node, x: FlowExtras = {}): Flow {
  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []
  const add = (n: Node) => { nodes.push({ id: n.id, col: COL[n.kind], node: n }); return n.id }
  const zone = (z: Zone) => {
    const id = `zone:${z}`
    if (!nodes.some(n => n.id === id)) nodes.push({ id, col: 0, zone: z })
    return id
  }
  const edge = (from: string, to: string, kind: EdgeKind = 'traffic') => edges.push({ from, to, kind })
  // One of your firewall's zones: where traffic on your own network starts.
  const fwZone = (name: string, line: string) => {
    const id = `zone:fw:${name}`
    if (!nodes.some(n => n.id === id)) nodes.push({ id, col: 0, zone: 'lan', label: name, line })
    return id
  }
  // From each zone that reaches it, by the firewall; else the LAN as a whole.
  const fromLAN = (n: Node) => {
    const r = x.reach?.(n)
    if (r) r.forEach(z => edge(fwZone(z.zone, z.line), n.id))
    else edge(zone('lan'), n.id)
  }
  const rulesOn = (n: Node, on: 'lb' | 'website') => {
    for (const r of x.rules ?? []) if (r.on === on) { edge(fwZone(r.from, r.block ? 'kept out' : 'by a new rule'), add(r.node)); edge(r.node.id, n.id, r.block ? 'blocked' : 'traffic') }
  }

  add(app)
  for (const c of app.children) {
    switch (c.kind) {
      case 'website': {
        add(c)
        if (c.zone === 'lan') fromLAN(c)
        else edge(zone('internet'), c.id)
        rulesOn(c, 'website')
        const gate = c.children.find(x => x.kind === 'signin')
        if (gate) { edge(c.id, add(gate)); edge(gate.id, app.id) } else edge(c.id, app.id)
        break
      }
      case 'lb':
        add(c)
        fromLAN(c)
        rulesOn(c, 'lb')
        for (const p of c.children) {
          edge(c.id, add(p)); edge(p.id, app.id)
          // Through the router to the load balancer's address.
          for (const f of p.children) { edge(zone('internet'), add(f)); edge(f.id, c.id) }
        }
        break
      case 'port': // not on a load balancer: only the cluster reaches it
        edge(zone('cluster'), add(c)); edge(c.id, app.id)
        break
      default: {
        const kind: EdgeKind = c.kind === 'postgres' || c.kind === 'volume' ? 'data' : 'config'
        edge(app.id, add(c), kind)
        for (const b of c.children) edge(c.id, add(b), 'data')
      }
    }
  }
  return { nodes, edges }
}

/** A component on its own: who reaches it, it, and where it leads. A
 *  forward is the internet's way in; a record is how the LAN finds a name. */
export function flowOfLoose(n: Node, dest: { title: string; line: string }, from?: { label: string; block: boolean }): Flow {
  const z: Zone = n.kind === 'dns' || n.kind === 'policy' ? 'lan' : 'internet'
  const to = `${n.id}:dest`
  const src: FlowNode = { id: `${n.id}:zone`, col: 0, zone: z, ...(from ? { label: from.label, line: 'your network' } : {}) }
  const out: EdgeKind = n.kind === 'dns' ? 'config' : from?.block ? 'blocked' : 'traffic'
  return {
    nodes: [{ id: to, col: APP_COL, dest }, src, { id: n.id, col: COL[n.kind], node: n }],
    edges: [{ from: src.id, to: n.id, kind: 'traffic' }, { from: n.id, to, kind: out }],
  }
}

export interface Box { id: string; col: number; x: number; y: number; w: number; h: number; f: FlowNode }
export interface Wire { from: string; to: string; kind: EdgeKind; points: { x: number; y: number }[] }
export interface Placed { boxes: Map<string, Box>; wires: Wire[]; cols: { col: number; x: number; w: number }[]; width: number; height: number }

export interface Dims { w: number; zoneW: number; h: number; zoneH: number; gx: number; gy: number }

/** Columns, left to right; in each, the components lined up with what
 *  they lead to (on the left) or come from (on the right), outward from the
 *  app. An edge that skips a column passes through a gap kept for it. */
export function place(fl: Flow, d: Dims, within?: number[]): Placed {
  const cols = within ?? [...new Set(fl.nodes.map(n => n.col))].sort((a, b) => a - b)
  const rank = new Map(cols.map((c, i) => [c, i]))
  const widthOf = (c: number) => (c === 0 ? d.zoneW : d.w)
  const xs = new Map<number, number>()
  let x = 0
  for (const c of cols) { xs.set(c, x); x += widthOf(c) + d.gx }

  // Split edges that skip columns into hops through waypoints.
  type Item = { id: string; col: number; h: number; order: number; f?: FlowNode }
  const items = new Map<string, Item>()
  fl.nodes.forEach((f, i) => items.set(f.id, { id: f.id, col: f.col, h: f.node ? d.h : d.zoneH, order: i, f }))
  const hops: { from: string; to: string }[] = []
  const chains = fl.edges.map(e => {
    const a = items.get(e.from)!, b = items.get(e.to)!
    const chain = [a.id]
    for (let r = rank.get(a.col)! + 1; r < rank.get(b.col)!; r++) {
      const id = `via:${e.from}>${e.to}:${r}`
      // Ordered with whichever end is nearer the app.
      const near = Math.abs(a.col - APP_COL) < Math.abs(b.col - APP_COL) ? a : b
      items.set(id, { id, col: cols[r], h: 0, order: near.order + 0.5 })
      chain.push(id)
    }
    chain.push(b.id)
    for (let i = 1; i < chain.length; i++) hops.push({ from: chain[i - 1], to: chain[i] })
    return { e, chain }
  })

  const y = new Map<string, number>() // centres
  // Lined up from the app (or where a standalone component leads).
  const anchor = fl.nodes.find(n => n.col === APP_COL)
  if (anchor) y.set(anchor.id, 0)
  const inCol = (c: number) => [...items.values()].filter(it => it.col === c)
  const settle = (c: number, toward: (id: string) => string[]) => {
    const col = inCol(c).map(it => {
      const ns = toward(it.id).filter(n => y.has(n))
      return { it, want: ns.length ? ns.reduce((s, n) => s + y.get(n)!, 0) / ns.length : 0 }
    }).sort((a, b) => a.want - b.want || a.it.order - b.it.order)
    if (!col.length) return
    const gap = (a: Item, b: Item) => (a.h + b.h) / 2 + (a.h && b.h ? d.gy : d.gy / 2)
    const ys: number[] = []
    col.forEach((c, i) => { ys.push(i ? Math.max(c.want, ys[i - 1] + gap(col[i - 1].it, c.it)) : c.want) })
    const shift = col.reduce((s, c) => s + c.want, 0) / col.length - ys.reduce((s, v) => s + v, 0) / ys.length
    col.forEach((c, i) => y.set(c.it.id, ys[i] + shift))
  }
  const succ = (id: string) => hops.filter(h => h.from === id).map(h => h.to)
  const pred = (id: string) => hops.filter(h => h.to === id).map(h => h.from)
  for (const c of [...cols].reverse()) if (c < APP_COL) settle(c, succ)
  for (const c of cols) if (c > APP_COL) settle(c, pred)
  for (const it of items.values()) if (!y.has(it.id)) y.set(it.id, 0)

  let top = Infinity, bottom = -Infinity
  for (const it of items.values()) {
    top = Math.min(top, y.get(it.id)! - it.h / 2)
    bottom = Math.max(bottom, y.get(it.id)! + it.h / 2)
  }
  const boxes = new Map<string, Box>()
  for (const it of items.values()) {
    if (!it.f) continue
    boxes.set(it.id, { id: it.id, col: it.col, x: xs.get(it.col)!, y: y.get(it.id)! - it.h / 2 - top, w: widthOf(it.col), h: it.h, f: it.f })
  }
  // A wire leaves a box's right side and enters the next one's left; through
  // a waypoint it runs straight across the column.
  const wires: Wire[] = chains.map(({ e, chain }) => {
    const pts: { x: number; y: number }[] = []
    chain.forEach((id, i) => {
      const it = items.get(id)!, cx = xs.get(it.col)!, cy = y.get(id)! - top
      if (i > 0) pts.push({ x: cx, y: cy })
      if (i < chain.length - 1) pts.push({ x: cx + widthOf(it.col), y: cy })
    })
    return { from: e.from, to: e.to, kind: e.kind, points: pts }
  })
  return {
    boxes, wires,
    cols: cols.map(c => ({ col: c, x: xs.get(c)!, w: widthOf(c) })),
    width: x - d.gx, height: Math.max(0, bottom - top),
  }
}

/** Several drawings on one grid, one under another, their columns shared:
 *  the app first, then each component that stands on its own. */
export function placeAll(flows: Flow[], d: Dims, groupGap = 36): Placed {
  const cols = [...new Set(flows.flatMap(f => f.nodes.map(n => n.col)))].sort((a, b) => a - b)
  const out: Placed = { boxes: new Map(), wires: [], cols: [], width: 0, height: 0 }
  let top = 0
  for (const fl of flows) {
    const p = place(fl, d, cols)
    for (const b of p.boxes.values()) out.boxes.set(b.id, { ...b, y: b.y + top })
    for (const w of p.wires) out.wires.push({ ...w, points: w.points.map(pt => ({ x: pt.x, y: pt.y + top })) })
    out.cols = p.cols
    out.width = p.width
    top += p.height + groupGap
  }
  out.height = Math.max(0, top - groupGap)
  return out
}

/** An SVG path through a wire's points: curves across the gaps between
 *  columns, straight through the columns it passes. */
export function wirePath(pts: { x: number; y: number }[]) {
  let p = `M${pts[0].x},${pts[0].y}`
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    if (i % 2 === 0) { p += ` L${b.x},${b.y}`; continue } // across a column
    const k = (b.x - a.x) * 0.5
    p += ` C${a.x + k},${a.y} ${b.x - k},${b.y} ${b.x},${b.y}`
  }
  return p
}
