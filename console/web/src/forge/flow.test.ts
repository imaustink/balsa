import { describe, expect, it } from 'vitest'
import { router, spec as mkSpec } from '../test/fixtures'
import { buildTree, inetRows, type Inet } from './components'
import { flowOf, place, wirePath } from './flow'
import type { Spec } from './spec'

const D = { w: 200, zoneW: 120, h: 70, zoneH: 50, gx: 60, gy: 16 }
const flow = (sp: Spec, inet: Inet = {}) => flowOf(buildTree(sp, inetRows(sp, inet, sp.lb.address, router(), null), 'example.com'))
const edges = (sp: Spec, inet: Inet = {}) => flow(sp, inet).edges.map(e => `${e.from}>${e.to}:${e.kind}`)

const game = mkSpec({
  hostMode: 'sub', exposure: 'lan', sso: 'proxy', database: { enabled: true, instances: 1, size: '5Gi', backup: { enabled: true, schedule: '0 30 2 * * *', retention: '30d' } },
  ports: [{ name: 'game', port: 25565, protocol: 'TCP', servicePort: '' }, { name: 'metrics', port: 9090, protocol: 'TCP', servicePort: '' }],
  lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['game'], preserveSourceIP: false },
})

describe('flowOf: traffic toward the app, then what it uses', () => {
  it('a bare app is just the app', () => {
    expect(flow(mkSpec({ memory: '' }))).toEqual({ nodes: [expect.objectContaining({ id: 'app', col: 4 })], edges: [] })
  })
  it('a public website: from the internet, through the sign-in, to the app', () => {
    expect(edges(mkSpec({ hostMode: 'sub', sso: 'proxy', memory: '' }))).toEqual(['zone:internet>website:traffic', 'website>signin:traffic', 'signin>app:traffic'])
  })
  it('a LAN website, a load balancer with a forwarded port, a port only the cluster reaches, data and config', () => {
    expect(edges(game, { 'TCP/25565': { on: true, wan: '25565' } })).toEqual([
      'zone:lan>website:traffic', 'website>signin:traffic', 'signin>app:traffic',
      'zone:lan>lb:traffic', 'lb>port:0:traffic', 'port:0>app:traffic',
      // the router forward reaches the load balancer, not the port
      'zone:internet>forward:TCP/25565:traffic', 'forward:TCP/25565>lb:traffic',
      'zone:cluster>port:1:traffic', 'port:1>app:traffic',
      'app>postgres:data', 'postgres>backup:postgres:data',
      'app>resources:config',
    ])
  })
})

describe('place: columns, lined up', () => {
  it('only the columns in use, left to right; sources narrower', () => {
    const p = place(flow(game, { 'TCP/25565': { on: true, wan: '25565' } }), D)
    expect(p.cols.map(c => c.col)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(p.cols.map(c => c.x)).toEqual([0, 180, 440, 700, 960, 1220, 1480])
    expect(p.width).toBe(1680)
    expect(p.boxes.get('zone:lan')!.w).toBe(120)
    // nothing overlaps in a column
    for (const c of p.cols) {
      const bs = [...p.boxes.values()].filter(b => b.col === c.col).sort((a, b) => a.y - b.y)
      for (let i = 1; i < bs.length; i++) expect(bs[i].y).toBeGreaterThanOrEqual(bs[i - 1].y + bs[i - 1].h)
    }
    expect(Math.min(...[...p.boxes.values()].map(b => b.y))).toBe(0)
  })
  it('one thing leading to the app sits level with it; a backup level with its database', () => {
    const p = place(flow(mkSpec({ hostMode: 'sub', memory: '', database: { ...game.database } })), D)
    const mid = (id: string) => p.boxes.get(id)!.y + p.boxes.get(id)!.h / 2
    expect(mid('website')).toBe(mid('app'))
    expect(mid('zone:internet')).toBe(mid('website'))
    expect(mid('backup:postgres')).toBe(mid('postgres'))
  })
  it('an edge that skips a column runs straight through it', () => {
    // the website goes straight to the app, past the load balancer's ports
    const sp = mkSpec({ hostMode: 'sub', memory: '', lb: { enabled: true, address: '', pool: '', ports: ['http'], preserveSourceIP: false } })
    const p = place(flow(sp), D)
    const w = p.wires.find(x => x.from === 'website' && x.to === 'app')!
    expect(w.points).toHaveLength(4)
    expect(w.points[1].y).toBe(w.points[2].y)
    expect(w.points[2].x - w.points[1].x).toBe(D.w)
    // and the port's not in its way
    const port = p.boxes.get('port:http')!
    expect(w.points[1].y < port.y || w.points[1].y > port.y + port.h).toBe(true)
    expect(wirePath(w.points)).toMatch(/^M[\d.]+,[\d.]+ C.* L.* C/)
  })
})
