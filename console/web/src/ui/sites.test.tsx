// The sites' checks wherever hosts are listed, and the internet link in
// the router panel.
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildUnits } from '../lib/model'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { Apps } from '../views/Apps'
import { Topology } from '../views/Topology'
import { Inspector } from './Inspector'
import { RouterPanel } from './RouterPanel'

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

const snap = demoSnap()
const units = buildUnits(snap, demoRepo().apps)
const byHost = (host: string) => units.find(u => u.ingresses.some(i => i.hosts?.includes(host)))!

describe('site checks', () => {
  it('the trace: a light by each host, the check in its title', () => {
    render(<Topology snap={snap} units={units} focus={null} filter="all" by="app" onSelect={vi.fn()} onOpenNode={vi.fn()} />)
    const down = screen.getByText('alertmanager.example.com').querySelector('.site-check')!
    expect(down).toHaveClass('t-bad')
    expect(down).toHaveAttribute('title', 'https://alertmanager.example.com/: down: Bad Gateway')
    expect(screen.getByText('prometheus.example.com').querySelector('.site-check')).toHaveClass('t-slow')
    expect(screen.getByText('grafana.example.com').querySelector('.site-check')).toHaveClass('t-ok')
  })

  it('the inspector: how each endpoint answered', () => {
    render(<Inspector unit={byHost('alertmanager.example.com')} snap={snap} onClose={vi.fn()} onEdit={vi.fn()} onDecommission={vi.fn()} />)
    expect(screen.getByText('down: Bad Gateway')).toBeInTheDocument()
  })

  it('the apps list', () => {
    render(<Apps snap={snap} units={units} onSelect={vi.fn()} onNew={vi.fn()} />)
    expect(document.querySelectorAll('.at-ep .site-check').length).toBeGreaterThan(3)
    expect(document.querySelector('.at-ep .site-check.t-slow')).not.toBeNull()
  })

  it('no checks, no lights', () => {
    render(<Topology snap={demoSnap({ sites: undefined })} units={units} focus={null} filter="all" by="app" onSelect={vi.fn()} onOpenNode={vi.fn()} />)
    expect(document.querySelectorAll('.site-check')).toHaveLength(0)
  })
})

describe('RouterPanel: the internet link', () => {
  it('up, its throughput and latency, and a way to the network page', () => {
    fakeAPI()
    render(<RouterPanel snap={snap} repo={demoRepo()} onClose={vi.fn()} onStaged={vi.fn()} />)
    const line = document.querySelector('.wan-line')!
    expect(line.textContent).toMatch(/^Internetup · ↓[\d.]+ Mb\/s ↑[\d.]+ Mb\/s · \d+ ms · Example Fiber network$/)
    expect(screen.getByRole('link', { name: 'network' })).toHaveAttribute('href', '#/network')
  })

  it('nothing without the network', () => {
    fakeAPI()
    render(<RouterPanel snap={demoSnap({ network: undefined })} repo={demoRepo()} onClose={vi.fn()} onStaged={vi.fn()} />)
    expect(document.querySelector('.wan-line')).toBeNull()
  })
})
