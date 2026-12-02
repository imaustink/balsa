// For component tests: the demo's snapshot and repo (captured from
// `go run . --demo`, see demo-*.json), and a fake API behind fetch.
import { vi } from 'vitest'
import type { Answer, DNSAnswers, FileChange, RepoState, Snapshot } from '../lib/api'
import demoRepoJSON from './demo-repo.json'
import demoSnapshotJSON from './demo-snapshot.json'

/** A fresh copy of the demo cluster: tests may change it. */
export const demoSnap = (o: Partial<Snapshot> = {}): Snapshot => ({ ...structuredClone(demoSnapshotJSON as unknown as Snapshot), ...o })
export const demoRepo = (o: Partial<RepoState> = {}): RepoState => ({ ...structuredClone(demoRepoJSON as unknown as RepoState), ...o })

export interface Proposed { title: string; body: string; changes: FileChange[] }

export interface FakeAPI {
  fetch: ReturnType<typeof vi.fn>
  proposed: Proposed[]
  /** What the next requests get. */
  set: (o: Partial<Pick<FakeAPI, 'snapshot' | 'repo' | 'dns' | 'proposeError' | 'actError'>>) => void
  snapshot: Snapshot | { status: number; body: unknown }
  repo: RepoState | { status: number; body: unknown }
  dns: (names: string[]) => Answer[]
  proposeError?: { status: number; body: unknown }
  // Node and network device actions asked for, and what they get when they fail.
  acted: { node?: string; device?: string; action: string; plan?: string; port?: number }[]
  actError?: { status: number; body: unknown }
}

// body undefined: not JSON (a proxy's error page), so json() fails.
const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300, status, statusText: String(status),
  json: async () => { if (body === undefined) throw new SyntaxError('not JSON'); return body },
}) as unknown as Response

/** Replaces fetch with a fake console API. */
export function fakeAPI(o: Partial<Pick<FakeAPI, 'snapshot' | 'repo' | 'dns'>> = {}): FakeAPI {
  const api: FakeAPI = {
    proposed: [],
    acted: [],
    snapshot: o.snapshot ?? demoSnap(),
    repo: o.repo ?? demoRepo(),
    dns: o.dns ?? (names => names.map(name => ({ name, lan: { addrs: ['192.0.2.200'] }, public: { addrs: ['198.18.0.77'] } }))),
    set: v => Object.assign(api, v),
    fetch: vi.fn(),
  }
  const reply = (v: unknown) => (v && typeof v === 'object' && 'status' in v && 'body' in v && typeof (v as { status: unknown }).status === 'number'
    ? json((v as { status: number }).status, (v as { body: unknown }).body) : json(200, v))
  api.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = new URL(url, 'http://console.test')
    if (u.pathname === '/api/snapshot') return reply(api.snapshot)
    if (u.pathname === '/api/repo') return reply(api.repo)
    if (u.pathname === '/api/dns') {
      const names = u.searchParams.getAll('name')
      const out: DNSAnswers = { server: 'blocky.blocky-system.svc:53', public: '1.1.1.1:53', answers: api.dns(names) }
      return json(200, out)
    }
    const devAct = u.pathname.match(/^\/api\/network\/devices\/([^/]+)\/([^/]+)\/([a-z-]+)$/)
    if (devAct && init?.method === 'POST') {
      const body = init.body ? JSON.parse(String(init.body)) : {}
      api.acted.push({ device: `${decodeURIComponent(devAct[1])}/${decodeURIComponent(devAct[2])}`, action: devAct[3], port: body.port })
      if (api.actError) return json(api.actError.status, api.actError.body)
      return json(200, { message: `${devAct[3]} ${devAct[2]}: done` })
    }
    const nodeAct = u.pathname.match(/^\/api\/nodes\/([^/]+)\/([a-z-]+)$/)
    if (nodeAct && init?.method === 'POST') {
      const body = init.body ? JSON.parse(String(init.body)) : {}
      api.acted.push({ node: decodeURIComponent(nodeAct[1]), action: nodeAct[2], plan: body.plan })
      if (api.actError) return json(api.actError.status, api.actError.body)
      return json(200, { message: `${nodeAct[2]} ${nodeAct[1]}: done` })
    }
    if (u.pathname === '/api/proposals' && init?.method === 'POST') {
      if (api.proposeError) return json(api.proposeError.status, api.proposeError.body)
      api.proposed.push(JSON.parse(String(init.body)))
      return json(201, { number: 100 + api.proposed.length, url: `https://github.com/example/homelab/pull/${100 + api.proposed.length}`, branch: 'balsa-console/x' })
    }
    return json(404, { error: 'not found' })
  })
  vi.stubGlobal('fetch', api.fetch)
  return api
}
