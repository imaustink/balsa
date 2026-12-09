import { memo, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Container, Forward, Node, Pod, RemoteClient, Router, Service, SiteCheck, Snapshot, Volume } from '../lib/api'
import { chainDown, chainUp, classifyRecords, goesLabel, networkLabel, nodeNetwork, nodesElsewhere, subnetParts, type Rec } from '../lib/records'
import { networkOf } from '../lib/firewall'
import { columnH, columnOffsets, recordColumns, RecordColumnView, type RecColumn } from './PublicDNS'
import { ago, fmtBytes, fmtCPU, podLimits, servedPods, type StagedApp, type Unit } from '../lib/model'
import { siteChecks, siteLine, siteTone } from '../lib/network'
import { Beam, CLOUD_Z, boxFaces, IsoBox, IsoCylinder, IsoLabel, IsoSlab, LabelStack, Motion, MotionLayers, P, faceMatrix, pts, trafficStyle } from './iso'
import { uplinks, jobState } from '../lib/backups'
import { BackupLink, BackupStation, BackupTip, type StationPlace } from './BackupStation'
import { ProviderStation, ProviderTip, type ProviderPlace } from './ProviderStation'
import { linkOK, providerHue } from '../lib/providers'
import { isPrimary, serverNodes, storeHue, storeState } from '../lib/datastore'
import { DatastoreStation, DatastoreTip, memberTop, type DatastorePlace } from './DatastoreStation'
import { usePanZoom, type Bounds } from './usePanZoom'
import { newestKernels, nodeUpdate, toneHue } from '../lib/nodes'
import { FitText, Server, SideMeter, SLAB_H } from './Server'
import { isAway, remoteLanes, type Lane } from '../lib/vpn'
import { ClientTip, LaneTip, LaneTunnel, RemoteClientView, RemotePlate, type LanePlace } from './Vpn'
import { HomeNetPlate, type HomePlate } from './HomeNet'

const PAD = 0.45
const AWAY_GAP = 3.2, AWAY_M = 1.2 // the away plate: its gap from the network's, its margin
const HOME_GAP = 2.2 // between the plates in that column: room for a plate's name in front of it
const LANE_HEAD = 0.3, LANE_MIN = 3.2, LANE_GAP = 0.6 // a lane's room before its first item, its least length (its header runs along it), and the room between lanes
const CUBE = 0.64
const H_MAX = 2.3
// Gates: an address traffic comes in by, a doorway in the plate's back
// walls: the first this far from its corner, then one every GATE_GAP.
const GATE_H = 1.4
const GATE_FROM = 4.2, GATE_GAP = 3.6
// Between nodes on the plan; the plate's margin past them; how far in from
// the back walls the yard's rows keep; its least depth.
const NODE_GAP = 2.2, PLATE_M = 2.4
// The yard's rows keep this far in from the back walls, and this far from
// a node.
const WALL_IN = 1.6, NODE_CLEAR = 1.2

export type Filter = 'all' | 'tenant' | 'platform'

interface Props {
  snap: Snapshot
  units: Unit[]
  staged: StagedApp[]
  focus?: string | null // unit id selected
  filter: Filter
  onSelect: (unitId: string | null) => void
  onSelectStaged: (s: StagedApp) => void
  onSelectRouter?: () => void
  onSelectBackups?: () => void
  onSelectProviders?: () => void
  // A node clicked: its panel. The node picked, if one is.
  onSelectNode?: (name: string) => void
  pickedNode?: string | null
}

/** Something a pod brings with it, standing beside it on its tile: another
 *  container (a sidecar), or a volume it mounts. */
interface Part { kind: 'container' | 'volume'; name: string; x: number; y: number; w: number; h: number; c?: Container; v?: Volume }
interface GatePlace {
  s: Service; ingress: boolean; wan: boolean; unit?: Unit
  x: number; y: number; z: number; top: [number, number, number]
  side: 'c' | 'l' | 'r' // the back wall it's a doorway in, as seen
  along: 'x' | 'y' // the axis it spans: its wall's
  row: 'in' | 'out' // its label: under the gate, or over it
}
interface PodPlace {
  key: string; pod: Pod; unit: Unit; order: number
  // The main block: its corner, width and height. Alone, it's centred on
  // its cell; with parts, it stands at the back and they stand in front.
  x: number; y: number; w: number; h: number
  cell: { x: number; y: number } // the pod's square on its node
  parts: Part[]
  hidden: number // parts that didn't fit; in the tooltip
  vols: Volume[] // every volume it mounts
  cage: number // memory limit height; 0: no limit
  memFrac: number // usage / limit
  cpuFrac: number // usage / limit (or requests); -1: no ceiling
}
interface NodePlace { node: Node; x: number; y: number; w: number; cx: number; cy: number; pods: PodPlace[] }

/** Tower height for an amount of memory: logarithmic, so a 4 GiB database
 *  and a 20 MiB sidecar both read. */
export function heightFor(bytes: number) {
  const mib = bytes / 2 ** 20
  return 0.38 + Math.min(H_MAX - 0.38, Math.max(0, Math.log2(mib / 8) / 4.2))
}

export function podHeight(p: Pod) {
  // Per-node agents are low stubs, so a drained node reads as empty but for them.
  if (p.perNode) return 0.14
  if (p.memory <= 0) return p.status === 'running' ? 0.55 : 0.4
  return heightFor(p.memory)
}

/** A volume's height: a little taller the more it holds. */
export function volumeHeight(size?: string) {
  const m = /^([\d.]+)\s*([KMGTPE])?i?$/.exec(size ?? '')
  if (!m) return 0.22
  const unit = m[2] ? 2 ** (10 * ('KMGTPE'.indexOf(m[2]) + 1)) : 1
  const gib = (parseFloat(m[1]) * unit) / 2 ** 30
  return 0.22 + Math.min(0.38, Math.max(0, Math.log2(gib + 1) / 12))
}

// A pod's cell is one unit square. With parts, the main block takes the
// back corner; containers line its right side, volumes its front.
const MAIN = 0.54, PART = 0.27, GAP = 0.05, LANE = MAIN + GAP + 0.07

/** The container a pod is for: the biggest that isn't a sidecar. */
export function mainContainer(cs: Container[]) {
  const apps = cs.filter(c => !c.sidecar)
  return [...(apps.length ? apps : cs)].sort((a, b) => b.memory - a.memory)[0]
}

function placePod(pod: Pod, unit: Unit, cx: number, cy: number, order: number, volumes: Map<string, Volume>): PodPlace {
  const key = pod.namespace + '/' + pod.name
  const cs = pod.containers ?? []
  const vols = (pod.volumes ?? []).map(n => volumes.get(pod.namespace + '/' + n) ?? { namespace: pod.namespace, name: n, size: '', phase: 'Unknown' })
  // Per-node agents stay low stubs, alone.
  const main = !pod.perNode && cs.length > 1 ? mainContainer(cs) : undefined
  const others = main ? cs.filter(c => c !== main).sort((a, b) => Number(!!a.sidecar) - Number(!!b.sidecar) || b.memory - a.memory) : []
  const shownVols = pod.perNode ? [] : vols
  // Three places down the side and three across the front; they share the corner.
  const nc = Math.min(others.length, shownVols.length > 2 ? 2 : 3)
  const nv = Math.min(shownVols.length, nc > 2 ? 2 : 3)
  const parts: Part[] = [
    ...others.slice(0, nc).map((c, i): Part => ({
      kind: 'container', name: c.name, c, x: cx + LANE, y: cy + GAP + i * (PART + GAP), w: PART,
      h: c.memory > 0 ? heightFor(c.memory) : 0.4,
    })),
    ...shownVols.slice(0, nv).map((v, i): Part => ({
      kind: 'volume', name: v.name, v, x: cx + GAP + i * (PART + GAP), y: cy + LANE, w: PART, h: volumeHeight(v.size),
    })),
  ]
  const grouped = parts.length > 0
  // Alone, the pod is its whole tower; split, the main block is its own container.
  const h = main ? (main.memory > 0 ? heightFor(main.memory) : podHeight(pod)) : podHeight(pod)
  const pl = podLimits(pod)
  const memLimit = main ? main.memoryLimit ?? 0 : pl.memLimit
  const cpuCap = main ? main.cpuLimit || main.cpuRequest || 0 : pl.cpuCap
  const memUsed = main ? main.memory : pod.memory, cpuUsed = main ? main.cpu : pod.cpu
  const cage = !pod.perNode && memLimit > 0 && memUsed >= 0 ? Math.max(h, heightFor(memLimit)) : 0
  const w = grouped ? MAIN : CUBE
  return {
    key, pod, unit, order, h, w, cage, parts, vols, cell: { x: cx, y: cy },
    hidden: others.length - nc + shownVols.length - nv,
    x: grouped ? cx + GAP : cx + (1 - CUBE) / 2, y: grouped ? cy + GAP : cy + (1 - CUBE) / 2,
    memFrac: memLimit > 0 ? Math.max(0, memUsed) / memLimit : 0,
    cpuFrac: !pod.perNode && cpuCap > 0 && cpuUsed >= 0 ? cpuUsed / cpuCap : -1,
  }
}

/** A site: one host the Ingresses route, standing below the gate it comes
 *  in by, with a beam on to each pod it reaches. */
export interface Site {
  host: string
  name: string // without the cluster's domain
  lan: boolean // LAN-only: every Ingress with it is
  tls: boolean
  targets: { unit: Unit; pods: PodPlace[] }[] // one host can reach more than one app
  svcs: string[] // the Services its Ingresses send it to (SvcPlace keys)
  direct: { unit: Unit; pods: PodPlace[] }[] // an Ingress that names no Service: straight to the pods
  gate?: GatePlace
  x: number; y: number // where it stands, in the world
}

/** A host without the cluster's domain. */
export function siteName(host: string, domain?: string) {
  return domain && host.endsWith('.' + domain) ? host.slice(0, -domain.length - 1) : host
}

// Sites and Services stand in rows across the yard. Their labels keep their
// size on screen as far out as the zoom the layout is made for (SITE_SCALE).
const SITE_SCALE = 1.8, SITE_PLATE = 15, SITE_BAR = 6, SITE_STEM = 12, SITE_D0 = 4.6, SITE_ROW = 3.1
// Screen pixels per world unit across the screen.
const ROW_PX = 2 * Math.cos(Math.PI / 6) * Math.SQRT1_2 * 30

/** Places items in rows running left to right on screen, stacked frontward
 *  from `origin` (the plan's back corner): each row as wide as `clear`
 *  allows. Items keep their order left to right (they're dealt into
 *  columns), so sorted items keep their wires from crossing. Items that
 *  don't fit by `maxD` are left out: check the length. */
export function layoutSites<T>(items: T[], o: {
  origin: [number, number]; clear: (x: number, y: number) => boolean; spacing: number
  from?: number /* how far in from the origin the first row is */; row?: number /* between rows */; maxD?: number
}): { item: T; x: number; y: number }[] {
  if (!items.length) return []
  const ux = Math.SQRT1_2, uy = Math.SQRT1_2 // frontward
  const tx = Math.SQRT1_2, ty = -Math.SQRT1_2 // to the right, on screen
  const [bx, by] = o.origin
  const clear = o.clear
  // Every row there could be: how many each holds.
  const rows: { cx: number; cy: number; cap: number }[] = []
  for (let d = o.from ?? SITE_D0; d < (o.maxD ?? 120); d += o.row ?? SITE_ROW) {
    const cx = bx + ux * d, cy = by + uy * d
    let hw = 0
    if (clear(cx, cy)) while (hw < 60 && clear(cx + tx * (hw + 0.25), cy + ty * (hw + 0.25)) && clear(cx - tx * (hw + 0.25), cy - ty * (hw + 0.25))) hw += 0.25
    rows.push({ cx, cy, cap: clear(cx, cy) ? Math.floor((2 * hw) / o.spacing) + 1 : 0 })
  }
  // A run of rows that holds them all, as near the origin as it can (then
  // the fewest rows).
  let pick = { from: 0, n: rows.length }
  for (let end = 1; end <= rows.length && pick.n === rows.length; end++) {
    for (let from = end - 1; from >= 0; from--) {
      if (rows.slice(from, end).reduce((a, r) => a + r.cap, 0) >= items.length) { pick = { from, n: end - from }; break }
    }
  }
  // As many in each row as an even share allows, the rest where there's room.
  const used = rows.slice(pick.from, pick.from + pick.n).filter(r => r.cap > 0)
  const counts = used.map(r => Math.min(r.cap, Math.ceil(items.length / used.length)))
  for (let i = 0, left = items.length - counts.reduce((a, b) => a + b, 0); left > 0 && i < used.length; i++) {
    const add = Math.min(left, used[i].cap - counts[i])
    counts[i] += add
    left -= add
  }
  // Dealt column by column: neighbours in the list stand near each other.
  const grid: T[][] = used.map(() => [])
  let k = 0
  for (let col = 0; k < items.length && col < 200; col++) for (let r = 0; r < used.length && k < items.length; r++) if (col < counts[r]) grid[r].push(items[k++])
  return grid.flatMap((row, r) => row.map((item, j) => {
    const off = (j - (row.length - 1) / 2) * o.spacing
    return { item, x: used[r].cx + tx * off, y: used[r].cy + ty * off }
  }))
}

/** How far frontward of `origin` a world point is, along the rows' axis. */
export const depthIn = (x: number, y: number, origin: [number, number]) => ((x - origin[0]) + (y - origin[1])) * Math.SQRT1_2

/** An app's Service an Ingress sends a site's requests to: a chip in a row
 *  below the sites, between them and the pods. */
export interface SvcPlace {
  key: string // namespace/name
  name: string
  s?: Service // undefined: the Ingress names a Service the cluster doesn't have
  unit: Unit
  pods: PodPlace[]
  sites: string[] // the hosts that come to it
  rps: number // requests a second, from Traefik's metrics
  x: number; y: number
}

// Services in rows below the sites: a smaller chip, closer rows.
const SVC_STEM = 8, SVC_H = 12, SVC_ROW = 2.3, SVC_GAP = 2.2

// How far behind the router public DNS stands: its columns' feet clear the
// internet's sign.
const DNS_BACK = 12
// Records standing on a gate start this far (svg px) over its top: over its
// label when that's above it, else just clear of it.
const GATE_LIFT_OUT = 34, GATE_LIFT_IN = 8
const inZone = (domain: string | undefined, n: number) => [domain, `${n} record${n === 1 ? '' : 's'}`, 'external-dns'].filter(Boolean).join(' · ')

/** What a hover lights, by key: records (name and type), sites (hosts),
 *  Services and gates (namespace/name), and whether the internet. Keys, not
 *  objects: a new snapshot rebuilds those, and the hover holds. */
export interface Chain { records: Set<string>; sites: Set<string>; svcs: Set<string>; gates: Set<string>; internet: boolean }
const gateKey = (s: Service) => s.namespace + '/' + s.name

/** A Service's chip: its name and port. */
export const svcLabel = (v: { name: string; s?: Service }) => {
  const ps = v.s?.ports ?? []
  return v.name + (ps.length ? ` :${ps[0].port}${ps.length > 1 ? ` +${ps.length - 1}` : ''}` : '')
}

/** The top of a pod's main block, where beams and links meet it. */
const podTop = (pp: PodPlace): [number, number, number] => [pp.x + pp.w / 2, pp.y + pp.w / 2, SLAB_H + pp.h]

/** The floor plan: a square of N x N cells, one node to a cell. The
 *  router stands at its back corner; the K diagonals of cells nearest it
 *  are the yard, where the sites and Services stand; nodes fill the rest,
 *  back to front, left to right, so the plate is used to its edges. */
// `extra`: cells to keep for other machines on the network (the k3s
// datastore), after the nodes'.
function layout(snap: Snapshot, units: Unit[], K = 0, extra = 0) {
  const volumes = new Map((snap.volumes ?? []).map(v => [v.namespace + '/' + v.name, v]))
  const unitOf = new Map<string, Unit>()
  const unitIdx = new Map<string, number>()
  units.forEach((u, i) => { unitOf.set(u.id, u); unitIdx.set(u.id, i) })
  const all = snap.nodes ?? []
  // The nodes on the network stand on its plate; those at home on another
  // network, on a plate for it; those in through a VPN (and not seen at
  // home), off it, on a plate of their own.
  const elsewhere = nodesElsewhere(snap, nodeNetwork(snap)?.net)
  const moved = new Set(elsewhere.flatMap(e => e.nodes.map(n => n.name)))
  const nodes = all.filter(n => !isAway(n) && !moved.has(n.name)), awayNodes = all.filter(isAway)
  const byNode = new Map<string, Pod[]>()
  for (const n of all) byNode.set(n.name, [])
  const unscheduled: Pod[] = []
  for (const u of units) for (const p of u.pods) {
    const list = byNode.get(p.node)
    if (list) list.push(p)
    else unscheduled.push(p)
  }
  const max = Math.max(4, ...[...byNode.values()].map(l => l.length))
  const side = Math.ceil(Math.sqrt(max))
  const w = side + PAD * 2

  const place = (list: Pod[], x0: number, y0: number, sideN: number): PodPlace[] => {
    // Workloads first (at the back), per-node agents after them, in front.
    const sorted = [...list].sort((a, b) =>
      (Number(!!a.perNode) - Number(!!b.perNode)) ||
      (unitIdx.get(a.namespace)! - unitIdx.get(b.namespace)!) || a.name.localeCompare(b.name))
    return sorted.map((pod, i) => {
      const c = i % sideN, r = Math.floor(i / sideN)
      return placePod(pod, unitOf.get(pod.namespace)!, x0 + PAD + c, y0 + PAD + r, c + r, volumes)
    }).sort((a, b) => a.order - b.order)
  }

  const total = nodes.length + (unscheduled.length ? 1 : 0) + extra
  // The cells past the yard's K diagonals, on a plan NC cells along x and NR
  // along y: the smallest plan that holds every node, then the squarest.
  const free = (nc: number, nr: number) => { let k = 0; for (let c = 0; c < nc; c++) for (let r = 0; r < nr; r++) if (c + r >= K) k++; return k }
  let best = { nc: 1, nr: 1, area: Infinity, skew: Infinity }
  const most = total + K + 1
  for (let nc = Math.max(1, K); nc <= most; nc++) for (let nr = Math.max(1, K); nr <= most; nr++) {
    if (free(nc, nr) < total) continue
    const area = nc * nr, skew = Math.abs(nc - nr)
    if (area < best.area || (area === best.area && skew < best.skew)) best = { nc, nr, area, skew }
  }
  const { nc: NC, nr: NR } = best
  const cells: { c: number; r: number }[] = []
  for (let c = 0; c < NC; c++) for (let r = 0; r < NR; r++) if (c + r >= K) cells.push({ c, r })
  // Filled from the front corner back, so the cells left over are at the
  // yard's edge (more room for it) and not a bare patch at the front; a
  // part-filled diagonal from its middle out. Then nearest the yard first and
  // left to right on screen, so names read in order.
  const used = cells.sort((a, b) => (b.c + b.r) - (a.c + a.r) || Math.abs(a.c - a.r) - Math.abs(b.c - b.r)).slice(0, total)
    .sort((a, b) => (a.c + a.r) - (b.c + b.r) || (a.c - a.r) - (b.c - b.r))
  const pitch = w + NODE_GAP
  const at = (i: number, size: number) => {
    const { c, r } = used[i]
    const x = c * pitch + (w - size) / 2, y = r * pitch + (w - size) / 2
    return { x, y, cx: x + size / 2, cy: y + size / 2 }
  }
  const placed: NodePlace[] = nodes.map((node, i) => {
    const p = at(i, w)
    return { node, w, ...p, pods: place(byNode.get(node.name)!, p.x, p.y, side) }
  })
  let pending: NodePlace | null = null
  if (unscheduled.length) {
    const s = Math.max(2, Math.ceil(Math.sqrt(unscheduled.length)))
    const p = at(nodes.length, s + PAD * 2)
    pending = { node: { name: 'unscheduled' } as Node, w: s + PAD * 2, ...p, pods: place(unscheduled, p.x, p.y, s) }
  }
  const first = nodes.length + (unscheduled.length ? 1 : 0)
  const extras = Array.from({ length: extra }, (_, i) => ({ ...at(first + i, w), w }))
  // The plate: the cells, and a margin all round.
  const plate = { x0: -PLATE_M, y0: -PLATE_M, x1: NC * pitch - NODE_GAP + PLATE_M, y1: NR * pitch - NODE_GAP + PLATE_M }
  // From away: a plate off the network's right edge, a lane on it for each
  // way in (the router's VPN servers and Teleport, and node tunnels it
  // doesn't report), its nodes and its clients in a column; the tunnels
  // come to it along the outside of the right wall.
  const ax = plate.x1 + AWAY_GAP + AWAY_M
  const lanes = remoteLanes(snap.network?.remoteAccess, awayNodes)
  const off: NodePlace[] = [] // the nodes off the network's plate
  const cs = Math.min(1.1, w * 0.3) // a client's box
  const step = Math.min(0.3, (AWAY_M - 0.5) / Math.max(1, lanes.length - 1))
  let y = 0
  const lanePlaces: LanePlace[] = lanes.map((lane, j) => {
    const y0 = y
    y += LANE_HEAD
    const ns = lane.nodes.map(node => {
      const p: NodePlace = { node, w, x: ax, y, cx: ax + w / 2, cy: y + w / 2, pods: place(byNode.get(node.name)!, ax, y, side) }
      off.push(p)
      y += pitch
      return p
    })
    const clients = lane.clients.map(c => {
      const p = { c, x: ax, y, s: cs, cx: ax + cs / 2, cy: y + cs / 2 }
      y += cs + 0.7
      return p
    })
    const ends = [...ns.map(n => n.cy), ...clients.map(c => c.cy)]
    y = Math.max(y, y0 + LANE_MIN)
    // Nested so they never cross: the back lane's tunnel turns in nearest
    // the column and runs furthest from the wall.
    const k = lanes.length - 1 - j
    const lp = { lane, x: ax, w, y0, y1: y, k, tx: ax - AWAY_M + 0.3 + k * step, endY: ends.length ? Math.max(...ends) : y0 + 1, nodes: ns, clients }
    y += LANE_GAP
    return lp
  })
  const awayPlate = lanes.length ? { x0: ax - AWAY_M, y0: -AWAY_M, x1: ax + w + AWAY_M, y1: y - LANE_GAP + AWAY_M * 0.6 } : null
  // At home, on other networks: a plate for each in the same column, in
  // front of the away plate (its tunnels come in behind them).
  let hy = awayPlate ? awayPlate.y1 + HOME_GAP + AWAY_M : 0
  const homePlates: HomePlate[] = elsewhere.map(e => {
    const y0 = hy
    const ns = e.nodes.map(node => {
      const p: NodePlace = { node, w, x: ax, y: hy, cx: ax + w / 2, cy: hy + w / 2, pods: place(byNode.get(node.name)!, ax, hy, side) }
      off.push(p)
      hy += pitch
      return p
    })
    const p = { x0: ax - AWAY_M, y0: y0 - AWAY_M, x1: ax + w + AWAY_M, y1: hy - NODE_GAP + AWAY_M * 0.6 }
    hy = p.y1 + HOME_GAP + AWAY_M
    return { ...e, p, nodes: ns }
  })
  return { placed: [...placed, ...off], lanes: lanePlaces, awayPlate, homePlates, pending, extras, w, plate, K }
}

const statusClass = (p: Pod) => `pod s-${p.status}`
const fracHue = (f: number) => (f > 0.9 ? 352 : f > 0.75 ? 40 : 160)

interface NodeViewProps {
  n: NodePlace
  pending?: boolean
  active: ReadonlySet<string> | null // the units lit; the rest fade
  filter: Filter
  newest?: Map<string, string> // the newest kernel per OS and arch
  picked?: boolean
  onPick?: (node: string) => void
}

const dimmedBy = (active: ReadonlySet<string> | null, filter: Filter) => (u: Unit) =>
  active ? !active.has(u.id) : filter !== 'all' && (filter === 'tenant' ? u.kind !== 'tenant' : u.kind === 'tenant')

/** One node and its pods. Memoized: hovering moves a tooltip, it doesn't
 *  redraw the cluster. */
const NodeView = memo(function NodeView({ n, pending = false, active, filter, newest, picked, onPick }: NodeViewProps) {
  const { node } = n
  const dimmed = dimmedBy(active, filter)
  // -1: unknown (no metrics-server)
  const cpu = node.cpu?.capacity && node.cpu.used >= 0 ? node.cpu.used / node.cpu.capacity : -1
  const mem = node.memory?.capacity && node.memory.used >= 0 ? node.memory.used / node.memory.capacity : -1
  const up = pending ? null : nodeUpdate(node, newest)
  const label = node.name.toUpperCase()
  // The hardware on its front, short: the face is narrow. Its OS on its side.
  const cores = (node.cpu?.capacity ?? -1) >= 0 ? `${+(node.cpu.capacity / 1000).toFixed(1)} CPU` : '—'
  const spec = pending ? '' : `${node.arch} · ${cores} · ${fmtBytes(node.memory.capacity)}${!node.ready ? ' · NOT READY' : ''}`
  // A cordoned node: amber, with a sign saying how far its drain has got
  // (per-node agents stay; a drain skips them).
  const cordoned = !pending && node.unschedulable
  const toMove = n.pods.filter(pp => !pp.pod.perNode && pp.pod.status !== 'completed').length
  const agents = n.pods.length - toMove

  const hue = pending || cordoned ? 40 : !node.ready ? 350 : 190
  // An update worth a sign above the node (a cordon's sign comes first).
  const sign = up && !cordoned && node.ready ? { applying: 'UPDATING', reboot: 'REBOOT PENDING', pending: 'UPDATE QUEUED' }[up.tone as string] : undefined
  return (
    <g className={`node${cordoned ? ' cordoned' : ''}${picked ? ' picked' : ''}${onPick && !pending ? ' pickable' : ''}`}
      // The node: anything of it but its pods (those open their app).
      onClick={onPick && !pending ? e => {
        if ((e.target as Element).closest?.('.pod, .pod-tile, .pod-vol, .pod-mount')) return
        e.stopPropagation(); onPick(node.name)
      } : undefined}>
      {/* A server: its name and hardware, bays and lights on its front, its
          OS and load on its side. The unscheduled tile is a bare slab. */}
      <Server x={n.x} y={n.y} w={n.w} hue={hue} dashed={pending || node.unschedulable}
        active={picked || (!!active && n.pods.some(p => active.has(p.unit.id)))}
        name={label} title={node.name} spec={spec} plain={pending}
        power={!node.ready ? 'down' : cordoned ? 'held' : 'on'}
        led={up ? (cx, cy) => (
          <g className={`update-led t-${up.tone}`} style={{ '--hue': toneHue[up.tone] } as React.CSSProperties}>
            <title>{`${node.name}: ${up.label}\n${up.os} · kernel ${node.kernel} · ${node.kubelet}${up.detail.length ? '\n' + up.detail.join('\n') : ''}`}</title>
            <circle cx={cx} cy={cy} r={4.6} className="led-halo" />
            <circle cx={cx} cy={cy} r={2.2} className="led-core" />
            {up.tone === 'applying' && <circle cx={cx} cy={cy} r={4} className="led-spin" />}
          </g>
        ) : undefined}
        side={W => <>
          {up?.os && <g transform="translate(8, 12)"><FitText className="node-meta" text={up.os} width={W - 16} min={0.6} /></g>}
          <SideMeter W={W} y={up?.os ? 24 : 17} name="CPU" val={cpu} />
          <SideMeter W={W} y={up?.os ? 36 : 29} name="MEM" val={mem} />
        </>} />
      {n.pods.map(pp => <PodView key={pp.key} pp={pp} dim={dimmed(pp.unit)} lit={!!active?.has(pp.unit.id)} />)}
      {cordoned && (
        <g className="cordon-sign">
          <IsoLabel x={n.cx} y={n.cy} z={SLAB_H + 2.8} className="cordon-title">
            {toMove === 0 ? 'DRAINED' : 'CORDONED'}
          </IsoLabel>
          <IsoLabel x={n.cx} y={n.cy} z={SLAB_H + 2.8} dy={16} className="cordon-sub">
            {toMove === 0
              ? `${agents} per-node pod${agents === 1 ? '' : 's'} left`
              : `${toMove} pod${toMove === 1 ? '' : 's'} to move${agents ? ` · ${agents} per-node` : ''}`}
          </IsoLabel>
        </g>
      )}
      {sign && up && (
        <g className={`update-sign t-${up.tone}`} style={{ '--hue': toneHue[up.tone] } as React.CSSProperties}>
          <IsoLabel x={n.cx} y={n.cy} z={SLAB_H + 2.8} className="update-title">{sign}</IsoLabel>
          <IsoLabel x={n.cx} y={n.cy} z={SLAB_H + 2.8} dy={16} className="update-sub">
            {up.tone === 'reboot' ? `${up.os} · kured reboots it in its window` : up.detail.find(d => !d.includes('latest run done')) ?? up.os}
          </IsoLabel>
        </g>
      )}
      {n.pods.filter(pp => (pp.pod.status === 'crash' || pp.pod.status === 'error') && !dimmed(pp.unit)).map(pp => {
        const [mx, my] = P(pp.x + pp.w / 2, pp.y + pp.w / 2, SLAB_H + Math.max(pp.h, pp.cage) + 0.55)
        return (
          <Motion key={'!' + pp.key} layer="over"><g className="alarm-mark">
            <polygon points={`${mx},${my - 9} ${mx + 8},${my + 5} ${mx - 8},${my + 5}`} />
            <text x={mx} y={my + 3.5}>!</text>
          </g></Motion>
        )
      })}
    </g>
  )
})

/** A pod: a tower as tall as its memory, with a dashed cage up to its memory
 *  limit and a strip on its side filled to its CPU ceiling. A pod with more
 *  than one container, or with volumes, stands on a tile of its own: its main
 *  container at the back, the others down its right side, its volumes
 *  (cylinders, wired to it across the tile) along its front. */
function PodView({ pp, dim, lit }: { pp: PodPlace; dim: boolean; lit: boolean }) {
  const p = pp.pod, u = pp.unit
  const bad = p.status === 'crash' || p.status === 'error'
  const wait = p.status === 'pending' || p.status === 'starting'
  const hue = bad ? 352 : u.hue
  const sat = bad ? 80 : p.perNode ? 22 : u.kind === 'tenant' ? 68 : 42
  const light = bad ? 56 : p.perNode ? 40 : u.kind === 'tenant' ? 56 : 50
  const cls = statusClass(p) + (p.perNode ? ' per-node' : '') + (dim ? ' dim' : '') + (lit ? ' lit' : '')
  const z0 = SLAB_H
  const common = { hue, sat, variant: p.status === 'pending' ? 'wire' as const : 'solid' as const, edge: wait ? 'hsl(42 100% 70%)' : undefined }
  const { x, y, w } = pp
  const mainBlock = (
    <g key="main">
      <IsoBox x={x} y={y} z={z0} w={w} d={w} h={pp.h} light={light} glow={lit || bad} {...common} />
      {pp.cpuFrac >= 0 && pp.h > 0.3 && (() => {
        // On the right face, by the front corner.
        const f = Math.min(1, pp.cpuFrac), y0 = y + w - 0.15, y1 = y + w - 0.05, zt = z0 + 0.04 + (pp.h - 0.08) * f
        return (
          <g className="cpu-strip">
            <polygon points={pts([P(x + w, y0, z0 + 0.04), P(x + w, y1, z0 + 0.04), P(x + w, y1, z0 + pp.h - 0.04), P(x + w, y0, z0 + pp.h - 0.04)])} fill="hsl(200 40% 6% / .7)" />
            <polygon points={pts([P(x + w, y0, z0 + 0.04), P(x + w, y1, z0 + 0.04), P(x + w, y1, zt), P(x + w, y0, zt)])} fill={`hsl(${fracHue(pp.cpuFrac)} 100% 62%)`} />
          </g>
        )
      })()}
      {pp.cage > pp.h + 0.02 && <Cage x={x} y={y} w={w} z0={z0 + pp.h} z1={z0 + pp.cage} hue={fracHue(pp.memFrac)} hot={pp.memFrac > 0.9} />}
    </g>
  )
  if (!pp.parts.length) return <g className={cls} data-pod={pp.key}>{mainBlock}</g>
  const { cell } = pp
  const tile = pts([P(cell.x + 0.01, cell.y + 0.01, z0), P(cell.x + 0.99, cell.y + 0.01, z0), P(cell.x + 0.99, cell.y + 0.99, z0), P(cell.x + 0.01, cell.y + 0.99, z0)])
  // Back to front, so nearer things cover farther ones.
  const drawn = [
    { d: x + y + w, el: mainBlock },
    ...pp.parts.map(pt => ({
      d: pt.x + pt.y + pt.w,
      el: pt.kind === 'volume'
        ? <g key={pt.name} className={`pod-vol ${pt.v?.phase === 'Bound' ? '' : 'unbound'}`}>
            <IsoCylinder x={pt.x + pt.w / 2} y={pt.y + pt.w / 2} z={z0} r={pt.w / 2} h={pt.h} hue={hue} variant={pt.v?.phase === 'Bound' ? 'solid' : 'holo'} />
          </g>
        : <IsoBox key={pt.name} x={pt.x} y={pt.y} z={z0} w={pt.w} d={pt.w} h={pt.h} light={light - (pt.c?.sidecar ? 8 : 4)}
            {...common} edge={pt.c && !pt.c.ready && pt.c.state !== 'running' ? 'hsl(42 100% 70%)' : common.edge} className="pod-part" />,
    })),
  ].sort((a, b) => a.d - b.d)
  const [mx, my] = P(x + w / 2, y + w / 2, z0)
  return (
    <g className={cls + ' grouped'} data-pod={pp.key}>
      <polygon points={tile} className="pod-tile" fill={`hsl(${hue} 100% 60% / .16)`} stroke={`hsl(${hue} 100% 66% / .7)`} />
      {/* each volume wired to the pod, along the tile */}
      {pp.parts.filter(pt => pt.kind === 'volume').map(pt => {
        const [vx, vy] = P(pt.x + pt.w / 2, pt.y + pt.w / 2, z0)
        return <line key={'w' + pt.name} x1={mx} y1={my} x2={vx} y2={vy} className="pod-mount" stroke={`hsl(${hue} 100% 70%)`} />
      })}
      {drawn.map(d => d.el)}
    </g>
  )
}

/** The headroom between a pod's memory use and its limit: the visible edges
 *  of a box, dashed. */
function Cage({ x, y, w, z0, z1, hue, hot }: { x: number; y: number; w: number; z0: number; z1: number; hue: number; hot: boolean }) {
  const top = pts([P(x, y, z1), P(x + w, y, z1), P(x + w, y + w, z1), P(x, y + w, z1)])
  const edge = (ex: number, ey: number) => { const a = P(ex, ey, z0), b = P(ex, ey, z1); return `M${a[0].toFixed(1)},${a[1].toFixed(1)}L${b[0].toFixed(1)},${b[1].toFixed(1)}` }
  return (
    <g className={hot ? 'cage hot' : 'cage'} stroke={`hsl(${hue} 100% 70%)`}>
      <polygon points={top} fill={`hsl(${hue} 100% 60% / ${hot ? 0.16 : 0.05})`} />
      <path d={edge(x, y + w) + edge(x + w, y + w) + edge(x + w, y)} fill="none" />
    </g>
  )
}

export function ClusterScene({ snap, units, staged, focus, filter, onSelect, onSelectStaged, onSelectRouter, onSelectBackups, onSelectProviders, onSelectNode, pickedNode }: Props) {
  // The motion layers, once they're in the page.
  const [under, setUnder] = useState<SVGGElement | null>(null)
  const [over, setOver] = useState<SVGGElement | null>(null)
  const motion = useMemo(() => ({ under, over }), [under, over])
  const [hover, setHover] = useState<{
    pod?: PodPlace; staged?: StagedApp; router?: boolean; gate?: GatePlace; backup?: StationPlace; provider?: ProviderPlace; datastore?: boolean; lane?: Lane; client?: { lane: Lane; c: RemoteClient }
    site?: Site; svc?: SvcPlace; record?: Rec; unit?: string; units?: string[]; x: number; y: number
  } | null>(null)
  const unitById = useMemo(() => new Map(units.map(u => [u.id, u])), [units])

  // The network the nodes are on: its name on the plate's front edge.
  const net = useMemo(() => nodeNetwork(snap), [snap.router?.firewall, snap.nodes]) // eslint-disable-line react-hooks/exhaustive-deps
  // The k3s datastore: on the plate, in a cell of its own, when every host
  // of it is on the nodes' network; else outside it, along its left wall.
  const store = snap.datastore?.members.length ? snap.datastore : undefined
  const fw = snap.router?.firewall
  const storeInside = !!store && !!net && !!fw && store.members.every(m => networkOf(fw, m.address)?.id === net.net.id)

  // Every host the Ingresses route: a site, in rows across the yard from the
  // plan's back corner; and the Services they send to, in rows below them.
  // The yard is as many diagonals of cells as they need.
  const yard = useMemo(() => { for (let K = 0; ; K++) {
    const L = layout(snap, units, K, storeInside ? store!.members.length : 0)
    const byHost = new Map<string, Omit<Site, 'x' | 'y'>>()
    const svcMap = new Map<string, Omit<SvcPlace, 'x' | 'y'>>()
    const flows = new Map((snap.traffic?.services ?? []).map(f => [f.namespace + '/' + f.service, f.rps]))
    const placed = L.placed.flatMap(n => n.pods)
    const podsOf = (u: Unit, names: Set<string>) => placed.filter(pp => pp.pod.namespace === u.id && names.has(pp.pod.name))
    for (const u of units) for (const ing of u.ingresses) {
      const backends = ing.backends ?? []
      const pods = podsOf(u, servedPods(u, backends.length ? backends : undefined))
      for (const host of ing.hosts ?? []) {
        const st = byHost.get(host) ?? { host, name: siteName(host, snap.cluster.domain), lan: true, tls: false, targets: [], svcs: [], direct: [] }
        st.lan &&= ing.lan
        st.tls ||= ing.tls
        const t = st.targets.find(t => t.unit.id === u.id)
        if (t) t.pods = [...new Set([...t.pods, ...pods])]
        else st.targets.push({ unit: u, pods })
        // The Services it names, each once; none named: straight to the pods.
        for (const b of backends) {
          const key = u.id + '/' + b
          const sv = svcMap.get(key) ?? { key, name: b, s: u.services.find(x => x.name === b), unit: u, pods: podsOf(u, servedPods(u, [b])), sites: [], rps: flows.get(key) ?? 0 }
          if (!sv.sites.includes(host)) sv.sites.push(host)
          if (!st.svcs.includes(key)) st.svcs.push(key)
          svcMap.set(key, sv)
        }
        if (!backends.length) {
          const d = st.direct.find(t => t.unit.id === u.id)
          if (d) d.pods = [...new Set([...d.pods, ...pods])]
          else st.direct.push({ unit: u, pods })
        }
        byHost.set(host, st)
      }
    }
    // Left to right on screen by where their pods are, so wires fan out uncrossed.
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
    const sx = (st: Omit<Site, 'x' | 'y'>) => mean(st.targets.flatMap(t => t.pods).map(pp => P(...podTop(pp))[0]))
    const list = [...byHost.values()].sort((a, b) => sx(a) - sx(b) || a.host.localeCompare(b.host))
    const longest = Math.max(0, ...list.map(st => st.name.length))
    // The widest window (name, padlock, padding), and a gap.
    const spacing = ((longest * 5.7 + 26 + 12) * SITE_SCALE) / ROW_PX
    const corner: [number, number] = [L.plate.x0, L.plate.y0]
    const all = [...L.placed, ...(L.pending ? [L.pending] : [])]
    const clear = (x: number, y: number) => x > L.plate.x0 + WALL_IN && y > L.plate.y0 + WALL_IN && x < L.plate.x1 - WALL_IN && y < L.plate.y1 - WALL_IN &&
      all.every(n => x < n.x - NODE_CLEAR || x > n.x + n.w + NODE_CLEAR || y < n.y - NODE_CLEAR || y > n.y + n.w + NODE_CLEAR)
    const last = K > 40
    const sl = layoutSites(list, { origin: corner, clear, spacing })
    if (sl.length < list.length && !last) continue
    const siteX = new Map(sl.map(({ item, x, y }) => [item.host, P(x, y)[0]]))
    const bySites = (sv: Omit<SvcPlace, 'x' | 'y'>) => mean(sv.sites.map(h => siteX.get(h) ?? 0))
    const byPods = (sv: Omit<SvcPlace, 'x' | 'y'>) => mean(sv.pods.map(pp => P(...podTop(pp))[0]))
    const slist = [...svcMap.values()].sort((a, b) => bySites(a) - bySites(b) || byPods(a) - byPods(b) || a.key.localeCompare(b.key))
    const svcLongest = Math.max(0, ...slist.map(svcLabel).map(l => l.length))
    const svcSpacing = ((svcLongest * 5.1 + 22 + 10) * SITE_SCALE) / ROW_PX
    const deepest = Math.max(SITE_D0, ...sl.map(({ x, y }) => depthIn(x, y, corner)))
    const vl = layoutSites(slist, { origin: corner, clear, spacing: svcSpacing, from: list.length ? deepest + SVC_GAP : SITE_D0, row: SVC_ROW })
    if (vl.length < slist.length && !last) continue
    return {
      L, corner,
      sites: sl.map(({ item, x, y }) => ({ ...item, x, y })),
      svcs: vl.map(({ item, x, y }): SvcPlace => ({ ...item, x, y })),
    }
  } }, [snap, units, storeInside]) // eslint-disable-line react-hooks/exhaustive-deps
  const L = yard.L
  const podByKey = useMemo(() => {
    const m = new Map<string, PodPlace>()
    for (const n of [...L.placed, ...(L.pending ? [L.pending] : [])]) for (const pp of n.pods) m.set(pp.key, pp)
    return m
  }, [L])

  // The plan: one plate for the network the nodes are on, the router on
  // its back corner.
  const corner = yard.corner
  const plate = L.plate

  const lbs = (snap.services ?? []).filter(s => s.type === 'LoadBalancer')
  const traefik = lbs.find(s => s.namespace === 'kube-system' && s.name === 'traefik')
  const traefikPods = new Set(traefik?.pods ?? [])
  // Every LoadBalancer in front of Traefik's pods is the ingress (a LAN one
  // and a WAN one, say).
  const ingressLBs = lbs.filter(s => s === traefik || (s.pods ?? []).some(p => traefikPods.has(p)) || (s.namespace === 'kube-system' && s.name.startsWith('traefik')))
  const otherLBs = lbs.filter(s => !ingressLBs.includes(s))
  // Every address traffic comes in by is a gate: a doorway in the plate's
  // back walls, by the router at its corner. The internet's ingress first,
  // then the LAN's, then the other LoadBalancers, alternating between the
  // right wall and the left, outward from the corner.
  const fwdIPs = new Set((snap.router?.forwards ?? []).filter(f => f.enabled).map(f => f.forwardIP))
  const gates: GatePlace[] = useMemo(() => {
    const wan = (s: Service) => (s.addresses ?? []).some(a => fwdIPs.has(a))
    const list = [
      ...[...ingressLBs].sort((a, b) => Number(wan(b)) - Number(wan(a))),
      ...[...otherLBs].sort((a, b) => Number(wan(b)) - Number(wan(a))),
    ]
    return list.map((s, i) => {
      const k = Math.floor(i / 2), right = i % 2 === 0
      const a = GATE_FROM + k * GATE_GAP
      // The right wall runs along x (y = its back edge); the left along y.
      const x = right ? corner[0] + a : corner[0], y = right ? corner[1] : corner[1] + a
      return {
        s, ingress: ingressLBs.includes(s), wan: wan(s), unit: unitById.get(s.namespace),
        x, y, z: 0, side: right ? 'r' : 'l', along: right ? 'x' : 'y', row: 'out', top: [x, y, GATE_H + 0.2] as [number, number, number],
      }
    })
  }, [lbs.map(s => s.namespace + s.name + (s.addresses?.[0] ?? '')).join(), [...fwdIPs].join(), unitById, corner[0], corner[1]]) // eslint-disable-line react-hooks/exhaustive-deps
  const ingressGates = gates.filter(g => g.ingress)
  const wanGate = ingressGates.find(g => g.wan)
  const lanGate = ingressGates.find(g => !g.wan) ?? ingressGates[0]
  const gateFor = (u: Unit) => (u.ingresses.every(i => i.lan) ? lanGate : wanGate ?? lanGate)
  const sites: Site[] = useMemo(() => yard.sites.map(st => ({ ...st, gate: st.lan ? lanGate : wanGate ?? lanGate })), [yard, lanGate, wanGate])
  const svcs = yard.svcs
  const wanRps = wanGate ? units.filter(u => gateFor(u) === wanGate).reduce((a, u) => a + u.rps, 0) : 0
  // The router: on the plate's back corner, the network's gateway.
  const router = { x: corner[0] - 1.9, y: corner[1] - 1.9, z: 0.8, w: 2.4 }
  const routerTop: [number, number, number] = [router.x + 1.2, router.y + 1.2, router.z + 0.7]
  // Where beams start when there's no gate for them.
  const edgeTop: [number, number, number] = [corner[0] + 1, corner[1] + 1, 1]
  const stagedNew = staged.filter(s => !s.deleting)
  // Staged changes: outside the right wall, past its gates.
  const rightGates = gates.filter(g => g.side === 'r').length
  const holoW = Math.max(3.4, stagedNew.length * 1.9 + 0.6)
  const holo = { x: corner[0] + GATE_FROM + rightGates * GATE_GAP + 2, y: corner[1] - 5, z: 1.2, w: holoW, d: 3 }
  // Outside the network, along its left wall: the datastore k3s keeps the
  // cluster in, the services controllers talk to, then the backup buckets.
  const now = Date.parse(snap.time)
  const ups = useMemo(() => uplinks(snap.backups, now), [snap.backups, now])
  const btargets = snap.backups?.targets ?? []
  const provs = snap.providers ?? []
  const outside = provs.length + btargets.length + (store && !storeInside ? 1 : 0)
  const leftGates = gates.filter(g => g.side === 'l').length
  const slot = (i: number) => ({ x: corner[0] - 6.5, y: corner[1] + GATE_FROM + Math.max(0, leftGates - 1) * GATE_GAP + 3 + i * 6, w: 2.4 })
  const off0 = store && !storeInside ? 1 : 0
  const dstation: DatastorePlace | undefined = store && (() => {
    if (storeInside && L.extras.length >= store.members.length && store.members.length) {
      // A server per host, each in a cell of its own, as a node is.
      const hosts = L.extras.map(c => ({ x: c.x, y: c.y, w: c.w })), c = hosts[0]
      return { d: store, x: c.x, y: c.y, w: c.w, depth: c.w, inside: true, hosts, top: [c.x + c.w / 2, c.y + c.w / 2, 2.5] as [number, number, number] }
    }
    const s = slot(0)
    const w = Math.max(s.w, store.members.length * 0.85)
    return { d: store, x: s.x + s.w - w, y: s.y, w, top: [s.x + s.w / 2, s.y + 1.2, 1.8] }
  })()
  const pstations: ProviderPlace[] = provs.map((p, i) => {
    const s = slot(off0 + i)
    return { p, ...s, top: [s.x + 1.2, s.y + 1.2, CLOUD_Z - 0.85] }
  })
  const stations: StationPlace[] = btargets.map((t, i) => {
    const s = slot(off0 + provs.length + i)
    return { t, ...s, top: [s.x + 1.2, s.y + 1.2, CLOUD_Z - 0.85] }
  })

  // DNS: the records, in columns. Those the internet uses (and names
  // somewhere else) stand behind the router, each linked down to where it
  // goes; those for a gate's LAN address stand on that gate, inside the
  // network, as only the LAN can follow them.
  const wanIP = snap.network?.wan?.ip
  const recs = useMemo(() => classifyRecords(snap.records ?? [], { wanIP, lbs, lanCIDRs: snap.cluster.lanCIDRs }),
    [snap.records, wanIP, lbs.map(s => s.namespace + s.name + (s.addresses ?? []).join()).join()]) // eslint-disable-line react-hooks/exhaustive-deps
  const internetAt: [number, number, number] = [routerTop[0], routerTop[1], 5.2 + 1.3]
  const dns = useMemo(() => {
    if (!recs.length) return null
    const gx = (c: RecColumn) => c.to.kind === 'wan' ? 0
      : c.to.kind === 'gate' ? (() => { const k = (c.to as { gate: string }).gate; const g = gates.find(g => gateKey(g.s) === k); return g ? P(...g.top)[0] : 0 })()
        : Infinity
    const all = recordColumns(recs, snap.cluster.domain).sort((a, b) => gx(a) - gx(b) || a.key.localeCompare(b.key))
    const gateOf = (c: RecColumn) => c.to.kind === 'gate' ? gates.find(g => gateKey(g.s) === (c.to as { gate: string }).gate) : undefined
    const onGates = all.flatMap(c => { const g = gateOf(c); return g ? [{ c, g }] : [] })
    const cols = all.filter(c => !gateOf(c))
    // The first column for the internet stands over it; the rest beside it.
    const wan = cols.findIndex(c => c.to.kind === 'wan')
    const off = columnOffsets(cols, wan)
    // Behind the router, far enough that the tallest column's foot clears
    // the internet's sign.
    const bx = routerTop[0] - DNS_BACK * Math.SQRT1_2, by = routerTop[1] - DNS_BACK * Math.SQRT1_2
    const tx = Math.SQRT1_2, ty = -Math.SQRT1_2 // to the right, on screen
    const placed = cols.map((c, i) => {
      const t = (off[i] * SITE_SCALE) / ROW_PX
      return { c, x: bx + tx * t, y: by + ty * t }
    })
    return { cols: placed, onGates, recs }
  }, [recs, gates, routerTop[0], routerTop[1], snap.cluster.domain]) // eslint-disable-line react-hooks/exhaustive-deps

  const bounds: Bounds = useMemo(() => {
    const all = [...L.placed, ...(L.pending ? [L.pending] : [])]
    const corners = all.flatMap(n => [P(n.x, n.y + n.w, 0), P(n.x + n.w, n.y, 0), P(n.x + n.w, n.y + n.w, 0), P(n.x, n.y, 3)])
    corners.push(P(plate.x0, plate.y0), P(plate.x1, plate.y0), P(plate.x0, plate.y1), P(plate.x1, plate.y1))
    corners.push(P(router.x, router.y, 6.5), P(router.x - 3, router.y + 3, 0), P(router.x + 3, router.y, 0))
    for (const g of gates) { const [gx, gy] = P(...g.top); corners.push([gx - 70, gy - 40], [gx + 70, gy]) }
    if (staged.length) corners.push(P(holo.x, holo.y, 4), P(holo.x + holo.w, holo.y, 3), P(holo.x + holo.w, holo.y + holo.d, 0))
    for (const a of [...(L.awayPlate ? [L.awayPlate] : []), ...L.homePlates.map(h => h.p)]) { corners.push(P(a.x0, a.y0), P(a.x1, a.y0), P(a.x0, a.y1, 0), P(a.x1, a.y1)); corners.push([P(a.x0, a.y1)[0] - 10, P(a.x0, a.y1)[1] + 40]) }
    if (dstation) corners.push(P(dstation.x, dstation.y, 3), P(dstation.x - 4, dstation.y + 2.4 + 3, 0), P(dstation.x + dstation.w, dstation.y + 2.4, 0))
    for (const s of [...stations, ...pstations]) corners.push(P(s.x, s.y, 3), P(s.x - 4, s.y + s.w + 3, 0), P(s.x + s.w, s.y + s.w, 0))
    // Public DNS: each column's foot, its chips, and the sign left of them.
    for (const { c, x, y } of dns?.cols ?? []) {
      const [px, py] = P(x, y, 0)
      const half = (c.w / 2) * SITE_SCALE
      corners.push([px - half, py - columnH(c) * SITE_SCALE - 4], [px + half, py + 8])
    }
    if (dns?.cols.length) { const [px, py] = P(dns.cols[0].x, dns.cols[0].y, 0); corners.push([px - (dns.cols[0].c.w / 2) * SITE_SCALE - 150, py - 30]) }
    for (const { c, g } of dns?.onGates ?? []) {
      const [px, py] = P(...g.top)
      corners.push([px - c.w / 2 - 160, py - columnH(c, GATE_LIFT_OUT) - 10], [px + c.w / 2, py])
    }
    return {
      minX: Math.min(...corners.map(c => c[0])) - 60, maxX: Math.max(...corners.map(c => c[0])) + 30,
      minY: Math.min(...corners.map(c => c[1])) - 40, maxY: Math.max(...corners.map(c => c[1])) + 40,
    }
  }, [L, plate.x0, plate.y0, router.x, router.y, staged.length, holo.x, holo.y, holo.w, holo.d, outside, dns, gates]) // eslint-disable-line react-hooks/exhaustive-deps

  const pz = usePanZoom(bounds, 24, w => (w > 1100 ? { left: 270, right: 330, top: 10, bottom: 10 } : w > 760 ? { left: 260, right: 0, top: 10, bottom: 10 } : { left: 0, right: 0, top: 56, bottom: 64 }))
  // What's lit: the unit hovered or selected, or every unit an ingress gate
  // that's hovered serves. Kept as one Set per key, so the memoized nodes
  // only redraw when it changes.
  const activeKey = hover?.units?.join(',') ?? hover?.unit ?? focus ?? null
  const active = useMemo(() => (activeKey === null ? null : new Set(activeKey ? activeKey.split(',') : [])), [activeKey])
  const dimmed = dimmedBy(active, filter)

  // Where each pod stands, for beams.
  const anchors = useMemo(() => {
    const at = (names: Set<string>, ns: string) => {
      const out: [number, number, number][] = []
      for (const n of L.placed) {
        const p = n.pods.find(pp => pp.pod.namespace === ns && names.has(pp.pod.name))
        if (p) out.push(podTop(p))
      }
      return out
    }
    return { at }
  }, [L])

  const svcByKey = useMemo(() => new Map(svcs.map(v => [v.key, v])), [svcs])
  const siteByHost = useMemo(() => new Map(sites.map(st => [st.host, st])), [sites])
  const checks = useMemo(() => siteChecks(snap), [snap.sites]) // eslint-disable-line react-hooks/exhaustive-deps

  // A hover's chain: the records, sites, Services and gates on its way in.
  const chainOf = (h: { record?: Rec; site?: Site; svc?: SvcPlace; gate?: GatePlace }): Chain => {
    const c: Chain = { records: new Set(), sites: new Set(), svcs: new Set(), gates: new Set(), internet: false }
    let hosts: string[] = []
    if (h.record) {
      const up = chainUp(recs, h.record.r.name)
      for (const x of [...up, ...chainDown(recs, h.record.r.name)]) c.records.add(x.key)
      hosts = up.map(x => x.r.name).filter(n => siteByHost.has(n))
    }
    if (h.site) hosts = [h.site.host]
    if (h.svc) { hosts = h.svc.sites; c.svcs.add(h.svc.key) }
    if (h.gate) {
      c.gates.add(gateKey(h.gate.s))
      hosts = sites.filter(st => sameGate(st.gate, h.gate)).map(st => st.host)
      for (const x of recs) if (x.goes.kind === 'gate' && gateKey(x.goes.service) === gateKey(h.gate.s)) for (const y of chainUp(recs, x.r.name)) c.records.add(y.key)
    }
    for (const host of new Set(hosts)) {
      const st = siteByHost.get(host)
      if (!st) continue
      c.sites.add(host)
      if (st.gate) c.gates.add(gateKey(st.gate.s))
      if (!h.svc) for (const k of st.svcs) c.svcs.add(k)
      for (const x of chainDown(recs, host)) c.records.add(x.key)
    }
    for (const x of recs) {
      if (!c.records.has(x.key)) continue
      if (x.goes.kind === 'wan') c.internet = true
      if (x.goes.kind === 'gate') c.gates.add(gateKey(x.goes.service))
    }
    return c
  }
  const chainKey = hover?.record ? 'r:' + hover.record.key : hover?.site ? 's:' + hover.site.host : hover?.svc ? 'v:' + hover.svc.key : hover?.gate ? 'g:' + gateKey(hover.gate.s) : null
  const chain = useMemo(() => (chainKey && hover ? chainOf(hover) : null), [chainKey, recs, sites]) // eslint-disable-line react-hooks/exhaustive-deps
  /** The apps a chain reaches: its sites' and Services'. */
  const chainUnits = (c: Chain) => [...new Set([
    ...[...c.sites].flatMap(h => siteByHost.get(h)?.targets.map(t => t.unit.id) ?? []),
    ...[...c.svcs].map(k => svcByKey.get(k)?.unit.id).filter((x): x is string => !!x),
  ])]

  const siteScale = Math.min(SITE_SCALE, Math.max(1, 1 / pz.view.k))
  // What a hovered record, site, Service or gate lights (its chain), or
  // else the active units.
  const siteOn = (st: Site) => chain ? chain.sites.has(st.host) : !!active && st.targets.some(t => active.has(t.unit.id))
  const svcOn = (v: SvcPlace) => chain ? chain.svcs.has(v.key) : !!active?.has(v.unit.id)
  // A site is a little browser window on a stem over a pad: traffic comes
  // in at the window's top and leaves for the pods from the pad. A Service
  // is a chip on a shorter stem: the same.
  const siteAt = (st: Site): [number, number, number] => [st.x, st.y, 0.05]
  const svcAt = (v: SvcPlace): [number, number, number] => [v.x, v.y, 0.05]

  const beams = useMemo(() => {
    const out: ReactNode[] = []
    const hue = (u: Unit) => (u.kind === 'tenant' ? u.hue : 188)
    // Each site: from its gate, on to the Services its Ingresses name (or,
    // naming none, straight to the pods).
    for (const st of sites) {
      const on = siteOn(st)
      const direct = st.direct.reduce((a, t) => a + t.pods.length, 0)
      const directRps = st.direct.reduce((a, t) => a + t.unit.rps / Math.max(1, t.unit.ingresses.flatMap(i => i.hosts ?? []).length), 0)
      const share = (v: SvcPlace) => v.rps / Math.max(1, v.sites.length)
      const rps = directRps + st.svcs.reduce((a, k) => a + (svcByKey.has(k) ? share(svcByKey.get(k)!) : 0), 0)
      out.push(<Beam key={'g' + st.host} from={st.gate?.top ?? edgeTop} to={siteAt(st)} wire={st.gate?.side === 'l' ? 'x' : 'y'} hue={hue(st.targets[0].unit)} active={on} rps={rps} />)
      for (const k of st.svcs) {
        const v = svcByKey.get(k)
        if (v) out.push(<Beam key={'v' + st.host + k} from={siteAt(st)} to={svcAt(v)} wire="x" hue={hue(v.unit)} active={on && svcOn(v)} rps={share(v)} />)
      }
      for (const t of st.direct) t.pods.forEach((pp, i) => out.push(
        <Beam key={'s' + st.host + t.unit.id + i} from={siteAt(st)} to={podTop(pp)} wire="x" hue={hue(t.unit)}
          active={on && (!!chain || !!active?.has(t.unit.id))} rps={direct ? directRps / direct : 0} />,
      ))
    }
    // Each Service to the pods it picks.
    for (const v of svcs) {
      const on = svcOn(v)
      v.pods.forEach((pp, i) => out.push(
        <Beam key={'p' + v.key + i} from={svcAt(v)} to={podTop(pp)} wire="x" hue={hue(v.unit)} active={on} rps={v.pods.length ? v.rps / v.pods.length : 0} />,
      ))
    }
    // An app whose Ingresses name no host: from the gate straight to its pods.
    for (const u of units) {
      if (!u.ingresses.length || !u.pods.length || u.ingresses.some(i => i.hosts?.length)) continue
      const backends = u.ingresses.flatMap(i => i.backends ?? [])
      const to = anchors.at(servedPods(u, backends.length ? backends : undefined), u.id)
      const rps = to.length ? u.rps / to.length : 0
      const gate = gateFor(u)
      const from = gate?.top ?? edgeTop
      // A gate hovered lights only the beams leaving it, not the app's other ways in.
      const on = !!active?.has(u.id) && (!chain || (!!gate && chain.gates.has(gateKey(gate.s)) && !!hover?.gate))
      to.forEach((t, i) => out.push(
        <Beam key={'i' + u.id + i} from={from} to={t} wire="x" hue={u.kind === 'tenant' ? u.hue : 188} active={on} rps={rps} />,
      ))
    }
    // Each other LoadBalancer to the pods its selector picks.
    for (const g of gates) {
      const u = g.unit
      if (g.ingress || !u) continue
      for (const [i, t] of anchors.at(servedPods(u, [g.s.name]), u.id).entries()) {
        out.push(<Beam key={'l' + g.s.namespace + g.s.name + i} from={g.top} to={t} hue={u.hue} wire="x" active={!!active?.has(u.id) && (!chain || chain.gates.has(gateKey(g.s)))} />)
      }
    }
    return out
  }, [units, anchors, active, gates, sites, svcs, siteScale, chain]) // eslint-disable-line react-hooks/exhaustive-deps

  const recOn = (x: Rec) => !!chain?.records.has(x.key)
  // With an app lit, the records on its way in stay; the rest fade.
  const activeRecs = useMemo(() => {
    if (!active) return null
    const out = new Set<string>()
    for (const st of sites) if (st.targets.some(t => active.has(t.unit.id))) for (const x of chainDown(recs, st.host)) out.add(x.key)
    return out
  }, [active, sites, recs])
  const recDim = (x: Rec) => chain ? !chain.records.has(x.key) : !!activeRecs && !activeRecs.has(x.key)
  const recordLinks = useMemo(() => {
    if (!dns) return null
    return dns.cols.map(({ c, x, y }) => {
      if (c.to.kind !== 'wan') return null
      const to = internetAt
      const on = c.recs.some(recOn)
      return <Beam key={'r' + c.key} from={[x, y, 0]} to={to} lift={0.3} hue={c.recs.every(r => r.r.synced) ? 188 : 40} active={on} />
    })
  }, [dns, chain]) // eslint-disable-line react-hooks/exhaustive-deps
  const recProps = {
    lit: recOn, dimmed: recDim,
    onHover: (e: React.PointerEvent, r: Rec) => tip(e, recordHover(r)), onLeave: () => setHover(null),
    onClick: (r: Rec) => { if (pz.wasDrag()) return; const u = chainUnits(chainOf({ record: r })); if (u.length === 1) onSelect(u[0]) },
  }


  // Backups: each backed-up pod to its controller, each controller to its
  // bucket. A CronJob is its own controller: its pods go straight out.
  const backupLinks = useMemo(() => {
    const out: ReactNode[] = []
    const top = podTop
    const placed = [...L.placed.flatMap(n => n.pods)]
    const sources = (ns: string, pods?: string[]) => {
      const want = pods?.length ? new Set(pods) : null
      return placed.filter(pp => pp.pod.namespace === ns && (want ? want.has(pp.pod.name) : !pp.pod.perNode))
    }
    const lit = (...ns: string[]) => hover?.backup !== undefined || (!chain && ns.some(n => active?.has(n)))
    for (const u of ups) {
      const st = stations.find(s => s.t.id === u.target)
      if (!st) continue
      if (u.controller === 'cronjob') {
        const fed = new Set<string>()
        for (const j of u.jobs) for (const pp of sources(j.namespace, j.pods)) {
          if (fed.has(pp.key)) continue
          fed.add(pp.key)
          out.push(<BackupLink key={u.key + pp.key} from={top(pp)} to={st.top} state={jobState(j, now)} active={lit(j.namespace)} wire="y" />)
        }
        continue
      }
      const ctrl = placed.filter(pp => pp.pod.namespace === u.namespace).sort((a, b) => Number(!!a.pod.perNode) - Number(!!b.pod.perNode) || a.pod.name.localeCompare(b.pod.name))[0]
      if (!ctrl) continue
      const ns = new Set(u.jobs.map(j => j.namespace))
      out.push(<BackupLink key={u.key} from={top(ctrl)} to={st.top} state={u.state} active={lit(u.namespace, ...ns)} wire="y" />)
      // A pod backed up by more than one job (a volume each) gets one link.
      const fed = new Set<string>()
      for (const j of u.jobs) for (const pp of sources(j.namespace, j.pods)) {
        if (pp === ctrl || fed.has(pp.key)) continue
        fed.add(pp.key)
        out.push(<BackupLink key={u.key + pp.key} from={top(pp)} to={top(ctrl)} state={jobState(j, now)} feed active={lit(j.namespace, u.namespace)} wire="x" />)
      }
    }
    // Each controller to the services outside it talks to.
    for (const st of pstations) {
      for (const l of st.p.links) {
        const named = new Set(l.pods ?? [])
        const from = placed.filter(pp => pp.pod.namespace === l.namespace && (named.size ? named.has(pp.pod.name) : !pp.pod.perNode))[0]
        if (!from) continue
        const on = hover?.provider?.p.id === st.p.id || (!chain && !!active?.has(l.namespace))
        out.push(<BackupLink key={'p' + st.p.id + l.namespace + l.controller + l.service} from={top(from)} to={st.top} state={linkOK(l) ? 'ok' : 'failing'}
          hue={providerHue(st.p.id)} active={on} wire="y" className="prov-link" />)
      }
    }
    return out
  }, [ups, L, outside, stations.map(s => s.t.id + s.x + s.y).join(), pstations.map(s => s.p.id + s.x + s.y).join(), snap.providers, active, hover?.backup, hover?.provider, chain, now]) // eslint-disable-line react-hooks/exhaustive-deps

  // kine: each k3s server to the datastore's primary (or the whole pad,
  // when there's none).
  const kineLinks = useMemo(() => {
    if (!dstation) return null
    const pi = dstation.d.members.findIndex(isPrimary)
    const to = pi >= 0 ? memberTop(dstation, pi) : dstation.top
    const state = storeState(dstation.d)
    const servers = new Set(serverNodes(snap.nodes ?? []).map(n => n.name))
    return L.placed.filter(n => servers.has(n.node.name)).map(n => (
      <BackupLink key={'kine' + n.node.name} from={[n.cx, n.cy, SLAB_H]} to={to}
        state={state === 'ok' ? 'ok' : state === 'degraded' ? 'late' : 'failing'} hue={storeHue(state)}
        active={!!hover?.datastore} wire="y" className="kine-link" />
    ))
  }, [L, dstation?.x, dstation?.y, dstation?.w, store, snap.nodes, hover?.datastore]) // eslint-disable-line react-hooks/exhaustive-deps

  const fwd = forwardTargets(snap.router, snap.nodes ?? [], ingressLBs, otherLBs)
  for (const t of fwd) {
    const n = t.kind === 'node' && L.placed.find(n => 'node:' + n.node.name === t.key)
    if (n) t.at = [n.cx, n.cy, SLAB_H]
    const g = gates.find(g => (g.ingress ? 'ingress:' + g.s.name : 'lb:' + g.s.namespace + '/' + g.s.name) === t.key)
    if (g && t.kind !== 'node' && t.kind !== 'outside') t.at = g.top
  }

  // A gate lights its chain: an ingress gate every app it serves; another
  // LoadBalancer its app.
  const gateHover = (g: GatePlace) => g.ingress
    ? {
      gate: g, units: [...new Set([
        ...sites.filter(st => sameGate(st.gate, g)).flatMap(st => st.targets.map(t => t.unit.id)),
        ...units.filter(u => u.ingresses.length > 0 && u.pods.length > 0 && !u.ingresses.some(i => i.hosts?.length) && gateFor(u) === g).map(u => u.id),
      ])],
    }
    : { gate: g, unit: g.unit?.id }
  const siteHover = (st: Site) => ({ site: st, units: st.targets.map(t => t.unit.id) })
  const svcHover = (v: SvcPlace) => ({ svc: v, units: [v.unit.id] })
  const recordHover = (x: Rec) => ({ record: x, units: chainUnits(chainOf({ record: x })) })
  const tip = (e: React.PointerEvent, h: Omit<NonNullable<typeof hover>, 'x' | 'y'>) => {
    const r = pz.ref.current!.getBoundingClientRect()
    setHover({ ...h, x: e.clientX - r.left, y: e.clientY - r.top })
  }
  // One handler for every pod: no closures per pod, and the nodes don't
  // redraw while the pointer moves within one.
  const podAt = (e: React.PointerEvent | React.MouseEvent) => {
    const el = (e.target as Element).closest?.('[data-pod]')
    return el ? podByKey.get(el.getAttribute('data-pod')!) : undefined
  }
  const onMove = (e: React.PointerEvent) => {
    pz.handlers.onPointerMove(e)
    if (e.pointerType !== 'mouse') return
    const pp = podAt(e)
    if (pp) tip(e, { pod: pp, unit: pp.unit.id })
    else if (hover?.pod) setHover(null)
  }

  const order = [...L.placed].sort((a, b) => (a.x + a.y) - (b.x + b.y))
  // The yard is behind every node: the nodes draw over it.
  const front = order, back: NodePlace[] = []
  const floor = useMemo(() => <Plate p={plate} net={net} />, [plate.x0, plate.y0, plate.x1, plate.y1, net]) // eslint-disable-line react-hooks/exhaustive-deps
  const newestKey = (snap.nodes ?? []).map(n => `${n.os}/${n.arch}/${n.kernel}`).join(',')
  const newest = useMemo(() => newestKernels(snap.nodes ?? []), [newestKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const pickRef = useRef(onSelectNode)
  pickRef.current = onSelectNode
  const onPick = useMemo(() => (name: string) => { if (!pz.wasDrag()) pickRef.current?.(name) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const nodeProps = { active, filter, newest, onPick: onSelectNode ? onPick : undefined }
  const viewT = `translate(${pz.view.x},${pz.view.y}) scale(${pz.view.k})`

  return (
    <div className="scene" ref={pz.ref} {...pz.handlers} onPointerMove={onMove}
      onClick={e => {
        if (pz.wasDrag()) return
        const pp = podAt(e)
        if (pp) { e.stopPropagation(); onSelect(pp.unit.id) } else onSelect(null)
      }}>
      {/* Four layers, so what moves repaints alone: the floor and what's
          outside the plate; things moving along the wires; the nodes and
          what stands on the plate; and blinking lights and WAL on top.
          Panning moves them all as one, by a transform. */}
      <MotionLayers.Provider value={motion}>
      <div ref={pz.layer} className="scene-layer">
      <svg width="100%" height="100%" className="scene-back">
        <g transform={viewT}>
          {floor}
          {L.awayPlate && <RemotePlate p={L.awayPlate} lanes={L.lanes} />}
          {L.homePlates.map(h => <HomeNetPlate key={h.net.id} h={h} />)}


          {/* DNS the internet uses, behind the router: records, and where each goes */}
          {dns && dns.cols.length > 0 && (
            <g className="public-dns">
              <g className="rec-links">{recordLinks}</g>
              {dns.cols.map(({ c, x, y }) => (
                <RecordColumnView key={c.key} c={c} at={[x, y]} scale={siteScale} domain={snap.cluster.domain} {...recProps} />
              ))}
              {(() => {
                const first = dns.cols[0]
                const [lx, ly] = P(first.x, first.y, 0)
                const dx = -(first.c.w / 2) * siteScale - 16
                return (
                  <g className="label-stack">
                    <text x={lx + dx} y={ly - 16} textAnchor="end" className="zone-label">FROM THE INTERNET</text>
                    <text x={lx + dx} y={ly - 3} textAnchor="end" className="lb-sub start">{inZone(snap.cluster.domain, dns.cols.reduce((n, c) => n + c.c.recs.length, 0))}</text>
                  </g>
                )
              })()}
            </g>
          )}

          {/* the router, out at the back, and the internet above it */}
          <RouterView router={snap.router} at={router} top={routerTop} targets={fwd} rps={wanRps} lit={!!chain?.internet}
            onHover={e => tip(e, { router: true })} onLeave={() => setHover(null)}
            onClick={() => { if (!pz.wasDrag()) onSelectRouter?.() }} />

          {/* the datastore k3s keeps the cluster in, out to the left */}
          {dstation && !dstation.inside && (
            <DatastoreStation st={dstation} lit={!!hover?.datastore}
              onHover={e => tip(e, { datastore: true })} onLeave={() => setHover(null)} />
          )}

          {/* what the controllers talk to, out to the left */}
          {pstations.map(st => (
            <ProviderStation key={st.p.id} st={st}
              onHover={e => tip(e, { provider: st })} onLeave={() => setHover(null)}
              onClick={() => { if (!pz.wasDrag()) onSelectProviders?.() }} />
          ))}

          {/* backup buckets, out to the left */}
          {stations.map(st => (
            <BackupStation key={st.t.id} st={st} links={ups.filter(u => u.target === st.t.id)} now={now}
              onHover={e => tip(e, { backup: st })} onLeave={() => setHover(null)}
              onClick={() => { if (!pz.wasDrag()) onSelectBackups?.() }} />
          ))}

          {/* staged changes: holograms at the back right */}
          {staged.length > 0 && (
            <g className="holo-zone">
              <IsoSlab x={holo.x} y={holo.y} z={holo.z - 0.2} w={holo.w} d={holo.d} h={0.2} hue={275} dashed />
              <IsoLabel x={holo.x + holo.w} y={holo.y + holo.d} z={holo.z - 0.2} dy={22} className="zone-label holo-text">
                STAGED · {new Set(staged.map(s => s.proposal.number)).size} PR
              </IsoLabel>
              {stagedNew.map((s, i) => {
                const bx = holo.x + 0.5 + i * 1.9
                const n = Math.min(s.replicas, 4)
                return (
                  <g key={s.name + s.proposal.number} className="holo-app"
                    style={{ animationDelay: `${i * 0.4}s` }}
                    onPointerEnter={e => tip(e, { staged: s })} onPointerMove={e => tip(e, { staged: s })} onPointerLeave={() => setHover(null)}
                    onClick={e => { e.stopPropagation(); onSelectStaged(s) }}>
                    {Array.from({ length: n }).map((_, r) => (
                      <IsoBox key={r} x={bx + (r % 2) * 0.82} y={holo.y + 0.5 + Math.floor(r / 2) * 0.82} z={holo.z} w={0.7} d={0.7} h={1.15} hue={s.isNew ? 280 : 190} variant="holo" />
                    ))}
                    {s.db && <IsoCylinder x={bx + 0.55} y={holo.y + 2.3} z={holo.z} r={0.32} h={0.6} hue={280} variant="holo" />}
                    <IsoLabel x={bx + 0.35} y={holo.y + 0.85} z={holo.z + 1.8} className="holo-text small">
                      {s.isNew ? '+ ' : '~ '}{s.name}
                    </IsoLabel>
                  </g>
                )
              })}
              {staged.filter(s => s.deleting).length > 0 && (
                <IsoLabel x={holo.x + holo.w} y={holo.y + holo.d} z={holo.z} dx={10} anchor="start" className="holo-text small bad">
                  − {staged.filter(s => s.deleting).map(s => s.name).join(', ')}
                </IsoLabel>
              )}
            </g>
          )}

          {/* wires along the floor, under the nodes: what reaches a pod rises into it */}
          <g className="beams">{beams}</g>
          <g className="backup-links">{backupLinks}</g>
          <g className="kine-links">{kineLinks}</g>
          {/* the tunnels in from away: from the router, outside the right wall */}
          <g className="vpn-tunnels">
            {L.lanes.map(lp => (
              <LaneTunnel key={lp.lane.key} lp={lp}
                lit={hover?.lane?.key === lp.lane.key || hover?.client?.lane.key === lp.lane.key || lp.nodes.some(n => n.node.name === pickedNode)}
                from={[router.x + router.w / 2, corner[1] - 0.8 - lp.k * 0.4, 0]}
                onHover={e => tip(e, { lane: lp.lane })} onLeave={() => setHover(null)} />
            ))}
          </g>
          <g className="remote-clients">
            {L.lanes.flatMap(lp => lp.clients.map(cp => (
              <RemoteClientView key={lp.lane.key + (cp.c.ip ?? cp.c.name)} cp={cp} type={lp.lane.type}
                lit={hover?.client?.c === cp.c}
                onHover={e => tip(e, { client: { lane: lp.lane, c: cp.c } })} onLeave={() => setHover(null)} />
            )))}
          </g>
        </g>
      </svg>
      <svg width="100%" height="100%" className="scene-motion"><g transform={viewT} ref={setUnder} /></svg>
      <svg width="100%" height="100%" className="scene-front">
        <g transform={viewT}>

          {back.map(n => <NodeView key={n.node.name} n={n} {...nodeProps} picked={pickedNode === n.node.name} />)}

          {/* the way in: every address a gate, along the ring by the router */}
          <g className="edge">
            {[...gates].sort((a, b) => (a.x + a.y) - (b.x + b.y)).map(g => {
              // Labels alternate: inside the ring, under the gate, or outside
              // it, over the gate; so each has its two neighbours' room.
              const out = g.row === 'out'
              const lz = out ? g.top[2] + 0.15 : 0
              const dy0 = out ? -16 : 20
              const u = g.unit
              const lit = chain ? chain.gates.has(gateKey(g.s)) : (g.ingress ? sites.some(st => sameGate(st.gate, g) && siteOn(st)) || (g.wan && wanRps > 0) : !!u && !!active?.has(u.id))
              // Something else hovered: this gate isn't on its way in.
              const faded = (chain && !chain.gates.has(gateKey(g.s))) || (!g.ingress && u && dimmed(u))
              const hue = g.ingress ? 188 : u?.hue ?? 188
              return (
                <g key={g.s.namespace + g.s.name} className={`gate-hit ${faded ? 'dim-soft' : ''}`}
                  onPointerEnter={e => tip(e, gateHover(g))} onPointerMove={e => tip(e, gateHover(g))}
                  onPointerLeave={() => setHover(null)}
                  onClick={e => { if (!g.ingress && u) { e.stopPropagation(); onSelect(u.id) } }}>
                  <Gate x={g.x} y={g.y} z={g.z} h={GATE_H} span={0.9} along={g.along} hue={hue} lit={lit} />
                  <IsoLabel x={g.x} y={g.y} z={lz} dy={dy0} className="lb-label gate-ip halo">
                    {g.s.addresses?.[0] ?? 'pending…'}
                  </IsoLabel>
                  <IsoLabel x={g.x} y={g.y} z={lz} dy={dy0 + 12} className="lb-sub halo">
                    {`${g.ingress ? `${g.wan ? 'internet' : 'lan'} · ${g.s.name}` : u?.label ?? g.s.namespace} · ${lbPorts(g.s, 2)}`}
                  </IsoLabel>
                </g>
              )
            })}
          </g>

          {/* DNS for a LAN address: on its gate, inside the network, at its
              label's size (the gate's, not the sky's) */}
          {dns?.onGates.map(({ c, g }) => (
            <g key={c.key} className="lan-dns">
              <RecordColumnView c={c} at={g.top} lift={g.row === 'out' ? GATE_LIFT_OUT : GATE_LIFT_IN} scale={1}
                title={['LAN ONLY', `${c.recs.length} record${c.recs.length === 1 ? '' : 's'} · inside the network`]}
                domain={snap.cluster.domain} {...recProps} />
            </g>
          ))}

          {/* the sites: each host, below the gate it comes in by */}
          <g className="sites">
            {sites.map(st => {
              const u = st.targets[0].unit
              const hue = u.kind === 'tenant' ? u.hue : 188
              const on = siteOn(st)
              const faded = (!!chain || !!active) && !on
              const check = siteTone(checks.get(st.host))
              const [px, py] = P(st.x, st.y, 0.05)
              const lock = st.tls ? 10 : 0
              const w = st.name.length * 5.7 + 16 + lock
              const H = SITE_BAR + SITE_PLATE
              return (
                <g key={st.host} className={`site ${st.lan ? 'lan' : ''} ${faded ? 'dim' : ''} ${on ? 'on' : ''} ${check === 'bad' ? 'down' : ''}`} data-check={check}
                  style={{ '--hue': hue } as React.CSSProperties}
                  onPointerEnter={e => tip(e, siteHover(st))} onPointerMove={e => tip(e, siteHover(st))}
                  onPointerLeave={() => setHover(null)}
                  onClick={e => { if (!pz.wasDrag()) { e.stopPropagation(); onSelect(u.id) } }}>
                  <polygon points={floorSquare(st.x, st.y, 0.42)} className="site-pad" />
                  <polygon points={floorSquare(st.x, st.y, 0.16)} className="site-core" />
                  <g transform={`translate(${px.toFixed(1)},${py.toFixed(1)}) scale(${siteScale.toFixed(3)})`}>
                    <line x1={0} y1={0} x2={0} y2={-SITE_STEM} className="site-stem" />
                    {/* the window: a title bar with its three dots, then the address */}
                    <g transform={`translate(0,${-SITE_STEM})`}>
                      <rect x={-w / 2} y={-H} width={w} height={H} rx={3} className="site-plate" />
                      <path d={`M${-w / 2 + 0.5},${-H + SITE_BAR} h${w - 1}`} className="site-rule" />
                      {/* the first dot is the site's check: up, slow, down */}
                      {[0, 1, 2].map(i => <circle key={i} cx={-w / 2 + 5 + i * 4} cy={-H + SITE_BAR / 2 + 0.3} r={1.1} className={`site-dot${i === 0 && check ? ` t-${check}` : ''}`} />)}
                      {st.tls && (
                        <g className="site-lock" transform={`translate(${-w / 2 + 6},${-SITE_PLATE / 2 - 3.4})`}>
                          <rect x={0} y={2.8} width={6} height={4.4} rx={0.8} />
                          <path d="M1.4,2.9 v-1.1 a1.6,1.6 0 0 1 3.2,0 v1.1" />
                        </g>
                      )}
                      <text x={lock / 2} y={-SITE_PLATE / 2 + 3.4} className="site-text">{st.name}</text>
                    </g>
                  </g>
                </g>
              )
            })}
          </g>

          {/* the Services the sites send to, in a row below them */}
          <g className="svcs">
            {svcs.map(v => {
              const hue = v.unit.kind === 'tenant' ? v.unit.hue : 188
              const on = svcOn(v)
              const faded = (!!chain || !!active) && !on
              const [px, py] = P(v.x, v.y, 0.05)
              const label = svcLabel(v)
              const w = label.length * 5.1 + 22
              return (
                <g key={v.key} className={`svc${on ? ' on' : ''}${faded ? ' dim' : ''}${v.s ? '' : ' missing'}`} data-svc={v.key}
                  style={{ '--hue': hue } as React.CSSProperties}
                  onPointerEnter={e => tip(e, svcHover(v))} onPointerMove={e => tip(e, svcHover(v))} onPointerLeave={() => setHover(null)}
                  onClick={e => { if (!pz.wasDrag()) { e.stopPropagation(); onSelect(v.unit.id) } }}>
                  <polygon points={floorSquare(v.x, v.y, 0.26)} className="svc-pad" />
                  <g transform={`translate(${px.toFixed(1)},${py.toFixed(1)}) scale(${siteScale.toFixed(3)})`}>
                    <line x1={0} y1={0} x2={0} y2={-SVC_STEM} className="svc-stem" />
                    <g transform={`translate(0,${-SVC_STEM - SVC_H})`}>
                      <rect x={-w / 2} y={0} width={w} height={SVC_H} rx={SVC_H / 2} className="svc-plate" />
                      {/* a hexagon: a Service */}
                      <polygon points={hexPts(-w / 2 + 8, SVC_H / 2, 3.6)} className="svc-hex" />
                      <text x={7} y={SVC_H / 2 + 3} className="svc-text">{label}</text>
                    </g>
                  </g>
                </g>
              )
            })}
          </g>

          {/* the nodes, back to front; the datastore among them when it's on the plate */}
          {[...front.map(n => ({ d: n.x + n.y, el: <NodeView key={n.node.name} n={n} {...nodeProps} picked={pickedNode === n.node.name} /> })),
            ...(dstation?.inside ? [{ d: Math.max(...(dstation.hosts ?? [dstation]).map(h => h.x + h.y)), el: (
              <DatastoreStation key="datastore" st={dstation} lit={!!hover?.datastore}
                onHover={e => tip(e, { datastore: true })} onLeave={() => setHover(null)} />
            ) }] : []),
          ].sort((a, b) => a.d - b.d).map(x => x.el)}
          {L.pending && <NodeView n={L.pending} pending {...nodeProps} />}

        </g>
      </svg>
      <svg width="100%" height="100%" className="scene-motion"><g transform={viewT} ref={setOver} /></svg>
      </div>
      </MotionLayers.Provider>

      <div className="scene-controls" onClick={e => e.stopPropagation()}>
        <button onClick={() => pz.zoom(1.25)} title="Zoom in">+</button>
        <button onClick={() => pz.zoom(0.8)} title="Zoom out">−</button>
        <button onClick={pz.reset} title="Fit">⤢</button>
      </div>

      {hover && (hover.pod || hover.staged || hover.router || hover.gate || hover.backup || hover.provider || hover.datastore || hover.lane || hover.client || hover.site || hover.svc || hover.record) && (
        <div className="tooltip" style={{ left: hover.x + 16, top: hover.y + 12 }}>
          {hover.svc && <SvcTip v={hover.svc} />}
          {hover.record && <RecordTip x={hover.record} recs={recs} site={siteByHost.get(hover.record.r.name)} />}
          {hover.site && <SiteTip st={hover.site} check={checks.get(hover.site.host)} />}
          {hover.pod && <PodTip pp={hover.pod} />}
          {hover.gate && <GateTip g={hover.gate} apps={units.filter(u => u.ingresses.length && sameGate(gateFor(u), hover.gate)).length} lanApps={units.filter(u => u.ingresses.length > 0).length} />}
          {hover.router && snap.router && <RouterTip r={snap.router} targets={fwd} />}
          {hover.provider && <ProviderTip p={hover.provider.p} />}
          {hover.lane && <LaneTip lane={hover.lane} />}
          {hover.client && <ClientTip lane={hover.client.lane} c={hover.client.c} />}
          {hover.datastore && store && <DatastoreTip d={store} servers={serverNodes(snap.nodes ?? []).length} />}
          {hover.backup && <BackupTip t={hover.backup.t} links={ups.filter(u => u.target === hover.backup!.t.id)} now={now} />}
          {hover.router && !snap.router && (
            <>
              <div className="tt-title">ROUTER</div>
              <div className="tt-hint">port forwards unknown: none are kept in the cluster</div>
            </>
          )}
          {hover.staged && (
            <>
              <div className="tt-title holo-text">{hover.staged.isNew ? 'NEW' : 'CHANGED'} · {hover.staged.name}</div>
              <div className="tt-row"><span>PR</span><b>#{hover.staged.proposal.number}</b></div>
              <div className="tt-row"><span>title</span><b>{hover.staged.proposal.title}</b></div>
              <div className="tt-row"><span>checks</span><b>{hover.staged.proposal.checks ?? '—'}</b></div>
              <div className="tt-hint">waiting for merge · click to review</div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Where a port forward lands: the ingress, another load balancer, a node,
 *  or something outside the cluster. */
interface Target { kind: 'ingress' | 'lb' | 'node' | 'outside'; label: string; at?: [number, number, number]; forwards: Forward[]; key: string }

function forwardTargets(router: Router | undefined, nodes: Node[], ingressLBs: Service[], otherLBs: Service[]): Target[] {
  const out = new Map<string, Target>()
  for (const f of router?.forwards ?? []) {
    let t: Omit<Target, 'forwards'>
    const ing = ingressLBs.find(s => s.addresses?.includes(f.forwardIP))
    const lb = otherLBs.find(s => s.addresses?.includes(f.forwardIP))
    const node = nodes.find(n => n.ip === f.forwardIP)
    if (ing) t = { kind: 'ingress', label: `ingress · ${ing.name}`, key: 'ingress:' + ing.name }
    else if (lb) t = { kind: 'lb', label: `${lb.namespace}/${lb.name}`, key: 'lb:' + lb.namespace + '/' + lb.name }
    else if (node) t = { kind: 'node', label: `node ${node.name}`, key: 'node:' + node.name }
    else t = { kind: 'outside', label: `${f.forwardIP} · not in the cluster`, key: 'ip:' + f.forwardIP }
    const cur = out.get(t.key)
    if (cur) cur.forwards.push(f)
    else out.set(t.key, { ...t, forwards: [f] })
  }
  return [...out.values()]
}

function RouterView({ router, at, top, targets, rps, lit, onHover, onLeave, onClick }: {
  router?: Router; at: { x: number; y: number; z: number; w: number }; top: [number, number, number]; targets: Target[]
  rps: number; lit?: boolean; onHover: (e: React.PointerEvent) => void; onLeave: () => void; onClick: () => void
}) {
  const wan = P(top[0], top[1], 5.2)
  const hasIngress = targets.some(t => t.kind === 'ingress')
  const bad = router && (!router.ready || router.forwards.some(f => f.enabled && !f.ready))
  const lines = router ? targets.flatMap(t => t.forwards.map(f => ({ f, t }))) : []
  return (
    <g className="router">
      {/* the internet */}
      <Motion><line x1={wan[0]} y1={wan[1]} x2={P(...top)[0]} y2={P(...top)[1]} className={`wan-line${lit ? ' lit' : ''}`} /></Motion>
      {rps > 0 && hasIngress && <Motion><line x1={wan[0]} y1={wan[1]} x2={P(...top)[0]} y2={P(...top)[1]} pathLength={100} stroke="hsl(190 100% 80%)" {...trafficStyle(rps, 0.5)} /></Motion>}
      <polygon points={floorSquare(top[0], top[1], 1.1, 5.2)} className="wan-ring" />
      <polygon points={floorSquare(top[0], top[1], 0.62, 5.2)} className="wan-ring inner" />
      <text x={wan[0]} y={wan[1] - 26} textAnchor="middle" className={`zone-label${lit ? ' lit' : ''}`}>INTERNET</text>

      {/* forwards into the cluster: one beam per target */}
      {targets.filter(t => t.at).map(t => (
        <Beam key={t.key} from={top} to={t.at!} hue={t.forwards.every(f => f.ready) ? 188 : 40} wire="x"
          rps={t.kind === 'ingress' ? rps : 0} active={lit && t.kind === 'ingress'} />
      ))}

      <g onPointerEnter={onHover} onPointerMove={onHover} onPointerLeave={onLeave} className="router-box"
        onClick={e => { e.stopPropagation(); onClick() }}>
        <IsoSlab x={at.x - 0.3} y={at.y - 0.3} z={0} w={at.w + 0.6} d={at.w + 0.6} h={at.z} hue={bad ? 40 : 200} />
        <IsoBox x={at.x + 0.3} y={at.y + 0.3} z={at.z} w={at.w - 0.6} d={at.w - 0.6} h={0.42} hue={bad ? 40 : 200} light={46} glow />
        {[0.55, at.w - 0.75].map(dx => (
          <IsoBox key={dx} x={at.x + dx} y={at.y + 0.42} z={at.z + 0.42} w={0.08} d={0.08} h={0.9} hue={200} light={70} />
        ))}
        {/* status lights along the front */}
        {[0, 1, 2, 3].map(i => {
          const [lx, ly] = P(at.x + 0.6 + i * 0.32, at.y + at.w - 0.3, at.z + 0.2)
          return <circle key={i} cx={lx} cy={ly} r={1.6} className={`router-led ${bad && i === 0 ? 'warn' : ''}`} style={{ animationDelay: `${i * 0.37}s` }} />
        })}
      </g>
      {/* up and to its right (a LAN gate's records stand to its left).
          Forwards that are fine are counted; those off, failing or leaving
          the cluster are listed (all are in its tooltip) */}
      <LabelStack x={at.x + at.w} y={at.y} z={at.z + 1.5} side="right" lines={[
        { text: `ROUTER${router ? ` · ${router.name}` : ''}`, className: 'zone-label' },
        ...(router ? [{ key: 'n', className: 'lb-sub start', text: `${lines.length} port forward${lines.length === 1 ? '' : 's'}` }] : []),
        ...(router
          ? lines.filter(({ f, t }) => !f.enabled || !f.ready || t.kind === 'outside').map(({ f, t }, i) => ({
            key: 'f' + i, className: `fwd-label ${f.enabled && !f.ready ? 'warn' : ''} ${!f.enabled ? 'off' : ''}`,
            text: `:${f.wanPort}${f.forwardPort ? `→${f.forwardPort}` : ''} ${f.protocol.replace('tcp_udp', 'tcp+udp')} ⟶ ${t.kind === 'ingress' ? 'ingress' : t.kind === 'node' ? t.label.replace('node ', '') : t.label}`,
          }))
          : [{ text: 'port forwards not in git', className: 'fwd-label off' }]),
      ]} />
    </g>
  )
}

function RouterTip({ r, targets }: { r: Router; targets: Target[] }) {
  return (
    <>
      <div className="tt-title">ROUTER · {r.name}</div>
      <div className="tt-pod">{[r.address, r.version && `v${r.version}`, r.ready ? 'in sync' : 'NOT READY'].filter(Boolean).join(' · ')}</div>
      {targets.flatMap(t => t.forwards.map(f => (
        <div key={f.name + f.wanPort} className="tt-row">
          <span>{f.name}{!f.enabled ? ' (off)' : ''}</span>
          <b className={f.enabled && !f.ready ? 'st-crash' : ''}>:{f.wanPort} → {f.forwardIP}{f.forwardPort ? `:${f.forwardPort}` : ''}</b>
        </div>
      )))}
      <div className="tt-hint">port forwards kept in git · click to manage</div>
    </>
  )
}

/** A gate: two posts, a lintel, and a field between them that shimmers when
 *  traffic goes through. Centered on (x, y), spanning x. */
function Gate({ x, y, z, h, hue, lit, span = 0.8, along = 'x' }: { x: number; y: number; z: number; h: number; hue: number; lit?: boolean; span?: number; along?: 'x' | 'y' }) {
  const t = 0.14
  // a: along the span, b: across it; the world point for (a, b, z).
  const W = (a: number, b: number, zz: number) => (along === 'x' ? P(x + a, y + b, zz) : P(x + b, y + a, zz))
  const box = (a: number, b: number, zz: number, la: number, lb: number, hh: number, light: number, glow?: boolean) => (
    along === 'x'
      ? <IsoBox x={x + a} y={y + b} z={zz} w={la} d={lb} h={hh} hue={hue} light={light} glow={glow} />
      : <IsoBox x={x + b} y={y + a} z={zz} w={lb} d={la} h={hh} hue={hue} light={light} glow={glow} />
  )
  const a0 = -span / 2, a1 = span / 2
  return (
    <g className={lit ? 'gate lit' : 'gate'}>
      <polygon points={pts([W(a0 - 0.12, -0.24, z), W(a1 + 0.12, -0.24, z), W(a1 + 0.12, 0.24, z), W(a0 - 0.12, 0.24, z)])}
        className="gate-pad" fill={`hsl(${hue} 100% 60% / 0.12)`} stroke={`hsl(${hue} 100% 66% / 0.5)`} />
      {box(a0, -t / 2, z, t, t, h, 58)}
      <polygon points={pts([W(a0 + t, 0, z), W(a1 - t, 0, z), W(a1 - t, 0, z + h), W(a0 + t, 0, z + h)])} className="gate-field" fill={`hsl(${hue} 100% 66%)`} />
      {box(a1 - t, -t / 2, z, t, t, h, 58)}
      {box(a0 - 0.06, -t / 2 - 0.03, z + h, span + 0.12, t + 0.06, 0.16, 66, true)}
    </g>
  )
}

function SiteTip({ st, check }: { st: Site; check?: SiteCheck }) {
  const u = st.targets[0].unit
  return (
    <>
      <div className="tt-title" style={{ color: `hsl(${u.kind === 'tenant' ? u.hue : 188} 100% 72%)` }}>{st.tls ? 'https' : 'http'}://{st.host}</div>
      {check && <div className="tt-row"><span>check</span><b style={check.up ? undefined : { color: 'var(--bad)' }}>{siteLine(check)} · {ago(check.checked)}</b></div>}
      <div className="tt-row"><span>from</span><b>{st.lan ? 'the LAN only' : 'the internet and the LAN'}{st.gate?.s.addresses?.[0] ? ` · ${st.gate.s.addresses[0]}` : ''}</b></div>
      {st.targets.map(t => (
        <div key={t.unit.id} className="tt-row"><span>to</span><b>{t.unit.label} · {t.pods.length} pod{t.pods.length === 1 ? '' : 's'}</b></div>
      ))}
      <div className="tt-hint">click to open {st.targets.length > 1 ? st.targets[0].unit.label : 'the app'}</div>
    </>
  )
}

/** A square on the floor (or at height z), centred on a world point. */
export const floorSquare = (x: number, y: number, h: number, z = 0) => pts([P(x - h, y - h, z), P(x + h, y - h, z), P(x + h, y + h, z), P(x - h, y + h, z)])

/** The same gate: the list is rebuilt with every snapshot, so not by identity. */
const sameGate = (a?: GatePlace, b?: GatePlace) => !!a && !!b && a.s.namespace === b.s.namespace && a.s.name === b.s.name

function GateTip({ g, apps, lanApps }: { g: GatePlace; apps: number; lanApps: number }) {
  if (!g.ingress) return (
    <>
      <div className="tt-title">LOAD BALANCER · {g.s.addresses?.[0] ?? 'pending'}</div>
      <div className="tt-pod">{g.s.namespace}/{g.s.name} · {lbPorts(g.s)}</div>
      <div className="tt-row"><span>to</span><b>{g.unit?.label ?? g.s.namespace}'s pods, directly</b></div>
      <div className="tt-row"><span>from</span><b>{g.wan ? 'the internet, by the router, and the LAN' : 'the LAN'}</b></div>
      <div className="tt-hint">click to open the app</div>
    </>
  )
  return (
    <>
      <div className="tt-title">INGRESS · {g.s.addresses?.[0] ?? 'pending'}</div>
      <div className="tt-pod">{g.s.namespace}/{g.s.name} · {lbPorts(g.s)}</div>
      <div className="tt-row"><span>to</span><b>Traefik, then the site by hostname</b></div>
      <div className="tt-row"><span>from</span><b>{g.wan ? 'the internet, by the router' : 'the LAN'}</b></div>
      <div className="tt-row"><span>sites</span><b>{g.wan ? `${apps} public` : `${apps} LAN-only, ${lanApps - apps} public`}</b></div>
      <div className="tt-hint">{g.wan ? 'beams: the public sites' : 'beams: the LAN-only sites; public ones are drawn from the internet gate'}</div>
    </>
  )
}

function lbPorts(s: Service, max = Infinity) {
  const ps = s.ports ?? []
  return ps.slice(0, max).map(p => `${p.port}/${p.protocol.toLowerCase()}`).join(' ') + (ps.length > max ? ` +${ps.length - max}` : '')
}

function PodTip({ pp }: { pp: PodPlace }) {
  const p = pp.pod
  const { memLimit, cpuCap, cpuIsLimit } = podLimits(p)
  const cs = p.containers ?? []
  return (
    <>
      <div className="tt-title" style={{ color: `hsl(${pp.unit.hue} 100% 72%)` }}>{pp.unit.label}</div>
      <div className="tt-pod">{p.name}</div>
      <div className="tt-row"><span>status</span><b className={`st-${p.status}`}>{p.status}{p.reason ? ` · ${p.reason}` : ''}</b></div>
      <div className="tt-row"><span>ready</span><b>{p.ready}{p.restarts ? ` · ${p.restarts} restarts` : ''}</b></div>
      <div className="tt-row"><span>node</span><b>{p.node || '—'}{p.perNode ? ' · one per node' : ''}</b></div>
      <div className="tt-row"><span>memory</span><b>{fmtBytes(p.memory)}{memLimit ? ` of ${fmtBytes(memLimit)} limit · ${Math.round(pp.memFrac * 100)}%` : ' · no limit'}</b></div>
      <div className="tt-row"><span>cpu</span><b>{fmtCPU(p.cpu)}{cpuCap ? ` of ${fmtCPU(cpuCap)} ${cpuIsLimit ? 'limit' : 'requested'}` : ''}</b></div>
      {cs.length > 0 && (
        <div className="tt-cs">
          {cs.map(c => (
            <div key={c.name} className="tt-c">
              <i className={`seg st-bg-${c.ready ? 'running' : c.state === 'waiting' && c.reason && c.reason !== 'ContainerCreating' ? 'crash' : 'starting'}`} />
              <span className="mono">{c.name}{c.sidecar ? ' ·side' : ''}</span>
              <b className="mono">{fmtBytes(c.memory)}{c.memoryLimit ? `/${fmtBytes(c.memoryLimit)}` : ''} · {fmtCPU(c.cpu)}</b>
            </div>
          ))}
        </div>
      )}
      {cs.length <= 1 && <div className="tt-row"><span>image</span><b className="mono-trunc">{p.image}</b></div>}
      {pp.vols.length > 0 && (
        <div className="tt-cs">
          {pp.vols.map(v => (
            <div key={v.name} className="tt-c">
              <i className={`seg vol ${v.phase === 'Bound' ? '' : 'unbound'}`} />
              <span className="mono">{v.name}</span>
              <b className="mono">{v.size || '?'}{v.storageClass ? ` · ${v.storageClass}` : ''}{v.phase !== 'Bound' ? ` · ${v.phase.toLowerCase()}` : ''}</b>
            </div>
          ))}
        </div>
      )}
      {pp.hidden > 0 && <div className="tt-hint">{pp.hidden} more beside it than fit on its tile</div>}
    </>
  )
}

/** SVG text that shrinks to fit `width` (down to `min` of its size), then
 *  cuts the end with an ellipsis. Measured against a hidden copy, so it works
 *  for any font. */

/** A hexagon's points, flat-topped, around (cx, cy). */
function hexPts(cx: number, cy: number, r: number) {
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i
    return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a) * 0.9).toFixed(1)}`
  }).join(' ')
}

/** The plan's floor: a thin plate under everything in the network the
 *  nodes are on, the router on its back corner. Its name, VLAN and firewall
 *  zone lie on the floor along its front left edge. */
function Plate({ p, net }: { p: { x0: number; y0: number; x1: number; y1: number }; net: ReturnType<typeof nodeNetwork> }) {
  const H = 0.28
  const f = boxFaces(p.x0, p.y0, -H, p.x1 - p.x0, p.y1 - p.y0, H)
  const grid: ReactNode[] = []
  for (let x = Math.ceil(p.x0 / 2) * 2; x < p.x1; x += 2) {
    const a = P(x, p.y0), b = P(x, p.y1)
    grid.push(<line key={'x' + x} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)
  }
  for (let y = Math.ceil(p.y0 / 2) * 2; y < p.y1; y += 2) {
    const a = P(p.x0, y), b = P(p.x1, y)
    grid.push(<line key={'y' + y} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)
  }
  const sub = net ? subnetParts(net.net.subnet) : undefined
  return (
    <g className={net ? 'plate net-boundary' : 'plate'} data-network={net?.net.name}>
      <polygon points={f.left} className="plate-side" />
      <polygon points={f.right} className="plate-side dark" />
      <polygon points={f.top} className="plate-top" />
      <g className="plate-grid">{grid}</g>
      {net && (
        <g transform={faceMatrix('top', p.x0 + 1.2, p.y1 + 0.7, 0)}>
          <text x={0} y={0} className="plate-name">{networkLabel(net)}</text>
          <text x={0} y={13} className="plate-sub">
            {[sub?.cidr, sub?.gateway && `gateway ${sub.gateway}: the router`, net.others ? `${net.others} node${net.others === 1 ? '' : 's'} elsewhere` : ''].filter(Boolean).join(' · ')}
          </text>
        </g>
      )}
    </g>
  )
}

function SvcTip({ v }: { v: SvcPlace }) {
  const ps = v.s?.ports ?? []
  return (
    <>
      <div className="tt-title" style={{ color: `hsl(${v.unit.kind === 'tenant' ? v.unit.hue : 188} 100% 72%)` }}>SERVICE · {v.name}</div>
      <div className="tt-pod">{v.key}{v.s?.clusterIP ? ` · ${v.s.clusterIP}` : ''}</div>
      {v.s
        ? <div className="tt-row"><span>ports</span><b>{ps.map(p => `${p.port}${p.target && p.target !== String(p.port) ? `→${p.target}` : ''}/${p.protocol.toLowerCase()}`).join(' ') || '—'}</b></div>
        : <div className="tt-row"><span>state</span><b className="st-starting">not found: drawn to the app's pods</b></div>}
      <div className="tt-row"><span>from</span><b>{v.sites.join(', ')}</b></div>
      <div className="tt-row"><span>to</span><b>{v.pods.length} pod{v.pods.length === 1 ? '' : 's'}{v.rps > 0 ? ` · ${v.rps >= 10 ? v.rps.toFixed(0) : v.rps.toFixed(1)}/s` : ''}</b></div>
      <div className="tt-hint">click to open {v.unit.label}</div>
    </>
  )
}

function RecordTip({ x, recs, site }: { x: Rec; recs: Rec[]; site?: Site }) {
  const g = x.goes
  const to = g.kind === 'wan' ? 'the internet, to the router'
    : g.kind === 'gate' ? `${g.ip}: ${g.service.namespace}/${g.service.name}, from the LAN only`
      : g.kind === 'record' ? `${g.to}, then ${goesLabel(recs, x)}`
        : g.kind === 'away' ? `${g.to}: outside the cluster` : (x.r.targets ?? []).join(' ') || 'nothing'
  return (
    <>
      <div className="tt-title">{x.r.type} · {x.r.name}</div>
      <div className="tt-pod">{(x.r.targets ?? []).join(' ')}{x.r.ttl ? ` · ttl ${x.r.ttl}s` : ''}</div>
      <div className="tt-row"><span>goes to</span><b>{to}</b></div>
      {site && <div className="tt-row"><span>site</span><b>{site.targets.map(t => t.unit.label).join(', ')}</b></div>}
      <div className="tt-row"><span>kept in</span><b>{x.r.endpoint}</b></div>
      <div className="tt-row"><span>state</span><b className={x.r.synced ? '' : 'st-starting'}>{x.r.synced ? 'synced by external-dns' : 'not synced yet'}</b></div>
    </>
  )
}
