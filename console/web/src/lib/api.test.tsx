import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { propose, useDNS, useRepo, useSnapshot } from './api'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const flush = () => act(() => vi.advanceTimersByTimeAsync(0))

describe('useSnapshot', () => {
  it('polls, keeps a history of load, and reports errors', async () => {
    const api = fakeAPI()
    const { result } = renderHook(() => useSnapshot(1000))
    await flush()
    expect(result.current.snap?.cluster.domain).toBe('example.com')
    expect(result.current.error).toBeNull()
    expect(result.current.history).toHaveLength(1)
    const h = result.current.history[0]
    expect(h.cpu).toBeGreaterThan(0)
    expect(h.mem).toBeLessThanOrEqual(1)

    // the same snapshot time again: no new sample
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(result.current.history).toHaveLength(1)
    // a new one: a sample
    api.set({ snapshot: demoSnap({ time: '2030-01-01T00:00:00Z' }) })
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(result.current.history).toHaveLength(2)

    // the server fails: the last snapshot stays, with the error
    api.set({ snapshot: { status: 503, body: { error: 'reading the cluster...' } } })
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(result.current.error).toBe('reading the cluster...')
    expect(result.current.snap).not.toBeNull()
    // an error without a body: the status
    api.set({ snapshot: { status: 500, body: undefined } })
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(result.current.error).toBe('500 500')
  })
  it('keeps at most 90 samples, and stops polling when unmounted', async () => {
    const api = fakeAPI()
    let t = 0
    api.fetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => demoSnap({ time: String(t++), nodes: [] }) }))
    const { result, unmount } = renderHook(() => useSnapshot(10))
    await act(() => vi.advanceTimersByTimeAsync(10 * 100))
    expect(result.current.history.length).toBe(90)
    expect(result.current.history[0]).toMatchObject({ cpu: 0, mem: 0 })
    unmount()
    const calls = api.fetch.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(api.fetch.mock.calls.length).toBe(calls)
  })
  it('a signed-out session goes to the sign-in, back to this page', async () => {
    fakeAPI({ snapshot: { status: 401, body: { error: 'signed out', login: '/auth/login' } } as never })
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, pathname: '/', search: '', hash: '#/dns', assign })
    renderHook(() => useSnapshot(1000))
    await flush()
    expect(assign).toHaveBeenCalledWith('/auth/login?next=%2F%23%2Fdns')
  })
})

describe('useRepo', () => {
  it('polls, refreshes on demand, and keeps what it had on an error', async () => {
    const api = fakeAPI()
    const { result } = renderHook(() => useRepo(5000))
    await flush()
    expect(result.current.repo?.apps.length).toBe(demoRepo().apps.length)
    expect(api.fetch).toHaveBeenCalledTimes(1)
    act(() => result.current.refresh())
    await flush()
    expect(api.fetch).toHaveBeenCalledTimes(2)
    api.fetch.mockRejectedValueOnce(new Error('offline'))
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(result.current.repo?.error).toBe('offline')
    expect(result.current.repo?.apps.length).toBe(demoRepo().apps.length)
  })
  it('an error before anything loaded: empty lists, the error', async () => {
    const api = fakeAPI()
    api.fetch.mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useRepo(5000))
    await flush()
    expect(result.current.repo).toEqual({ apps: [], proposals: [], error: 'offline' })
  })
})

describe('useDNS', () => {
  it('asks for each name once, sorted, in batches of 100, and polls', async () => {
    const api = fakeAPI()
    const names = Array.from({ length: 150 }, (_, i) => `h${i}.lan`)
    const { result } = renderHook(({ n }) => useDNS(n, 1000), { initialProps: { n: [...names, names[0]] } })
    await flush()
    const urls = api.fetch.mock.calls.map(c => String(c[0]))
    expect(urls).toHaveLength(2)
    expect(new URL(urls[0], 'http://x').searchParams.getAll('name')).toHaveLength(100)
    expect(new URL(urls[1], 'http://x').searchParams.getAll('name')).toHaveLength(50)
    expect(result.current.answers.size).toBe(150)
    expect(result.current.server).toBe('blocky.blocky-system.svc:53')
    expect(result.current.public).toBe('1.1.1.1:53')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(api.fetch).toHaveBeenCalledTimes(4)
  })
  it('the same names in another order: no new request', async () => {
    const api = fakeAPI()
    const { rerender } = renderHook(({ n }) => useDNS(n, 60000), { initialProps: { n: ['a.lan', 'b.lan'] } })
    await flush()
    rerender({ n: ['b.lan', 'a.lan'] })
    await flush()
    expect(api.fetch).toHaveBeenCalledTimes(1)
    rerender({ n: ['c.lan'] })
    await flush()
    expect(api.fetch).toHaveBeenCalledTimes(2)
  })
  it('no names: no request; an error is reported', async () => {
    const api = fakeAPI()
    const { result, rerender } = renderHook(({ n }) => useDNS(n, 60000), { initialProps: { n: [] as string[] } })
    await flush()
    expect(api.fetch).not.toHaveBeenCalled()
    api.fetch.mockResolvedValueOnce({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({ error: 'no DNS server to ask' }) })
    rerender({ n: ['a.lan'] })
    await flush()
    expect(result.current.error).toBe('no DNS server to ask')
  })
})

describe('propose', () => {
  it('posts JSON with the console’s header', async () => {
    const api = fakeAPI()
    const r = await propose('Add web', 'body', [{ path: 'apps/web.yaml', content: 'name: web' }])
    expect(r.number).toBe(101)
    const [url, init] = api.fetch.mock.calls[0]
    expect(url).toBe('/api/proposals')
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-Balsa-Console': '1' })
    expect(api.proposed).toEqual([{ title: 'Add web', body: 'body', changes: [{ path: 'apps/web.yaml', content: 'name: web' }] }])
  })
  it('throws the server’s error', async () => {
    const api = fakeAPI()
    api.set({ proposeError: { status: 403, body: { error: 'read-only: no' } } })
    await expect(propose('t', '', [])).rejects.toThrow('read-only: no')
    api.set({ proposeError: { status: 502, body: undefined } })
    await expect(propose('t', '', [])).rejects.toThrow('502')
  })
})
