import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Forward, Node, Pod, Router, Service, Snapshot } from '../lib/api'
import { fmtBytes, fmtCPU, podLimits, servedPods, type StagedApp, type Unit } from '../lib/model'
import { Beam, IsoBox, IsoCylinder, IsoLabel, IsoSlab, P, faceMatrix, pts, trafficStyle } from './iso'
import { uplinks, jobState } from '../lib/backups'
import { BackupLink, BackupStation, BackupTip, type StationPlace } from './BackupStation'
import { ProviderStation, ProviderTip, type ProviderPlace } from './ProviderStation'
import { linkOK, providerHue } from '../lib/providers'
import { usePanZoom, type Bounds } from './usePanZoom'

const SLAB_H = 0.55
const PAD = 0.45
const CUBE = 0.64
const H_MAX = 2.3
// Up the screen: where the router sits, in the ring's gap.
const BACK = (5 * Math.PI) / 4
// Up and to the left: where backups leave, for the provider's bucket.
const BUCKETS = Math.PI
// Gates: an address traffic comes in by. Ingress ones stand on the hub.
const GATE_H = 1.4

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
}

interface Seg { z: number; h: number; light: number }
interface GatePlace {
  s: Service; ingress: boolean; wan: boolean; unit?: Unit
  x: number; y: number; z: number; top: [number, number, number]
  side: 'c' | 'l' | 'r' // where it stands on the hub's back edges, as seen
}
interface PodPlace {
  key: string; pod: Pod; unit: Unit; x: number; y: number; h: number; order: number
  segs: Seg[] | null // stacked containers, bottom up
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

function placePod(pod: Pod, unit: Unit, x: number, y: number, order: number): PodPlace {
  const h = podHeight(pod)
  const { memLimit, cpuCap } = podLimits(pod)
  const cs = (pod.containers ?? []).filter(c => c.memory > 0)
  let segs: Seg[] | null = null
  if (!pod.perNode && cs.length > 1 && pod.memory > 0) {
    // App containers at the bottom, sidecars on top; each as tall as its
    // share of the pod's memory.
    const sorted = [...cs].sort((a, b) => Number(!!a.sidecar) - Number(!!b.sidecar))
    let z = 0
    segs = sorted.map((c, i) => {
      const sh = (h * c.memory) / pod.memory
      const s = { z, h: sh, light: i % 2 ? -9 : 0 }
      z += sh
      return s
    })
  }
  const cage = !pod.perNode && memLimit > 0 && pod.memory >= 0 ? Math.max(h, heightFor(memLimit)) : 0
  return {
    key: pod.namespace + '/' + pod.name, pod, unit, x, y, h, order, segs, cage,
    memFrac: memLimit > 0 ? Math.max(0, pod.memory) / memLimit : 0,
    cpuFrac: !pod.perNode && cpuCap > 0 && pod.cpu >= 0 ? pod.cpu / cpuCap : -1,
  }
}

/** Nodes stand in a ring around the ingress, with a gap at the back for the
 *  router: beams fan straight out instead of crossing the cluster. */
function layout(snap: Snapshot, units: Unit[]) {
  const unitOf = new Map<string, Unit>()
  const unitIdx = new Map<string, number>()
  units.forEach((u, i) => { unitOf.set(u.id, u); unitIdx.set(u.id, i) })
  const nodes = snap.nodes ?? []
  const byNode = new Map<string, Pod[]>()
  for (const n of nodes) byNode.set(n.name, [])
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
      return placePod(pod, unitOf.get(pod.namespace)!, x0 + PAD + c + (1 - CUBE) / 2, y0 + PAD + r + (1 - CUBE) / 2, c + r)
    }).sort((a, b) => a.order - b.order)
  }

  const slots = nodes.length + (unscheduled.length ? 1 : 0) + 1
  const step = (2 * Math.PI) / slots
  // The smallest ring on which neighbours keep a gap: squares in world
  // space, so it's the larger of the x and y distances that counts.
  const sizes = [...nodes.map(() => w), ...(unscheduled.length ? [Math.max(2, Math.ceil(Math.sqrt(unscheduled.length))) + PAD * 2] : [])]
  const fits = (r: number) => sizes.every((s, i) => {
    if (i === 0) return true
    const a0 = BACK + i * step, a1 = BACK + (i + 1) * step
    return Math.max(Math.abs(r * (Math.cos(a1) - Math.cos(a0))), Math.abs(r * (Math.sin(a1) - Math.sin(a0)))) >= (s + sizes[i - 1]) / 2 + 1
  })
  let R = (w * Math.SQRT2) / 2 + 4.6
  while (!fits(R) && R < 200) R += 0.25
  const at = (slot: number, size: number) => {
    const a = BACK + slot * step
    const cx = R * Math.cos(a), cy = R * Math.sin(a)
    return { cx, cy, x: cx - size / 2, y: cy - size / 2 }
  }
  const placed: NodePlace[] = nodes.map((node, i) => {
    const p = at(i + 1, w)
    return { node, w, ...p, pods: place(byNode.get(node.name)!, p.x, p.y, side) }
  })
  let pending: NodePlace | null = null
  if (unscheduled.length) {
    const s = Math.max(2, Math.ceil(Math.sqrt(unscheduled.length)))
    const p = at(nodes.length + 1, s + PAD * 2)
    pending = { node: { name: 'unscheduled' } as Node, w: s + PAD * 2, ...p, pods: place(unscheduled, p.x, p.y, s) }
  }
  return { placed, pending, R, w }
}

const statusClass = (p: Pod) => `pod s-${p.status}`
const fracHue = (f: number) => (f > 0.9 ? 352 : f > 0.75 ? 40 : 160)

interface NodeViewProps {
  n: NodePlace
  pending?: boolean
  active: string | null
  filter: Filter
}

const dimmedBy = (active: string | null, filter: Filter) => (u: Unit) =>
  active ? u.id !== active : filter !== 'all' && (filter === 'tenant' ? u.kind !== 'tenant' : u.kind === 'tenant')

/** One node and its pods. Memoized: hovering moves a tooltip, it doesn't
 *  redraw the cluster. */
const NodeView = memo(function NodeView({ n, pending = false, active, filter }: NodeViewProps) {
  const { node } = n
  const dimmed = dimmedBy(active, filter)
  // -1: unknown (no metrics-server)
  const cpu = node.cpu?.capacity && node.cpu.used >= 0 ? node.cpu.used / node.cpu.capacity : -1
  const mem = node.memory?.capacity && node.memory.used >= 0 ? node.memory.used / node.memory.capacity : -1
  // Long names (ferry-mac-…, k3s-worker-…) shrink to fit the face.
  const faceLen = (n.w - 0.5) * 30 // face-matrix text units are screen px
  const label = node.name.toUpperCase()
  const meta = pending ? '' : `${node.arch} · ${fmtCPU(node.cpu.capacity)} · ${fmtBytes(node.memory.capacity)}${!node.ready ? ' · NOT READY' : node.unschedulable ? ' · CORDONED' : ''}`
  // A cordoned node: amber, with a sign saying how far its drain has got
  // (per-node agents stay; a drain skips them).
  const cordoned = !pending && node.unschedulable
  const toMove = n.pods.filter(pp => !pp.pod.perNode && pp.pod.status !== 'completed').length
  const agents = n.pods.length - toMove

  const hue = pending || cordoned ? 40 : !node.ready ? 350 : 190
  const barLen = n.w - 0.5
  return (
    <g className={cordoned ? 'node cordoned' : 'node'}>
      <IsoSlab x={n.x} y={n.y} w={n.w} d={n.w} h={SLAB_H} hue={hue} dashed={pending || node.unschedulable}
        active={!!active && n.pods.some(p => p.unit.id === active)} />
      {label.length * 11.2 <= faceLen ? (
        <g transform={faceMatrix('left', n.x + 0.25, n.y + n.w, SLAB_H * 0.42)}>
          <FitText className="node-name" text={label} width={faceLen} title={node.name} />
        </g>
      ) : (
        <g transform={faceMatrix('top', n.x + 0.1, n.y + n.w + 0.8, 0)}>
          <FitText className="node-name" text={label} width={(n.w + 2) * 30} title={node.name} min={0.5} />
        </g>
      )}
      {!pending && (
        <g transform={faceMatrix('left', n.x + 0.25, n.y + n.w, SLAB_H * 0.08)}>
          <FitText className="node-meta" text={meta} width={faceLen - 4} min={0.5} />
        </g>
      )}
      {/* load bars on the right face */}
      {!pending && ([['CPU', cpu, 0.36], ['MEM', mem, 0.13]] as const).map(([name, val, z]) => (
        <g key={name} transform={faceMatrix('right', n.x + n.w, n.y + n.w - 0.25, z)}>
          <rect x={0} y={-5} width={barLen * 30 * 0.866} height={4} fill="hsl(190 60% 20% / .6)" />
          {val >= 0 && <rect x={0} y={-5} width={barLen * 30 * 0.866 * Math.min(1, val)} height={4} fill={`hsl(${val > 0.85 ? 350 : val > 0.65 ? 40 : 170} 100% 60%)`} className="loadbar" />}
          <text x={barLen * 30 * 0.866 + 4} y={-1} className="node-bar-label">{name} {val >= 0 ? `${Math.round(val * 100)}%` : '—'}</text>
        </g>
      ))}
      {n.pods.map(pp => <PodView key={pp.key} pp={pp} dim={dimmed(pp.unit)} lit={active === pp.unit.id} />)}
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
      {n.pods.filter(pp => (pp.pod.status === 'crash' || pp.pod.status === 'error') && !dimmed(pp.unit)).map(pp => {
        const [mx, my] = P(pp.x + CUBE / 2, pp.y + CUBE / 2, SLAB_H + Math.max(pp.h, pp.cage) + 0.55)
        return (
          <g key={'!' + pp.key} className="alarm-mark">
            <polygon points={`${mx},${my - 9} ${mx + 8},${my + 5} ${mx - 8},${my + 5}`} />
            <text x={mx} y={my + 3.5}>!</text>
          </g>
        )
      })}
    </g>
  )
})

/** A pod: a tower as tall as its memory, split by container; a dashed cage
 *  up to its memory limit; a strip on its side filled to its CPU ceiling. */
function PodView({ pp, dim, lit }: { pp: PodPlace; dim: boolean; lit: boolean }) {
  const p = pp.pod, u = pp.unit
  const bad = p.status === 'crash' || p.status === 'error'
  const wait = p.status === 'pending' || p.status === 'starting'
  const hue = bad ? 352 : u.hue
  const sat = bad ? 92 : p.perNode ? 35 : u.kind === 'tenant' ? 92 : 70
  const light = bad ? 58 : p.perNode ? 42 : u.kind === 'tenant' ? 58 : 50
  const cls = statusClass(p) + (p.perNode ? ' per-node' : '') + (dim ? ' dim' : '') + (lit ? ' lit' : '')
  const z0 = SLAB_H
  const common = { hue, sat, variant: p.status === 'pending' ? 'wire' as const : 'solid' as const, edge: wait ? 'hsl(42 100% 70%)' : undefined }
  const { x, y } = pp
  return (
    <g className={cls} data-pod={pp.key}>
      {pp.segs
        ? pp.segs.map((s, i) => <IsoBox key={i} x={x} y={y} z={z0 + s.z} w={CUBE} d={CUBE} h={s.h} light={light + s.light} glow={i === 0 && (lit || bad)} {...common} />)
        : <IsoBox x={x} y={y} z={z0} w={CUBE} d={CUBE} h={pp.h} light={light} glow={lit || bad} {...common} />}
      {pp.cpuFrac >= 0 && pp.h > 0.3 && (() => {
        // On the right face, by the front corner.
        const f = Math.min(1, pp.cpuFrac), y0 = y + CUBE - 0.15, y1 = y + CUBE - 0.05, zt = z0 + 0.04 + (pp.h - 0.08) * f
        return (
          <g className="cpu-strip">
            <polygon points={pts([P(x + CUBE, y0, z0 + 0.04), P(x + CUBE, y1, z0 + 0.04), P(x + CUBE, y1, z0 + pp.h - 0.04), P(x + CUBE, y0, z0 + pp.h - 0.04)])} fill="hsl(200 40% 6% / .7)" />
            <polygon points={pts([P(x + CUBE, y0, z0 + 0.04), P(x + CUBE, y1, z0 + 0.04), P(x + CUBE, y1, zt), P(x + CUBE, y0, zt)])} fill={`hsl(${fracHue(pp.cpuFrac)} 100% 62%)`} />
          </g>
        )
      })()}
      {pp.cage > pp.h + 0.02 && <Cage x={x} y={y} z0={z0 + pp.h} z1={z0 + pp.cage} hue={fracHue(pp.memFrac)} hot={pp.memFrac > 0.9} />}
    </g>
  )
}

/** The headroom between a pod's memory use and its limit: the visible edges
 *  of a box, dashed. */
function Cage({ x, y, z0, z1, hue, hot }: { x: number; y: number; z0: number; z1: number; hue: number; hot: boolean }) {
  const w = CUBE
  const top = pts([P(x, y, z1), P(x + w, y, z1), P(x + w, y + w, z1), P(x, y + w, z1)])
  const edge = (ex: number, ey: number) => { const a = P(ex, ey, z0), b = P(ex, ey, z1); return `M${a[0].toFixed(1)},${a[1].toFixed(1)}L${b[0].toFixed(1)},${b[1].toFixed(1)}` }
  return (
    <g className={hot ? 'cage hot' : 'cage'} stroke={`hsl(${hue} 100% 70%)`}>
      <polygon points={top} fill={`hsl(${hue} 100% 60% / ${hot ? 0.16 : 0.05})`} />
      <path d={edge(x, y + w) + edge(x + w, y + w) + edge(x + w, y)} fill="none" />
    </g>
  )
}

export function ClusterScene({ snap, units, staged, focus, filter, onSelect, onSelectStaged, onSelectRouter, onSelectBackups, onSelectProviders }: Props) {
  const [hover, setHover] = useState<{ pod?: PodPlace; staged?: StagedApp; router?: boolean; gate?: GatePlace; backup?: StationPlace; provider?: ProviderPlace; unit?: string; x: number; y: number } | null>(null)
  const L = useMemo(() => layout(snap, units), [snap, units])
  const unitById = useMemo(() => new Map(units.map(u => [u.id, u])), [units])
  const podByKey = useMemo(() => {
    const m = new Map<string, PodPlace>()
    for (const n of [...L.placed, ...(L.pending ? [L.pending] : [])]) for (const pp of n.pods) m.set(pp.key, pp)
    return m
  }, [L])

  // The ingress stands in the middle; load balancers around it; the router
  // out at the back, in the ring's gap; staged changes off to the back right.
  const lbs = (snap.services ?? []).filter(s => s.type === 'LoadBalancer')
  const traefik = lbs.find(s => s.namespace === 'kube-system' && s.name === 'traefik')
  const traefikPods = new Set(traefik?.pods ?? [])
  // Every LoadBalancer in front of Traefik's pods is the ingress (a LAN one
  // and a WAN one, say).
  const ingressLBs = lbs.filter(s => s === traefik || (s.pods ?? []).some(p => traefikPods.has(p)) || (s.namespace === 'kube-system' && s.name.startsWith('traefik')))
  const otherLBs = lbs.filter(s => !ingressLBs.includes(s))
  // Big enough for the gates to keep their labels apart, small enough to stay
  // inside the ring.
  const hubW = Math.min(Math.max(4.8, 1.5 + 2.2 * Math.ceil((lbs.length - 1) / 2)), Math.max(4.8, (L.R - L.w * 0.72) * 1.3))
  const edge = { x: -hubW / 2, y: -hubW / 2, z: 1.4, w: hubW, d: hubW }
  const edgeTop: [number, number, number] = [0, 0, edge.z + 0.9]
  // Every address traffic comes in by is a gate, and they all stand on the
  // hub's two back edges, a V that points at the router: the internet's
  // ingress gate at the point, then the LAN's, then the other LoadBalancers,
  // outward. Ingress gates are wired to Traefik in the middle; the others
  // aren't (their traffic goes straight to the app's pods). Beams start at
  // the gate the traffic comes in by: public sites from the internet's,
  // LAN-only sites from the LAN's.
  const fwdIPs = new Set((snap.router?.forwards ?? []).filter(f => f.enabled).map(f => f.forwardIP))
  const gates: GatePlace[] = useMemo(() => {
    const wan = (s: Service) => (s.addresses ?? []).some(a => fwdIPs.has(a))
    const list = [
      ...[...ingressLBs].sort((a, b) => Number(wan(b)) - Number(wan(a))),
      ...[...otherLBs].sort((a, b) => Number(wan(b)) - Number(wan(a))),
    ]
    const h = edge.w / 2, inset = 0.55
    const step = Math.min(2.2, (edge.w - inset * 2 - 0.4) / Math.max(1, Math.ceil((list.length - 1) / 2)))
    const z = edge.z + 0.35
    return list.map((s, i) => {
      const k = Math.ceil(i / 2), side: GatePlace['side'] = i === 0 ? 'c' : i % 2 ? 'l' : 'r'
      const along = k * step
      // l: the edge x = -h (runs down-left on screen); r: y = -h (down-right).
      const x = side === 'l' ? -h + inset : -h + inset + along
      const y = side === 'r' ? -h + inset : -h + inset + along
      return {
        s, ingress: ingressLBs.includes(s), wan: wan(s), unit: unitById.get(s.namespace),
        x, y, z, side, top: [x, y, z + GATE_H + 0.2] as [number, number, number],
      }
    })
  }, [lbs.map(s => s.namespace + s.name + (s.addresses?.[0] ?? '')).join(), [...fwdIPs].join(), unitById, hubW]) // eslint-disable-line react-hooks/exhaustive-deps
  const ingressGates = gates.filter(g => g.ingress)
  const wanGate = ingressGates.find(g => g.wan)
  const lanGate = ingressGates.find(g => !g.wan) ?? ingressGates[0]
  const gateFor = (u: Unit) => (u.ingresses.every(i => i.lan) ? lanGate : wanGate ?? lanGate)
  const wanRps = wanGate ? units.filter(u => gateFor(u) === wanGate).reduce((a, u) => a + u.rps, 0) : 0
  const routerD = L.R + L.w * 0.72 + 3.6
  const router = { x: routerD * Math.cos(BACK) - 1.2, y: routerD * Math.sin(BACK) - 1.2, z: 0.8, w: 2.4 }
  const routerTop: [number, number, number] = [router.x + 1.2, router.y + 1.2, router.z + 0.7]
  const stagedNew = staged.filter(s => !s.deleting)
  const holoA = (3 * Math.PI) / 2, holoD = L.R + L.w + 3
  const holoW = Math.max(3.4, stagedNew.length * 1.9 + 0.6)
  const holo = { x: holoD * Math.cos(holoA) - holoW / 2, y: holoD * Math.sin(holoA) - 1.5, z: 1.2, w: holoW, d: 3 }
  // Outside the cluster, in a row across the left: the services controllers
  // talk to, then the backup buckets.
  const now = Date.parse(snap.time)
  const ups = useMemo(() => uplinks(snap.backups, now), [snap.backups, now])
  const btargets = snap.backups?.targets ?? []
  const provs = snap.providers ?? []
  const outside = provs.length + btargets.length
  const slot = (i: number) => {
    const x = routerD * Math.cos(BUCKETS) - 1.2, y = routerD * Math.sin(BUCKETS) - 1.2 + (i - (outside - 1) / 2) * 6
    return { x, y, w: 2.4 }
  }
  const pstations: ProviderPlace[] = provs.map((p, i) => {
    const s = slot(i)
    return { p, ...s, top: [s.x + 1.2, s.y + 1.2, 1.5] }
  })
  const stations: StationPlace[] = btargets.map((t, i) => {
    const s = slot(provs.length + i)
    return { t, ...s, top: [s.x + 1.2, s.y + 1.2, 0.5 + 3 * 0.42] }
  })

  const bounds: Bounds = useMemo(() => {
    const all = [...L.placed, ...(L.pending ? [L.pending] : [])]
    const corners = all.flatMap(n => [P(n.x, n.y + n.w, 0), P(n.x + n.w, n.y, 0), P(n.x + n.w, n.y + n.w, 0), P(n.x, n.y, 3)])
    corners.push(P(router.x, router.y, 6.5), P(router.x - 3, router.y + 3, 0), P(router.x + 3, router.y, 0))
    if (staged.length) corners.push(P(holo.x, holo.y, 4), P(holo.x + holo.w, holo.y, 3), P(holo.x + holo.w, holo.y + holo.d, 0))
    for (const s of [...stations, ...pstations]) corners.push(P(s.x, s.y, 3), P(s.x - 4, s.y + s.w + 3, 0), P(s.x + s.w, s.y + s.w, 0))
    return {
      minX: Math.min(...corners.map(c => c[0])) - 60, maxX: Math.max(...corners.map(c => c[0])) + 30,
      minY: Math.min(...corners.map(c => c[1])) - 40, maxY: Math.max(...corners.map(c => c[1])) + 30,
    }
  }, [L, router.x, router.y, staged.length, holo.x, holo.y, holo.w, holo.d, outside]) // eslint-disable-line react-hooks/exhaustive-deps

  const pz = usePanZoom(bounds, 24, w => (w > 1100 ? { left: 270, right: 330, top: 10, bottom: 10 } : w > 760 ? { left: 260, right: 0, top: 10, bottom: 10 } : { left: 0, right: 0, top: 56, bottom: 64 }))
  const active = hover?.unit ?? focus ?? null
  const dimmed = dimmedBy(active, filter)

  // Where each pod stands, for beams.
  const anchors = useMemo(() => {
    const at = (names: Set<string>, ns: string) => {
      const out: [number, number, number][] = []
      for (const n of L.placed) {
        const p = n.pods.find(pp => pp.pod.namespace === ns && names.has(pp.pod.name))
        if (p) out.push([p.x + CUBE / 2, p.y + CUBE / 2, SLAB_H + p.h])
      }
      return out
    }
    return { at }
  }, [L])

  const beams = useMemo(() => {
    const out: ReactNode[] = []
    // The ingress to the pods behind each app's Ingress backends.
    for (const u of units) {
      if (!u.ingresses.length || !u.pods.length) continue
      const backends = u.ingresses.flatMap(i => i.backends ?? [])
      const to = anchors.at(servedPods(u, backends.length ? backends : undefined), u.id)
      const rps = to.length ? u.rps / to.length : 0
      const from = gateFor(u)?.top ?? edgeTop
      to.forEach((t, i) => out.push(
        <Beam key={'i' + u.id + i} from={from} to={t} lift={1.4} hue={u.kind === 'tenant' ? u.hue : 188} active={active === u.id} rps={rps} />,
      ))
    }
    // Each other LoadBalancer to the pods its selector picks.
    for (const g of gates) {
      const u = g.unit
      if (g.ingress || !u) continue
      for (const [i, t] of anchors.at(servedPods(u, [g.s.name]), u.id).entries()) {
        out.push(<Beam key={'l' + g.s.namespace + g.s.name + i} from={g.top} to={t} hue={u.hue} lift={1.2} active={active === u.id} />)
      }
    }
    return out
  }, [units, anchors, active, gates]) // eslint-disable-line react-hooks/exhaustive-deps

  // Backups: each backed-up pod to its controller, each controller to its
  // bucket. A CronJob is its own controller: its pods go straight out.
  const backupLinks = useMemo(() => {
    const out: ReactNode[] = []
    const top = (pp: PodPlace): [number, number, number] => [pp.x + CUBE / 2, pp.y + CUBE / 2, SLAB_H + pp.h]
    const placed = [...L.placed.flatMap(n => n.pods)]
    const sources = (ns: string, pods?: string[]) => {
      const want = pods?.length ? new Set(pods) : null
      return placed.filter(pp => pp.pod.namespace === ns && (want ? want.has(pp.pod.name) : !pp.pod.perNode))
    }
    const lit = (...ns: string[]) => hover?.backup !== undefined || (!!active && ns.includes(active))
    for (const u of ups) {
      const st = stations.find(s => s.t.id === u.target)
      if (!st) continue
      if (u.controller === 'cronjob') {
        for (const j of u.jobs) for (const pp of sources(j.namespace, j.pods)) {
          out.push(<BackupLink key={u.key + pp.key} from={top(pp)} to={st.top} state={jobState(j, now)} active={lit(j.namespace)} lift={2} />)
        }
        continue
      }
      const ctrl = placed.filter(pp => pp.pod.namespace === u.namespace).sort((a, b) => Number(!!a.pod.perNode) - Number(!!b.pod.perNode) || a.pod.name.localeCompare(b.pod.name))[0]
      if (!ctrl) continue
      const ns = new Set(u.jobs.map(j => j.namespace))
      out.push(<BackupLink key={u.key} from={top(ctrl)} to={st.top} state={u.state} active={lit(u.namespace, ...ns)} lift={2} />)
      for (const j of u.jobs) for (const pp of sources(j.namespace, j.pods)) {
        if (pp === ctrl) continue
        out.push(<BackupLink key={u.key + pp.key} from={top(pp)} to={top(ctrl)} state={jobState(j, now)} feed active={lit(j.namespace, u.namespace)} lift={0.9} />)
      }
    }
    // Each controller to the services outside it talks to.
    for (const st of pstations) {
      for (const l of st.p.links) {
        const named = new Set(l.pods ?? [])
        const from = placed.filter(pp => pp.pod.namespace === l.namespace && (named.size ? named.has(pp.pod.name) : !pp.pod.perNode))[0]
        if (!from) continue
        const on = hover?.provider?.p.id === st.p.id || (!!active && active === l.namespace)
        out.push(<BackupLink key={'p' + st.p.id + l.namespace + l.controller + l.service} from={top(from)} to={st.top} state={linkOK(l) ? 'ok' : 'failing'}
          hue={providerHue(st.p.id)} active={on} lift={2} className="prov-link" />)
      }
    }
    return out
  }, [ups, L, outside, stations.map(s => s.t.id + s.x + s.y).join(), pstations.map(s => s.p.id + s.x + s.y).join(), snap.providers, active, hover?.backup, hover?.provider, now]) // eslint-disable-line react-hooks/exhaustive-deps

  const fwd = forwardTargets(snap.router, snap.nodes ?? [], ingressLBs, otherLBs)
  for (const t of fwd) {
    const n = t.kind === 'node' && L.placed.find(n => 'node:' + n.node.name === t.key)
    if (n) t.at = [n.cx, n.cy, SLAB_H]
    const g = gates.find(g => (g.ingress ? 'ingress:' + g.s.name : 'lb:' + g.s.namespace + '/' + g.s.name) === t.key)
    if (g && t.kind !== 'node' && t.kind !== 'outside') t.at = g.top
  }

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
  const front = order.filter(n => n.cx + n.cy > 0), back = order.filter(n => n.cx + n.cy <= 0)
  const floorR = L.R + L.w + 4
  const floor = useMemo(() => <RingFloor r={floorR} />, [floorR])
  const nodeProps = { active, filter }

  return (
    <div className="scene" ref={pz.ref} {...pz.handlers} onPointerMove={onMove}
      onClick={e => {
        if (pz.wasDrag()) return
        const pp = podAt(e)
        if (pp) { e.stopPropagation(); onSelect(pp.unit.id) } else onSelect(null)
      }}>
      <svg width="100%" height="100%">
        <g transform={`translate(${pz.view.x},${pz.view.y}) scale(${pz.view.k})`}>
          {floor}

          {/* the router, out at the back, and the internet above it */}
          <RouterView router={snap.router} at={router} top={routerTop} targets={fwd} rps={wanRps}
            onHover={e => tip(e, { router: true })} onLeave={() => setHover(null)}
            onClick={() => { if (!pz.wasDrag()) onSelectRouter?.() }} />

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

          {back.map(n => <NodeView key={n.node.name} n={n} {...nodeProps} />)}

          {/* the hub: Traefik in the middle, every address as a gate on its
              back edges */}
          <g className="edge">
            <IsoSlab x={edge.x} y={edge.y} z={edge.z} w={edge.w} d={edge.d} h={0.35} hue={188} active={!!active && units.some(u => u.id === active && u.ingresses.length > 0)} />
            {ingressGates.map(g => <line key={g.s.name} className="gate-trace" x1={P(g.x, g.y, g.z)[0]} y1={P(g.x, g.y, g.z)[1]} x2={P(0, 0, g.z)[0]} y2={P(0, 0, g.z)[1]} />)}
            {[...gates].sort((a, b) => (a.x + a.y) - (b.x + b.y)).map(g => {
              // The point's label sits above-left, clear of the router's beam
              // coming down onto it; the others reach away from the point.
              const anchor = g.side === 'r' ? 'start' : 'end'
              const dx = g.side === 'c' ? -12 : g.side === 'l' ? -28 : 28
              const lz = g.side === 'c' ? g.top[2] + 0.45 : g.z + GATE_H * 0.75
              const u = g.unit
              const lit = g.ingress ? (!!active && units.some(x => x.id === active && gateFor(x) === g)) || (g.wan && wanRps > 0) : active === u?.id
              const hue = g.ingress ? 188 : u?.hue ?? 188
              return (
                <g key={g.s.namespace + g.s.name} className={`gate-hit ${!g.ingress && u && dimmed(u) ? 'dim-soft' : ''}`}
                  onPointerEnter={e => tip(e, { gate: g, unit: g.ingress ? undefined : u?.id })} onPointerMove={e => tip(e, { gate: g, unit: g.ingress ? undefined : u?.id })}
                  onPointerLeave={() => setHover(null)}
                  onClick={e => { if (!g.ingress && u) { e.stopPropagation(); onSelect(u.id) } }}>
                  <Gate x={g.x} y={g.y} z={g.z} h={GATE_H} span={0.9} along={g.side === 'l' ? 'y' : 'x'} hue={hue} lit={lit} />
                  <IsoLabel x={g.x} y={g.y} z={lz} dx={dx} anchor={anchor} className={`lb-label gate-ip ${anchor === 'end' ? 'l' : 'r'}`}>
                    {g.s.addresses?.[0] ?? 'pending…'}
                  </IsoLabel>
                  <IsoLabel x={g.x} y={g.y} z={lz} dx={dx} dy={12} anchor={anchor} className={`lb-sub halo ${anchor === 'end' ? 'l' : 'r'}`}>
                    {g.ingress ? `${g.wan ? 'internet' : 'lan'} · ${g.s.name}` : `${u?.label ?? g.s.namespace} · ${lbPorts(g.s, 2)}`}
                  </IsoLabel>
                </g>
              )
            })}
            <IsoBox x={-0.5} y={-0.5} z={edge.z + 0.35} w={1} d={1} h={0.55} hue={188} light={60} glow />
            <IsoLabel x={edge.x + edge.w} y={edge.y + edge.d} z={edge.z} dy={20} className="zone-label halo">WAY IN</IsoLabel>
            <IsoLabel x={edge.x + edge.w} y={edge.y + edge.d} z={edge.z} dy={32} className="lb-sub halo">each address a gate · traefik in the middle</IsoLabel>
          </g>

          {/* beams fan out from the hub, under the front of the ring */}
          <g className="beams">{beams}</g>
          <g className="backup-links">{backupLinks}</g>

          {front.map(n => <NodeView key={n.node.name} n={n} {...nodeProps} />)}
          {L.pending && <NodeView n={L.pending} pending {...nodeProps} />}
        </g>
      </svg>

      <div className="scene-controls" onClick={e => e.stopPropagation()}>
        <button onClick={() => pz.zoom(1.25)} title="Zoom in">+</button>
        <button onClick={() => pz.zoom(0.8)} title="Zoom out">−</button>
        <button onClick={pz.reset} title="Fit">⤢</button>
      </div>

      {hover && (hover.pod || hover.staged || hover.router || hover.gate || hover.backup || hover.provider) && (
        <div className="tooltip" style={{ left: hover.x + 16, top: hover.y + 12 }}>
          {hover.pod && <PodTip pp={hover.pod} />}
          {hover.gate && <GateTip g={hover.gate} apps={units.filter(u => u.ingresses.length && gateFor(u) === hover.gate).length} lanApps={units.filter(u => u.ingresses.length > 0).length} />}
          {hover.router && snap.router && <RouterTip r={snap.router} targets={fwd} />}
          {hover.provider && <ProviderTip p={hover.provider.p} />}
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

function RouterView({ router, at, top, targets, rps, onHover, onLeave, onClick }: {
  router?: Router; at: { x: number; y: number; z: number; w: number }; top: [number, number, number]; targets: Target[]
  rps: number; onHover: (e: React.PointerEvent) => void; onLeave: () => void; onClick: () => void
}) {
  const wan = P(top[0], top[1], 5.2)
  const hasIngress = targets.some(t => t.kind === 'ingress')
  const bad = router && (!router.ready || router.forwards.some(f => f.enabled && !f.ready))
  const lines = router ? targets.flatMap(t => t.forwards.map(f => ({ f, t }))) : []
  return (
    <g className="router">
      {/* the internet */}
      <line x1={wan[0]} y1={wan[1]} x2={P(...top)[0]} y2={P(...top)[1]} className="wan-line" />
      {rps > 0 && hasIngress && <line x1={wan[0]} y1={wan[1]} x2={P(...top)[0]} y2={P(...top)[1]} pathLength={100} stroke="hsl(190 100% 80%)" {...trafficStyle(rps, 0.5)} />}
      <ellipse cx={wan[0]} cy={wan[1] - 6} rx={46} ry={14} className="wan-ring" />
      <ellipse cx={wan[0]} cy={wan[1] - 6} rx={28} ry={8} className="wan-ring inner" />
      <text x={wan[0]} y={wan[1] - 26} textAnchor="middle" className="zone-label">INTERNET</text>

      {/* forwards into the cluster: one beam per target */}
      {targets.filter(t => t.at).map(t => (
        <Beam key={t.key} from={top} to={t.at!} hue={t.forwards.every(f => f.ready) ? 188 : 40} lift={1.6}
          rps={t.kind === 'ingress' ? rps : 0} />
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
      <IsoLabel x={at.x} y={at.y + at.w} z={0} dx={-14} dy={18} anchor="end" className="zone-label">
        ROUTER{router ? ` · ${router.name}` : ''}
      </IsoLabel>
      {router ? lines.map(({ f, t }, i) => (
        <IsoLabel key={i} x={at.x} y={at.y + at.w} z={0} dx={-14} dy={33 + i * 13} anchor="end" className={`fwd-label ${f.enabled && !f.ready ? 'warn' : ''} ${!f.enabled ? 'off' : ''}`}>
          :{f.wanPort}{f.forwardPort ? `→${f.forwardPort}` : ''} {f.protocol.replace('tcp_udp', 'tcp+udp')} ⟶ {t.kind === 'ingress' ? 'ingress' : t.kind === 'node' ? t.label.replace('node ', '') : t.label}
        </IsoLabel>
      )) : (
        <IsoLabel x={at.x} y={at.y + at.w} z={0} dx={-14} dy={33} anchor="end" className="fwd-label off">port forwards not in git</IsoLabel>
      )}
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

/** The floor: a disc of grid lines that fades toward its rim. */
function RingFloor({ r }: { r: number }) {
  const lines: ReactNode[] = []
  for (let i = Math.ceil(-r); i <= r; i++) {
    const half = Math.sqrt(r * r - i * i)
    const o = (1 - (i / r) ** 2).toFixed(2)
    const a = P(i, -half), b = P(i, half), c = P(-half, i), d = P(half, i)
    lines.push(<line key={'x' + i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} opacity={o} />)
    lines.push(<line key={'y' + i} x1={c[0]} y1={c[1]} x2={d[0]} y2={d[1]} opacity={o} />)
  }
  return <g className="floor">{lines}</g>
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
    </>
  )
}

/** SVG text that shrinks to fit `width` (down to `min` of its size), then
 *  cuts the end with an ellipsis. Measured against a hidden copy, so it works
 *  for any font. */
function FitText({ text, width, className, title, min = 0.6 }: { text: string; width: number; className: string; title?: string; min?: number }) {
  const probe = useRef<SVGTextElement>(null)
  const [fit, setFit] = useState({ size: 0, shown: text })
  // Re-measure once the web fonts are in; the fallback is a different width.
  const [fonts, setFonts] = useState(0)
  useEffect(() => { document.fonts?.ready.then(() => setFonts(1)) }, [])
  useLayoutEffect(() => {
    const el = probe.current
    if (!el) return
    const full = el.getComputedTextLength()
    const base = parseFloat(getComputedStyle(el).fontSize)
    if (!full || full <= width) return setFit({ size: 0, shown: text })
    const k = Math.max(min, width / full)
    const perChar = (full / text.length) * k
    const n = Math.floor(width / perChar)
    setFit({ size: base * k, shown: n >= text.length ? text : text.slice(0, n - 1).replace(/[\s·-]+$/, '') + '…' })
  }, [text, width, min, fonts])
  return (
    <>
      <text ref={probe} className={className} x={0} y={0} visibility="hidden" aria-hidden>{text}</text>
      <text className={className} x={0} y={0} style={fit.size ? { fontSize: fit.size } : undefined}>
        {title && <title>{title}</title>}{fit.shown}
      </text>
    </>
  )
}
