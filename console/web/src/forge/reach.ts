import type { Firewall } from '../lib/api'
import { evaluate, networkZone, zoneOfIP } from '../lib/firewall'

// Who on your own networks can reach an address, by the router's
// zone-based firewall: each zone that has networks, through the policies
// there are or UniFi's defaults. The internet isn't one of them: a port
// forward opens its own way in.

export interface Reach {
  zone: string
  /** Why: the policy that lets it in, UniFi's default, or the same zone. */
  line: string
}

export interface Endpoint { ip: string; ports: { port: number; protocol: string }[] }

/** The zones that have networks, in the order the router lists them. */
export const sourceZones = (fw: Firewall) => [...new Set(fw.networks.map(n => networkZone(fw, n)))]

/** Which zones reach an endpoint, on all its ports or some. undefined: the
 *  console can't tell (no firewall, or an address on no network it knows). */
export function reachOf(fw: Firewall | undefined, e: Endpoint): Reach[] | undefined {
  if (!fw || !e.ip || !e.ports.length) return undefined
  const dst = zoneOfIP(fw, e.ip)
  if (!dst || dst === 'External') return undefined
  const out: Reach[] = []
  for (const z of sourceZones(fw)) {
    if (z === dst) { out.push({ zone: z, line: 'same zone' }); continue }
    const by = new Set<string>()
    const ok = e.ports.filter(p => {
      const r = evaluate(fw, { src: z, dst, dstIP: e.ip, port: p.port, protocol: p.protocol.toLowerCase() === 'udp' ? 'udp' : 'tcp' })
      if (r.verdict === 'allow') { r.matches.filter(m => m.action === 'ALLOW').forEach(m => by.add(m.name)); return true }
      if (r.verdict === 'default' && r.fallback === 'allow') { by.add("UniFi's default"); return true }
      return false
    })
    if (!ok.length) continue
    const why = [...by].join(', ')
    out.push({ zone: z, line: ok.length === e.ports.length ? why : `:${ok.map(p => p.port).join(',')} only · ${why}` })
  }
  return out
}

/** The zones that don't reach it at all: where an allow rule would help. */
export function cutOff(fw: Firewall | undefined, e: Endpoint): string[] {
  const r = reachOf(fw, e)
  if (!fw || !r) return []
  return sourceZones(fw).filter(z => !r.some(x => x.zone === z))
}
