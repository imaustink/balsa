import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Backups } from '../lib/api'
import { buildUnits, stagedApps } from '../lib/model'
import { demoRepo, demoSnap } from '../test/api'
import { BackupsPanel } from '../ui/BackupsPanel'
import { Inspector } from '../ui/Inspector'
import { BackupLink } from './BackupStation'
import { ClusterScene } from './ClusterScene'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;(SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 10
})
afterEach(() => vi.unstubAllGlobals())

const repo = demoRepo()
const withBackups = (f: (b: Backups) => void) => { const s = demoSnap(); f(s.backups!); return s }

function scene(snap = demoSnap(), o: Partial<Parameters<typeof ClusterScene>[0]> = {}) {
  const units = buildUnits(snap, repo.apps)
  const p = { onSelect: vi.fn(), onSelectStaged: vi.fn(), onSelectRouter: vi.fn(), onSelectBackups: vi.fn() }
  render(<ClusterScene snap={snap} units={units} staged={stagedApps(repo.proposals, repo.apps, 'apps')} focus={null} filter="all" {...p} {...o} />)
  return p
}

describe('the graph: backups', () => {
  it('a bucket at its provider, a line per controller, links from the pods through their controllers', () => {
    scene()
    const st = document.querySelector('.backup-station')!
    expect(st.textContent).toContain('BACKUPS · CLOUDFLARE R2')
    expect(st.textContent).toContain('s3://example-backups')
    expect(st.textContent).toContain('Longhorn · 2 volumes')
    expect(st.textContent).toContain('CloudNativePG · 1 database')
    expect(st.textContent).toContain('vault-snapshot · daily at 04:30')
    expect(st.classList).toContain('bk-ok')
    // Up: Longhorn's and CloudNativePG's controllers to the bucket, and
    // vault's pod (a CronJob is its own controller). Feeds: the volumes'
    // and the database's pods to their controllers.
    expect(document.querySelectorAll('.bk-link.up:not(.prov-link):not(.kine-link)')).toHaveLength(3)
    expect(document.querySelectorAll('.bk-link.feed')).toHaveLength(3)
    expect(document.querySelectorAll('.bk-link.active')).toHaveLength(0)
  })

  it('hovering the bucket lights every link and says what goes there; a click opens the list', () => {
    const p = scene()
    const scn = document.querySelector('.scene')!
    scn.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect
    const box = document.querySelector('.backup-box')!
    fireEvent.pointerMove(box, { clientX: 5, clientY: 5 })
    const tip = document.querySelector('.tooltip')!
    expect(tip.textContent).toContain('BACKUPS · Cloudflare R2')
    expect(tip.textContent).toContain('volume minecraft-data')
    expect(tip.textContent).toContain('Postgres reader-postgres')
    expect(tip.textContent).toContain('through Longhorn, CloudNativePG, CronJob')
    expect(document.querySelectorAll('.bk-link.active')).toHaveLength(6)
    fireEvent.pointerLeave(box)
    expect(document.querySelector('.tooltip')).toBeNull()
    fireEvent.click(box)
    expect(p.onSelectBackups).toHaveBeenCalled()
    expect(p.onSelect).not.toHaveBeenCalled()
  })

  it('focusing an app lights its own backups', () => {
    scene(demoSnap(), { focus: 'reader' })
    const lit = document.querySelectorAll('.bk-link.active')
    expect(lit).toHaveLength(2) // reader's pod to CloudNativePG, CloudNativePG to the bucket
  })

  it('failing and late backups show; a bucket a controller can’t reach is failing', () => {
    const s = withBackups(b => {
      b.jobs[2].error = 'WAL archiving: 403 Forbidden'
      b.jobs[0].lastSuccess = '2026-11-20T05:00:00Z'
      b.targets[0].error = 'Longhorn: unavailable'
    })
    scene(s)
    const st = document.querySelector('.backup-station')!
    expect(st.classList).toContain('bk-failing')
    expect(st.textContent).toContain('Longhorn: unavailable')
    expect(st.textContent).toMatch(/CloudNativePG · 1 database · .* · failing/)
    expect(st.textContent).toMatch(/Longhorn · 2 volumes · .* · late/)
    expect(document.querySelectorAll('.bk-link.bk-failing').length).toBeGreaterThan(0)
  })

  it('no backup system: no bucket; a second bucket stands beside the first', () => {
    scene(demoSnap({ backups: undefined }))
    expect(document.querySelector('.backup-station')).toBeNull()
    document.body.innerHTML = ''
    const s = withBackups(b => {
      b.targets.push({ id: 'other', provider: 'AWS S3', bucket: 'offsite' })
      b.jobs[3].target = 'other'
    })
    scene(s)
    expect(document.querySelectorAll('.backup-station')).toHaveLength(2)
    expect(document.body.textContent).toContain('BACKUPS · AWS S3')
  })

  it('a link: a curve, brighter when active', () => {
    const { container } = render(<svg><BackupLink from={[0, 0, 0]} to={[4, 4, 1]} state="ok" active feed /></svg>)
    expect(container.querySelector('.bk-link.feed.active')).not.toBeNull()
    expect(container.querySelectorAll('path')).toHaveLength(1)
    expect(container.querySelector('path')!.getAttribute('d')).toMatch(/^M.* Q/)
  })
  it('a wire: along the floor, square corners, no end dot until lit', () => {
    const { container } = render(<svg><BackupLink from={[0, 0, 1]} to={[4, 4, 1]} state="ok" wire="y" /></svg>)
    expect(container.querySelector('.bk-link.wire')).not.toBeNull()
    expect(container.querySelector('path')!.getAttribute('d')).not.toContain('Q')
    expect(container.querySelector('path')!.getAttribute('d')!.split('L')).toHaveLength(5)
    expect(container.querySelector('circle')).toBeNull()
  })
})

describe('BackupsPanel', () => {
  const editable = new Map([['minecraft', 'minecraft'], ['reader', 'reader']])
  it('every backup, by controller; where it goes; Configure for the forge’s apps', async () => {
    const onConfigure = vi.fn(), onClose = vi.fn()
    render(<BackupsPanel snap={demoSnap()} editable={editable} onConfigure={onConfigure} onClose={onClose} />)
    expect(screen.getByText('s3://example-backups', { selector: 'h2' })).toBeInTheDocument()
    expect(screen.getByText('Backups · Cloudflare R2')).toBeInTheDocument()
    const sections = [...document.querySelectorAll('.insp-sec h3')].map(h => h.textContent)
    expect(sections).toEqual(['Where they go object storage', 'Longhorn volumes, by recurring job', 'CloudNativePG base backups and WAL', 'CronJob scheduled jobs'])
    const rows = document.querySelectorAll('.bk-row')
    expect(rows).toHaveLength(4)
    const db = [...rows].find(r => r.textContent!.includes('reader/reader-postgres'))!
    expect(db.textContent).toContain('daily at 02:30 · WAL continuously · keeps 30d')
    expect(db.textContent).toContain('s3://example-backups/cnpg/reader')
    expect(screen.getAllByRole('button', { name: 'Configure' })).toHaveLength(2) // not Vault's, not Pocket ID's
    const user = userEvent.setup()
    await user.click(screen.getAllByRole('button', { name: 'Configure' })[1])
    expect(onConfigure).toHaveBeenCalledWith('reader')
    await user.click(screen.getByTitle('Close (Esc)'))
    expect(onClose).toHaveBeenCalled()
  })

  it('counts what’s failing and late, with the error', () => {
    const s = withBackups(b => { b.jobs[0].error = 'proxy refused'; b.jobs[1].lastSuccess = undefined; b.targets[0].error = 'Longhorn: unavailable' })
    render(<BackupsPanel snap={s} editable={new Map()} onConfigure={vi.fn()} onClose={vi.fn()} />)
    const stats = document.querySelector('.insp-stats')!.textContent
    expect(stats).toContain('Failing1')
    expect(stats).toContain('Late1')
    expect(screen.getByText('proxy refused')).toBeInTheDocument()
    expect(screen.getByText('Longhorn: unavailable')).toBeInTheDocument()
    expect(screen.getByText('not yet run')).toBeInTheDocument()
    expect(screen.getByText(/none yet/)).toBeInTheDocument()
  })

  it('nothing found; no bucket', () => {
    render(<BackupsPanel snap={demoSnap({ backups: undefined })} editable={new Map()} onConfigure={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/No backup system found/)).toBeInTheDocument()
    document.body.innerHTML = ''
    render(<BackupsPanel snap={demoSnap({ backups: { targets: [], jobs: [] } })} editable={new Map()} onConfigure={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/No bucket/)).toBeInTheDocument()
  })
})

describe('Inspector: backups', () => {
  const units = buildUnits(demoSnap(), repo.apps)
  const show = (id: string, snap = demoSnap()) => {
    const onEdit = vi.fn()
    render(<Inspector unit={units.find(u => u.id === id)!} snap={snap} onClose={vi.fn()} onEdit={onEdit} onDecommission={vi.fn()} />)
    return { onEdit, sec: () => [...document.querySelectorAll('.insp-sec')].find(s => s.querySelector('h3')!.textContent!.startsWith('Backups'))! }
  }
  it('an app’s backups, and a way to change them', async () => {
    const { onEdit, sec } = show('reader')
    expect(sec().textContent).toContain('to example-backups')
    expect(sec().textContent).toContain('Postgres reader-postgres')
    expect(sec().textContent).toMatch(/CloudNativePG · daily at 02:30 · \d+\w ago/)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Configure backups' }))
    expect(onEdit).toHaveBeenCalledWith('backup')
  })
  it('an app with storage but nothing backed up says so', () => {
    const s = withBackups(b => { b.jobs = b.jobs.filter(j => j.namespace !== 'minecraft') })
    const { sec } = show('minecraft', s)
    expect(sec().textContent).toContain('Nothing here is backed up. Add a backup to its database or volume in the forge.')
  })
  it('a failing one shows its error; a platform app has no Configure', () => {
    const s = withBackups(b => { b.jobs[3].error = 'BackoffLimitExceeded' })
    const { sec } = show('vault', s)
    expect(sec().textContent).toContain('BackoffLimitExceeded')
    expect(sec().textContent).toContain('failing')
    expect(screen.queryByRole('button', { name: 'Configure backups' })).toBeNull()
  })
})
