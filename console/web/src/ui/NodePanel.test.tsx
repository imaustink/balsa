import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Snapshot } from '../lib/api'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { NodePanel } from './NodePanel'

afterEach(() => vi.unstubAllGlobals())

const FILE = 'balsa/k3s-config/values.yaml'

/** The demo, with upgrade Plans: pi-01 up to date, pi-02 waiting for a
 *  reboot, pi-03 upgrading; node actions on unless `acts` is false. */
function snap(o: { acts?: boolean; file?: boolean } = {}): Snapshot {
  const s = demoSnap()
  const names = (s.nodes ?? []).map(n => n.name)
  s.cluster.actions = o.acts === false ? undefined : ['nodes']
  s.cluster.repo.upgradesFile = o.file === false ? undefined : FILE
  s.upgrades = { plans: [{ namespace: 'system-upgrade', name: 'nodes-os', kind: 'os', version: 'noble', nodes: names, applying: [], current: names.length - 1, rollable: true }] }
  for (const n of s.nodes ?? []) {
    n.upgrades = [{ plan: 'nodes-os', kind: 'os', version: 'noble', state: 'current' }]
    n.rebootRequired = n.name === 'pi-02'
  }
  return s
}

function show(s: Snapshot, name: string) {
  const api = fakeAPI({ snapshot: s })
  const repo = demoRepo({ upgrades: { name: 'values.yaml', path: FILE, sha: 'x', content: 'nodesOs:\n  run: "2026-11-02.1"\n' } })
  const p = { onClose: vi.fn(), onStaged: vi.fn() }
  render(<NodePanel snap={s} repo={repo} name={name} {...p} />)
  return { api, ...p, user: userEvent.setup() }
}

describe('NodePanel', () => {
  it('shows what the node runs and how up to date it is', () => {
    show(snap(), 'pi-02')
    expect(screen.getByRole('heading', { name: 'pi-02' })).toBeInTheDocument()
    expect(screen.getByText('reboot pending', { selector: '.upd-chip' })).toBeInTheDocument()
    expect(screen.getByText('Ubuntu 24.04.3 LTS')).toBeInTheDocument()
    expect(screen.getByText(/kured reboots the node in its maintenance window/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reboot now' })).toBeInTheDocument()
  })

  it('asks before acting, then acts', async () => {
    const { user, api } = show(snap(), 'pi-01')
    await user.click(screen.getByRole('button', { name: 'Drain' }))
    expect(screen.getByText(/evict its pods/)).toBeInTheDocument()
    expect(api.acted).toHaveLength(0)
    await user.click(screen.getAllByRole('button', { name: 'Drain' }).at(-1)!)
    await waitFor(() => expect(api.acted).toEqual([{ node: 'pi-01', action: 'drain', plan: undefined }]))
    expect(await screen.findByText('drain pi-01: done')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Update now' }))
    expect(screen.getByText(/Run nodes-os on pi-01 again/)).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Update now' }).at(-1)!)
    await waitFor(() => expect(api.acted.at(-1)).toEqual({ node: 'pi-01', action: 'upgrade', plan: 'nodes-os' }))
  })

  it('says what went wrong', async () => {
    const { user, api } = show(snap(), 'pi-01')
    api.set({ actError: { status: 403, body: { error: 'node actions are off' } } })
    await user.click(screen.getByRole('button', { name: 'Cordon' }))
    await user.click(screen.getAllByRole('button', { name: 'Cordon' }).at(-1)!)
    expect(await screen.findByText(/node actions are off/)).toBeInTheDocument()
  })

  it('offers no actions to someone who can’t use them', () => {
    show(snap({ acts: false }), 'pi-01')
    expect(screen.queryByRole('button', { name: 'Drain' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Update now' })).toBeNull()
    expect(screen.getByText('up to date', { selector: '.upd-chip' })).toBeInTheDocument()
  })

  it('rolls an OS upgrade across the nodes by pull request', async () => {
    const { user, api } = show(snap(), 'pi-01')
    await user.click(screen.getByRole('button', { name: /Roll an OS upgrade across all/ }))
    await user.click(screen.getByRole('button', { name: /Open pull request/ }))
    await waitFor(() => expect(api.proposed).toHaveLength(1))
    const ch = api.proposed[0].changes[0]
    expect(ch.path).toBe(FILE)
    expect(ch.content).toMatch(/^nodesOs:\n {2}run: "\d{4}-\d{2}-\d{2}\.1"\n$/)
    expect(api.proposed[0].body).toContain('one at a time')
  })

  it('waits for a run to finish before rolling another', () => {
    const s = snap()
    s.upgrades!.plans[0].applying = ['pi-03']
    show(s, 'pi-01')
    expect(screen.getByRole('button', { name: /Roll an OS upgrade/ })).toBeDisabled()
    expect(screen.getByText(/pi-03 upgrading now/)).toBeInTheDocument()
  })

  it('has no rolling upgrade without k3s-config in the repo', () => {
    show(snap({ file: false }), 'pi-01')
    expect(screen.queryByRole('button', { name: /Roll an OS upgrade/ })).toBeNull()
  })
})
