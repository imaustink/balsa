import type { Network, Node } from '../lib/api'
import { networkLabel, subnetParts } from '../lib/records'
import { lanPlace, vpnKind } from '../lib/vpn'
import { boxFaces, faceMatrix, T } from './iso'
import { FitText } from './Server'

/** A network at home other than the one the cluster is on, with the nodes
 *  the router sees on it: a Mac on the Wi-Fi, say, its tunnel up or not. */
export interface HomePlate {
  net: Network; zone: string
  p: { x0: number; y0: number; x1: number; y1: number }
  nodes: { node: Node }[]
}

/** What's said of a node on it: where the router sees it, and its tunnel
 *  if it has one ("mac-02 · Hallway AP, Wi-Fi home · WireGuard up too"). */
export function homeNodeLine(n: Node): string {
  const at = n.lan ? lanPlace(n.lan) : n.ip
  return `${n.name} · ${at}${n.vpn ? ` · ${vpnKind(n.vpn)} up too` : ''}`
}

/** Its plate: like the network's, smaller, named along its front. */
export function HomeNetPlate({ h }: { h: HomePlate }) {
  const { p } = h
  const H = 0.2
  const f = boxFaces(p.x0, p.y0, -H, p.x1 - p.x0, p.y1 - p.y0, H)
  const width = (p.x1 - p.x0 - 0.8) * T
  const sub = subnetParts(h.net.subnet)
  // A line for each node, while there are few.
  const lines = h.nodes.length <= 2 ? h.nodes.map(n => homeNodeLine(n.node)) : []
  return (
    <g className="plate home-net" data-network={h.net.name}>
      <polygon points={f.left} className="plate-side" />
      <polygon points={f.right} className="plate-side dark" />
      <polygon points={f.top} className="plate-top" />
      <g transform={faceMatrix('top', p.x0 + 0.4, p.y1 + 0.7, 0)}>
        <FitText text={networkLabel(h).toUpperCase()} width={width} className="plate-name" />
        <g transform="translate(0,13)">
          <FitText text={[sub?.cidr, `${h.nodes.length} node${h.nodes.length === 1 ? '' : 's'} here`].filter(Boolean).join(' · ')} width={width} className="plate-sub" />
        </g>
        {lines.map((l, i) => (
          <g key={i} transform={`translate(0,${26 + i * 12})`}>
            <FitText text={l} width={width} className="plate-sub home-node-line" />
          </g>
        ))}
      </g>
    </g>
  )
}
