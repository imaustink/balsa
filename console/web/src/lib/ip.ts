import type { Pool, Service } from './api'

const toNum = (ip: string) => {
  const p = ip.trim().split('.').map(Number)
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]
}
const toIP = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')

/** Every IPv4 address in a pool (ranges, CIDRs, single addresses), capped. */
export function poolAddresses(pool: Pool, cap = 512): string[] {
  const out: string[] = []
  for (const a of pool.addresses) {
    let lo: number | null = null, hi: number | null = null
    if (a.includes('-')) {
      const [x, y] = a.split('-')
      lo = toNum(x); hi = toNum(y)
    } else if (a.includes('/')) {
      const [x, bits] = a.split('/')
      const base = toNum(x), b = Number(bits)
      if (base !== null && b >= 0 && b <= 32) {
        const size = 2 ** (32 - b)
        lo = Math.floor(base / size) * size
        hi = lo + size - 1
        if (b < 31) { lo += 1; hi -= 1 } // skip network and broadcast
      }
    } else {
      lo = hi = toNum(a)
    }
    if (lo === null || hi === null) continue
    for (let n = lo; n <= hi && out.length < cap; n++) out.push(toIP(n))
  }
  return out
}

export function usedAddresses(services: Service[]): Map<string, string> {
  const used = new Map<string, string>()
  for (const s of services) {
    if (s.type !== 'LoadBalancer') continue
    for (const a of [...(s.addresses ?? []), ...(s.requested ? s.requested.split(',') : [])]) {
      used.set(a.trim(), `${s.namespace}/${s.name}`)
    }
  }
  return used
}

export function poolOf(pools: Pool[], ip: string): Pool | undefined {
  return pools.find(p => poolAddresses(p, 4096).includes(ip))
}

export const isIPv4 = (s: string) => toNum(s) !== null
