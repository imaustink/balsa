import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Snapshot } from '../lib/api'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { NodePanel } from './NodePanel'

afterEach(() => vi.unstubAllGlobals())

/** The demo: the Pis on the rack switch's PoE ports, the NUC on a smart
 *  plug, every node with its MAC. */
function snap(actions: string[] = ['nodes', 'power']): Snapshot {
  const s = demoSnap()
  s.cluster.actions = actions
  return s
}

function show(s: Snapshot, name: string) {
  const api = fakeAPI({ snapshot: s })
  render(<NodePanel snap={s} repo={demoRepo()} name={name} onClose={vi.fn()} onStaged={vi.fn()} />)
  return { api, user: userEvent.setup() }
}

describe('NodePanel: power', () => {
  it('says what powers the node', () => {
    show(snap(), 'pi-01')
    expect(screen.getByRole('heading', { name: 'Power from outside the node' })).toBeInTheDocument()
    expect(screen.getByText(/^Rack switch port 1, [\d.]+ W$/)).toBeInTheDocument()
    expect(screen.getByText(/^00:00:5e:00:53:/)).toBeInTheDocument()
  })

  it('power cycles a PoE node after asking, saying it isn’t drained', async () => {
    const { user, api } = show(snap(), 'pi-01')
    expect(screen.queryByRole('button', { name: 'Power on' })).toBeNull() // it's up
    await user.click(screen.getByRole('button', { name: 'Power cycle' }))
    expect(screen.getByText(/Cut pi-01's power and turn it back on: it cycles PoE on Rack switch port 1\. The OS isn't shut down first/)).toBeInTheDocument()
    expect(screen.getByText(/It isn't drained/)).toBeInTheDocument()
    expect(api.acted).toHaveLength(0)
    await user.click(screen.getAllByRole('button', { name: 'Power cycle' }).at(-1)!)
    await waitFor(() => expect(api.acted).toEqual([{ node: 'pi-01', action: 'power-cycle', plan: undefined }]))
    expect(await screen.findByText('power-cycle pi-01: done')).toBeInTheDocument()
  })

  it('powers on a node that is off', async () => {
    const s = snap()
    s.nodes!.find(n => n.name === 'nuc-01')!.ready = false
    const { user, api } = show(s, 'nuc-01')
    expect(screen.getByText('cycle')).toBeInTheDocument() // its outlet
    await user.click(screen.getByRole('button', { name: 'Power on' }))
    expect(screen.getByText(/Power nuc-01 on: the console sends Wake-on-LAN/)).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Power on' }).at(-1)!)
    await waitFor(() => expect(api.acted).toEqual([{ node: 'nuc-01', action: 'power-on', plan: undefined }]))
  })

  it('shows a power cycle the operator hasn’t done yet, and waits for it', () => {
    const s = snap()
    s.nodes!.find(n => n.name === 'pi-02')!.power!.poe!.requested = '2026-12-02T10:00:00Z'
    show(s, 'pi-02')
    expect(screen.getByText('Power cycle asked for')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Power cycle' })).toBeDisabled()
  })

  it('no power buttons without the power actions; the shutdown confirm says how it comes back', async () => {
    const { user } = show(snap(['nodes']), 'pi-03')
    expect(screen.getByRole('heading', { name: 'Power from outside the node' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Power cycle' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Shut down' }))
    expect(screen.getByText(/Power on, here, brings it back/)).toBeInTheDocument()
  })

  it('a node the console can’t power: no section, and only its power button brings it back', async () => {
    const s = snap()
    delete s.nodes!.find(n => n.name === 'pi-03')!.power
    const { user } = show(s, 'pi-03')
    expect(screen.queryByRole('heading', { name: 'Power from outside the node' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Shut down' }))
    expect(screen.getByText(/only its power button/)).toBeInTheDocument()
  })
})
