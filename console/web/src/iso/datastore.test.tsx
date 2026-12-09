import { fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Datastore, DatastoreMember } from '../lib/api'
import { lagWord, memberLine, memberOK, roleWord, serverNodes, storeState } from '../lib/datastore'
import { buildUnits, stagedApps } from '../lib/model'
import { demoRepo, demoSnap } from '../test/api'
import { ClusterScene } from './ClusterScene'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;(SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 10
})
afterEach(() => vi.unstubAllGlobals())

const repo = demoRepo()
const m = (o: Partial<DatastoreMember>): DatastoreMember => ({ name: 'db', address: '192.0.2.1', ...o })

describe('lib/datastore', () => {
  it('roles in the console’s words', () => {
    expect(roleWord(m({ role: 'leader' }))).toBe('primary')
    expect(roleWord(m({ role: 'sync_standby' }))).toBe('sync replica')
    expect(roleWord(m({ role: 'replica' }))).toBe('replica')
    expect(roleWord(m({}))).toBe('unknown')
    expect(roleWord(m({ role: 'something_new' }))).toBe('something_new')
  })
  it('a member is fine when the primary runs and a replica streams', () => {
    expect(memberOK(m({ role: 'leader', state: 'running' }))).toBe(true)
    expect(memberOK(m({ role: 'leader', state: 'stopped' }))).toBe(false)
    expect(memberOK(m({ role: 'replica', state: 'streaming' }))).toBe(true)
    expect(memberOK(m({ role: 'replica', state: 'starting' }))).toBe(false)
    expect(memberOK(m({}))).toBe(false)
  })
  it('the whole: ok, degraded (a replica down), down (no primary, or no answer)', () => {
    const d = (members: DatastoreMember[], error?: string): Datastore => ({ members, error })
    const p = m({ name: 'a', role: 'leader', state: 'running' }), r = m({ name: 'b', role: 'replica', state: 'streaming' })
    expect(storeState(d([p, r]))).toBe('ok')
    expect(storeState(d([p, { ...r, state: 'stopped' }]))).toBe('degraded')
    expect(storeState(d([r]))).toBe('down')
    expect(storeState(d([m({}), m({})], 'no Patroni answered'))).toBe('down')
  })
  it('lag and member lines', () => {
    expect(lagWord(0)).toBe('in sync')
    expect(lagWord(512)).toBe('512 B behind')
    expect(lagWord(1536)).toBe('1.5 KiB behind')
    expect(lagWord(16 * 1024)).toBe('16 KiB behind')
    expect(lagWord(3 * 1024 ** 3)).toBe('3.0 GiB behind')
    expect(memberLine(m({ name: 'db-a', role: 'leader', state: 'running' }))).toBe('db-a · primary')
    expect(memberLine(m({ name: 'db-b', role: 'replica', state: 'streaming', lag: 0 }))).toBe('db-b · replica')
    expect(memberLine(m({ name: 'db-c', role: 'replica', state: 'stopped', lag: 99 }))).toBe('db-c · replica · stopped')
    expect(memberLine(m({ name: 'db-d' }))).toBe('db-d · unknown · no answer')
  })
  it('the servers: control-plane nodes', () => {
    expect(serverNodes(demoSnap().nodes!).map(n => n.name)).toEqual(['pi-01', 'pi-02', 'pi-03'])
  })
})

describe('the graph: the datastore', () => {
  const scene = (snap = demoSnap()) =>
    render(<ClusterScene snap={snap} units={buildUnits(snap, repo.apps)} staged={stagedApps(repo.proposals, repo.apps, 'apps')} focus={null} filter="all" onSelect={vi.fn()} onSelectStaged={vi.fn()} />)

  it('a station with a cylinder per host, the primary marked, a link from each server', () => {
    scene()
    const st = document.querySelector('.datastore-station')!
    expect([...st.querySelectorAll('.ds-member')].map(e => e.getAttribute('data-member'))).toEqual(['db-a', 'db-b', 'db-c'])
    expect(st.querySelector('.ds-member.primary')?.getAttribute('data-member')).toBe('db-a')
    // the primary stands on a lit square, not taller: height is memory elsewhere
    expect(st.querySelectorAll('.ds-mark')).toHaveLength(1)
    expect(st.querySelector('.ds-member.primary .ds-mark')).not.toBeNull()
    const tops = [...st.querySelectorAll('.ds-member ellipse')].map(e => Number(e.getAttribute('cy')) - Number(e.parentElement!.querySelector('path')!.getAttribute('d')!.match(/L[\d.-]+,([\d.-]+)/)![1]))
    expect(new Set(tops.map(t => t.toFixed(1))).size).toBe(1)
    expect(st.classList).toContain('ds-ok')
    expect(document.querySelectorAll('.kine-link')).toHaveLength(3)
  })
  it('its hosts on the nodes\' network: on the plate, named on its slab like a node', () => {
    scene()
    const st = document.querySelector('.datastore-station')!
    expect(st.textContent).toContain('DATASTORE')
    expect(st.textContent).toContain('Patroni · 3 hosts')
    expect(st.textContent).not.toContain('K3S DATASTORE') // the left-wall label
  })
  it('on the plate: a server per host, the primary signed, WAL streaming to each replica', () => {
    scene()
    const st = document.querySelector('.datastore-station')!
    expect(st.querySelectorAll('.ds-member .node-slab')).toHaveLength(3)
    expect([...st.querySelectorAll('.ds-member .chassis-front .node-name:not([visibility])')].map(e => e.lastChild!.textContent)).toEqual(['DB-A', 'DB-B', 'DB-C'])
    expect(st.querySelector('.ds-member.primary .ds-sign')!.textContent).toContain('PRIMARY')
    expect(st.querySelectorAll('.ds-sign')).toHaveLength(1)
    // db-b a sync replica in sync, db-c 16 KiB behind: both streaming, dots on each line
    const link = (n: string) => st.querySelector(`.ds-repl[data-member="${n}"]`)!
    expect(st.querySelectorAll('.ds-repl')).toHaveLength(2)
    expect(link('db-b').classList).toContain('repl-ok')
    expect(link('db-c').classList).toContain('repl-behind')
    // the dots are drawn in the motion layer over the scene
    expect(document.querySelector('.ds-repl-dots[data-member="db-b"]')).not.toBeNull()
    expect(document.querySelector('.ds-repl-dots[data-member="db-c"]')).not.toBeNull()
    expect(st.querySelector('.ds-member[data-member="db-c"] .chassis-side')!.textContent).toContain('16 KiB behind')
  })
  it('a replica not streaming: its line dashed red, no dots', () => {
    const s = demoSnap()
    s.datastore!.members[2] = { ...s.datastore!.members[2], state: 'stopped' }
    scene(s)
    const l = document.querySelector('.ds-repl[data-member="db-c"]')!
    expect(l.classList).toContain('repl-down')
    expect(document.querySelector('.ds-repl-dots[data-member="db-c"]')).toBeNull()
  })
  it('its hosts elsewhere: outside the plate, along its left wall, every host listed', () => {
    const s = demoSnap()
    s.datastore!.members = s.datastore!.members.map((m, i) => ({ ...m, address: `198.51.100.${10 + i}` }))
    scene(s)
    const st = document.querySelector('.datastore-station')!
    expect(st.textContent).toContain('K3S DATASTORE')
    expect(st.textContent).toContain('db-c · replica · 16 KiB behind')
    expect(st.querySelectorAll('.node-slab')).toHaveLength(0) // a pad, not servers
    expect(st.querySelectorAll('.ds-repl')).toHaveLength(2)
  })
  it('hover: its links light, and it lists every host', () => {
    scene()
    document.querySelector('.scene')!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect
    fireEvent.pointerEnter(document.querySelector('.datastore-box')!, { clientX: 10, clientY: 10 })
    const tip = document.querySelector('.tooltip')!
    expect(tip.textContent).toContain('K3S DATASTORE · k3s-datastore')
    expect(tip.textContent).toContain('db-a · 192.0.2.31')
    expect(tip.textContent).toContain('replica · streaming · 16 KiB behind')
    expect(document.querySelectorAll('.kine-link.active')).toHaveLength(3)
  })
  it('no member answered: it says so, every host hollow, the links red', () => {
    const s = demoSnap()
    s.datastore = { members: s.datastore!.members.map(({ name, address }) => ({ name, address })), error: 'no Patroni answered: db-a: connection refused' }
    scene(s)
    const st = document.querySelector('.datastore-station')!
    expect(st.classList).toContain('ds-down')
    expect(st.textContent).toContain('no member answered')
    expect(st.querySelectorAll('.ds-member.bad')).toHaveLength(3)
    expect(document.querySelectorAll('.kine-link.bk-failing')).toHaveLength(3)
  })
  it('a failover underway: no primary yet, links to the pad', () => {
    const s = demoSnap()
    s.datastore!.members[0] = { ...s.datastore!.members[0], role: 'replica', state: 'stopped' }
    scene(s)
    expect(document.querySelector('.datastore-station')!.classList).toContain('ds-down')
    expect(document.querySelectorAll('.ds-member.primary')).toHaveLength(0)
    expect(document.querySelectorAll('.kine-link')).toHaveLength(3)
  })
  it('none known: no station', () => {
    scene(demoSnap({ datastore: undefined }))
    expect(document.querySelector('.datastore-station')).toBeNull()
    expect(document.querySelector('.kine-link')).toBeNull()
  })
})
