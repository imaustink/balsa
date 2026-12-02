import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildUnits } from '../lib/model'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { Grid } from './Grid'
import { Topology, type ListBy } from './Topology'

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

function show(by: ListBy, o: { focus?: string | null } = {}) {
  const snap = demoSnap()
  const units = buildUnits(snap, demoRepo().apps)
  const p = { onSelect: vi.fn(), onOpenNode: vi.fn() }
  const r = render(<Topology snap={snap} units={units} focus={o.focus ?? null} filter="all" by={by} {...p} />)
  return { snap, units, ...p, ...r, user: userEvent.setup() }
}

describe('Topology: the rack', () => {
  it('a unit per node, its pods slotted in, and its load', () => {
    const { snap } = show('node')
    const units = document.querySelectorAll('.ru')
    expect(units).toHaveLength(snap.nodes!.length)
    const pi4 = [...units].find(u => u.textContent!.includes('pi-04'))!
    expect(pi4.className).toContain('cordoned')
    expect(within(pi4 as HTMLElement).getByText('drained')).toBeInTheDocument() // only per-node pods left
    const pi1 = [...units].find(u => u.textContent!.includes('pi-01'))!
    const mods = pi1.querySelectorAll('.mod')
    expect(mods.length).toBe(snap.pods!.filter(p => p.node === 'pi-01' && !p.perNode).length)
    expect(pi1.querySelectorAll('.agent').length).toBe(snap.pods!.filter(p => p.node === 'pi-01' && p.perNode).length)
    expect(pi1.textContent).toContain('Ubuntu 24.04.3')
  })

  it('hover lights an app everywhere; a click opens it, or the node', async () => {
    const { onSelect, onOpenNode, user, units } = show('node')
    const t = units.find(u => u.kind === 'tenant' && u.pods.length > 0)!
    const mod = [...document.querySelectorAll('.mod')].find(m => m.getAttribute('title')!.startsWith(t.id + '/'))!
    fireEvent.pointerEnter(mod)
    const lit = document.querySelectorAll('.mod.lit').length
    expect(lit).toBe(t.pods.filter(p => !p.perNode && p.node).length)
    expect(document.querySelectorAll('.mod.dim').length).toBe(document.querySelectorAll('.mod').length - lit)
    fireEvent.pointerLeave(mod)
    expect(document.querySelectorAll('.mod.dim')).toHaveLength(0)
    await user.click(mod)
    expect(onSelect).toHaveBeenCalledWith(t.id)
    await user.click(screen.getByText('pi-02').closest('button')!)
    expect(onOpenNode).toHaveBeenCalledWith('pi-02')
  })

  it('finds an app by name, host or address', async () => {
    const { user, units } = show('node')
    const t = units.find(u => u.ingresses.some(i => i.hosts?.length))!
    await user.type(screen.getByPlaceholderText(/Search apps/), t.ingresses.find(i => i.hosts?.length)!.hosts![0])
    const on = [...document.querySelectorAll('.mod:not(.dim)')]
    expect(on.length).toBeGreaterThan(0)
    expect(on.every(m => m.getAttribute('title')!.startsWith(t.id + '/'))).toBe(true)
  })
})

describe('Topology: the trace', () => {
  it('each app, from its way in to the nodes its pods run on', async () => {
    const { units, onSelect, onOpenNode, user } = show('app')
    const rows = document.querySelectorAll('.flow:not(.head)')
    expect(rows).toHaveLength(units.length)
    // Tenants first.
    const kinds = [...rows].map(r => units.find(u => r.querySelector('.flow-app b')!.textContent === u.label)!.kind)
    expect(kinds.indexOf('platform')).toBeGreaterThan(kinds.lastIndexOf('tenant'))
    const web = units.find(u => u.ingresses.some(i => i.hosts?.length))!
    const row = [...rows].find(r => r.querySelector('.flow-app b')!.textContent === web.label)! as HTMLElement
    for (const h of new Set(web.ingresses.flatMap(i => i.hosts ?? []))) expect(within(row).getByText(h)).toBeInTheDocument()
    const lb = units.find(u => u.services.some(s => s.type === 'LoadBalancer' && s.addresses?.length))!
    const lbRow = [...rows].find(r => r.querySelector('.flow-app b')!.textContent === lb.label)!
    expect(lbRow.textContent).toContain(lb.services.find(s => s.type === 'LoadBalancer')!.addresses![0])
    await user.click(within(row).getByText(web.label))
    expect(onSelect).toHaveBeenCalledWith(web.id)
    await user.click(row.querySelector('.on-node')!)
    expect(onOpenNode).toHaveBeenCalledWith(web.pods.map(p => p.node).sort()[0])
    fireEvent.pointerEnter(row)
    expect(document.querySelectorAll('.flow.dim')).toHaveLength(rows.length - 1)
  })
})

describe('Topology: public DNS in the trace', () => {
  it("a site's record is the first hop of its way in", () => {
    show('app')
    const hop = (host: string) => [...document.querySelectorAll('.way-hop')].find(h => h.querySelector('.way.site')!.textContent!.includes(host))!
    // a CNAME: the record it goes through
    const argo = hop('argocd.example.com').querySelector('.way.rec')!
    expect(argo.textContent).toBe('dnslab')
    expect(argo.getAttribute('title')).toContain('argocd.example.com CNAME lab.example.com')
    expect(argo.getAttribute('title')).toContain('then the router')
    // an A record to Traefik's LAN address: LAN only
    const vault = hop('vault.example.com').querySelector('.way.rec')!
    expect(vault.textContent).toBe('dnsA')
    expect(vault).toHaveClass('lan')
    expect(vault.getAttribute('title')).toContain('then 192.0.2.200')
    // every record that names a site
    expect(document.querySelectorAll('.way.rec')).toHaveLength(10)
  })
  it('a record not synced is amber; no records, no hops', () => {
    const snap = demoSnap()
    snap.records!.find(r => r.name === 'lab.example.com')!.synced = false
    const units = buildUnits(snap, demoRepo().apps)
    const { unmount } = render(<Topology snap={snap} units={units} focus={null} filter="all" by="app" onSelect={vi.fn()} />)
    expect(document.querySelectorAll('.way.rec.warn')).toHaveLength(5) // everything through lab
    unmount()
    render(<Topology snap={demoSnap({ records: undefined })} units={units} focus={null} filter="all" by="app" onSelect={vi.fn()} />)
    expect(document.querySelectorAll('.way-hop, .way.rec')).toHaveLength(0)
  })
})

describe('Grid: map, rack, trace', () => {
  it('switches views and remembers the choice', async () => {
    fakeAPI()
    const snap = demoSnap()
    const units = buildUnits(snap, demoRepo().apps)
    const p = { snap, units, staged: [], history: [], focus: null, onSelect: vi.fn(), onOpenStaged: vi.fn(), onOpenRouter: vi.fn() }
    const user = userEvent.setup()
    const { unmount } = render(<Grid {...p} />)
    expect(document.querySelector('.scene')).not.toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Rack' }))
    expect(document.querySelector('.scene')).toBeNull()
    expect(document.querySelector('.rack')).not.toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Trace' }))
    expect(document.querySelector('.flows')).not.toBeNull()
    unmount()
    render(<Grid {...p} />)
    expect(document.querySelector('.flows')).not.toBeNull()
  })
})
