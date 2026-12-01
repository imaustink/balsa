import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Provider } from '../lib/api'
import { buildUnits, issues, stagedApps } from '../lib/model'
import { linkLabel, linkOK, linksFrom, providerHue, providerOK } from '../lib/providers'
import { demoRepo, demoSnap } from '../test/api'
import { Inspector } from '../ui/Inspector'
import { ProvidersPanel } from '../ui/ProvidersPanel'
import { ClusterScene } from './ClusterScene'
import { LabelStack } from './iso'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;(SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 10
})
afterEach(() => vi.unstubAllGlobals())

const repo = demoRepo()
const failing = () => {
  const s = demoSnap()
  s.providers![0].links[1] = { ...s.providers![0].links[1], ready: false, error: 'Invalid API token' }
  return s
}

describe('lib/providers', () => {
  const p: Provider = { id: 'aws', name: 'AWS', links: [
    { namespace: 'a', controller: 'external-dns', service: 'Route 53', ready: true },
    { namespace: 'b', controller: 'ack', service: 'S3', ready: true, error: 'throttled' },
  ] }
  it('colors, health, labels', () => {
    expect(providerHue('aws')).toBe(32)
    expect(providerHue('someone')).toBe(providerHue('someone'))
    expect(providerHue('someone')).toBeGreaterThanOrEqual(20)
    expect(linkOK(p.links[0])).toBe(true)
    expect(linkOK(p.links[1])).toBe(false) // an error, even if ready
    expect(providerOK(p)).toBe(false)
    expect(linkLabel(p.links[0])).toBe('Route 53 · external-dns')
  })
  it('the links from a namespace', () => {
    expect(linksFrom(demoSnap(), 'cert-manager').map(x => `${x.p.name} ${x.l.service}`)).toEqual(['Cloudflare DNS', "Let's Encrypt ACME"])
    expect(linksFrom(demoSnap({ providers: undefined }), 'cert-manager')).toEqual([])
  })
  it('a link that fails needs attention, on its controller', () => {
    const s = failing()
    const { list } = issues(buildUnits(s, repo.apps), Date.parse(s.time), s.backups, s.providers)
    expect(list.find(i => i.unit.id === 'external-dns')?.what).toBe('Cloudflare DNS: Invalid API token')
  })
})

describe('the graph: outside the cluster', () => {
  function scene(snap = demoSnap(), o: Partial<Parameters<typeof ClusterScene>[0]> = {}) {
    const p = { onSelect: vi.fn(), onSelectStaged: vi.fn(), onSelectProviders: vi.fn() }
    render(<ClusterScene snap={snap} units={buildUnits(snap, repo.apps)} staged={stagedApps(repo.proposals, repo.apps, 'apps')} focus={null} filter="all" {...p} {...o} />)
    return p
  }
  it('a station per provider beside the bucket, a link from each controller', () => {
    scene()
    const st = [...document.querySelectorAll('.provider-station')]
    expect(st.map(s => s.getAttribute('data-provider'))).toEqual(['cloudflare', 'letsencrypt'])
    expect(st[0].textContent).toContain('CLOUDFLARE')
    expect(st[0].textContent).toContain('DNS · external-dns')
    expect(st[1].textContent).toContain('ACME · cert-manager')
    expect(document.querySelectorAll('.backup-station')).toHaveLength(1)
    expect(document.querySelectorAll('.prov-link')).toHaveLength(3)
    expect(document.querySelectorAll('.prov-link.active')).toHaveLength(0)
  })
  it('hover: its links light, and it says who talks to it; a click opens the list', () => {
    const p = scene()
    document.querySelector('.scene')!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect
    const box = document.querySelector('[data-provider="cloudflare"] .provider-box')!
    fireEvent.pointerMove(box, { clientX: 5, clientY: 5 })
    expect(document.querySelector('.tooltip')!.textContent).toContain('DNS records for example.com')
    expect(document.querySelectorAll('.prov-link.active')).toHaveLength(2)
    fireEvent.click(box)
    expect(p.onSelectProviders).toHaveBeenCalled()
    expect(p.onSelect).not.toHaveBeenCalled()
  })
  it('focusing a controller lights its links; a failing one is red', () => {
    scene(failing(), { focus: 'cert-manager' })
    expect(document.querySelectorAll('.prov-link.active')).toHaveLength(2)
    expect(document.querySelector('[data-provider="cloudflare"]')!.classList).toContain('bad')
    expect(document.querySelector('[data-provider="cloudflare"]')!.textContent).toContain('DNS · external-dns · failing')
    expect(document.querySelectorAll('.prov-link.bk-failing')).toHaveLength(1)
  })
  it('none: no stations; a controller with no pods placed: no link', () => {
    scene(demoSnap({ providers: undefined }))
    expect(document.querySelector('.provider-station')).toBeNull()
    document.body.innerHTML = ''
    const s = demoSnap()
    s.providers!.push({ id: 'gcp', name: 'Google Cloud', links: [{ namespace: '', controller: 'provider-gcp', service: 'all services', ready: true }] })
    scene(s)
    expect(document.querySelectorAll('.provider-station')).toHaveLength(3)
    expect(document.querySelectorAll('.prov-link')).toHaveLength(3)
  })
  it('a label stack: the first line on top', () => {
    const { container } = render(<svg><LabelStack x={0} y={0} lines={[{ text: 'A', className: 'a' }, { text: 'B', className: 'b' }]} /></svg>)
    const [a, b] = [...container.querySelectorAll('text')]
    expect(+a.getAttribute('y')!).toBeLessThan(+b.getAttribute('y')!)
    expect(a.getAttribute('text-anchor')).toBe('end')
  })
})

describe('ProvidersPanel', () => {
  it('each provider, who talks to it and what for; Inspect a controller; the backups', async () => {
    const onSelect = vi.fn(), onOpenBackups = vi.fn(), onClose = vi.fn()
    render(<ProvidersPanel snap={demoSnap()} onSelect={onSelect} onOpenBackups={onOpenBackups} onClose={onClose} />)
    expect(document.querySelector('.insp-stats')!.textContent).toContain('connections3')
    const secs = [...document.querySelectorAll('.prov-sec')]
    expect(secs.map(s => s.getAttribute('data-provider'))).toEqual(['cloudflare', 'letsencrypt'])
    expect(secs[0].textContent).toContain('DNS records for example.com')
    const user = userEvent.setup()
    await user.click(screen.getAllByRole('button', { name: 'Inspect' })[1])
    expect(onSelect).toHaveBeenCalledWith('external-dns')
    await user.click(screen.getByRole('button', { name: 'Every backup' }))
    expect(onOpenBackups).toHaveBeenCalled()
    await user.click(screen.getByTitle('Close (Esc)'))
    expect(onClose).toHaveBeenCalled()
  })
  it('a failing link says why; none found says how to add one', () => {
    render(<ProvidersPanel snap={failing()} onSelect={vi.fn()} onOpenBackups={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Invalid API token')).toBeInTheDocument()
    expect(document.querySelector('.insp-stats')!.textContent).toContain('failing1')
    document.body.innerHTML = ''
    render(<ProvidersPanel snap={demoSnap({ providers: undefined, backups: undefined })} onSelect={vi.fn()} onOpenBackups={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/annotate the controller's pods/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Every backup' })).toBeNull()
  })
})

describe('Inspector: talks to', () => {
  it('a controller lists what it talks to, and a failure', () => {
    const s = failing()
    const units = buildUnits(s, repo.apps)
    render(<Inspector unit={units.find(u => u.id === 'external-dns')!} snap={s} onClose={vi.fn()} onEdit={vi.fn()} onDecommission={vi.fn()} />)
    const sec = [...document.querySelectorAll('.insp-sec')].find(x => x.querySelector('h3')!.textContent!.startsWith('Talks to'))!
    expect(sec.textContent).toContain('Cloudflare')
    expect(sec.textContent).toContain('Invalid API token')
  })
  it('an app that talks to nothing outside has no such section', () => {
    const units = buildUnits(demoSnap(), repo.apps)
    render(<Inspector unit={units.find(u => u.id === 'reader')!} snap={demoSnap()} onClose={vi.fn()} onEdit={vi.fn()} onDecommission={vi.fn()} />)
    expect([...document.querySelectorAll('.insp-sec h3')].some(h => h.textContent!.startsWith('Talks to'))).toBe(false)
  })
})
