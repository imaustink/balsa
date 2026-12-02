import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import type { Snapshot } from '../lib/api'
import { demoSnap, fakeAPI } from '../test/api'
import { Network } from './Network'

afterEach(() => vi.unstubAllGlobals())

function snap(actions: string[] | undefined = ['network']): Snapshot {
  const s = demoSnap()
  s.cluster.actions = actions
  return s
}

function Harness({ s, open }: { s: Snapshot; open?: string }) {
  const [o, setO] = useState<string | undefined>(open)
  return <Network snap={s} open={o} onOpen={k => setO(k ?? undefined)} />
}

function show(s: Snapshot, open?: string) {
  const api = fakeAPI({ snapshot: s })
  render(<Harness s={s} open={open} />)
  return { api, user: userEvent.setup() }
}

const device = (id: string) => document.querySelector(`[data-device="${id}"]`) as HTMLElement

describe('Network', () => {
  it('the internet link, and every device', () => {
    show(snap())
    expect(screen.getByRole('heading', { name: 'Network' })).toBeInTheDocument()
    expect(screen.getByText('Example Fiber')).toBeInTheDocument()
    expect(screen.getByText('198.51.100.23')).toBeInTheDocument()
    expect(screen.getByText('99.98%')).toBeInTheDocument()
    expect(screen.getByText(/3 devices · 6 wired, 6 wireless clients/)).toBeInTheDocument()
    for (const name of ['Gateway', 'Rack switch', 'Hallway AP']) expect(within(device(name === 'Gateway' ? 'gateway' : name === 'Rack switch' ? 'switch-rack' : 'ap-hallway')).getByText(name, { selector: 'b' })).toBeInTheDocument()
    expect(within(device('switch-rack')).getByText('→ 7.2.123.16565')).toBeInTheDocument()
  })

  it('a device opens to its ports, their PoE and clients, nodes by name', async () => {
    const { user } = show(snap())
    await user.click(within(device('switch-rack')).getByRole('button', { name: /Rack switch/ }))
    const sw = device('switch-rack')
    expect(within(sw).getByRole('heading', { name: 'Ports' })).toBeInTheDocument()
    expect(within(sw).getByText('pi-01', { selector: 'b' })).toBeInTheDocument()
    expect(within(sw).getAllByText(/^PoE [\d.]+ W$/).length).toBeGreaterThan(3)
    expect(within(sw).getByText('2.5G')).toBeInTheDocument()
  })

  it('wireless clients on an access point', async () => {
    show(snap(), 'unifi/ap-hallway')
    const ap = device('ap-hallway')
    expect(within(ap).getByRole('heading', { name: /Wireless clients/ })).toBeInTheDocument()
    expect(within(ap).getByText('thermostat')).toBeInTheDocument()
    expect(within(ap).getAllByText('iot').length).toBe(3)
  })

  it('restarts, upgrades and cycles a port, each after asking', async () => {
    const { user, api } = show(snap(), 'unifi/switch-rack')
    const sw = () => device('switch-rack')
    await user.click(within(sw()).getByRole('button', { name: 'Upgrade firmware' }))
    expect(within(sw()).getByText(/from 7\.1\.26\.15869 to 7\.2\.123\.16565/)).toBeInTheDocument()
    await user.click(within(sw()).getAllByRole('button', { name: 'Upgrade firmware' }).at(-1)!)
    await waitFor(() => expect(api.acted).toEqual([{ device: 'unifi/switch-rack', action: 'upgrade', port: undefined }]))
    expect(await within(sw()).findByText('upgrade switch-rack: done')).toBeInTheDocument()

    await user.click(within(sw()).getAllByRole('button', { name: 'Power cycle' })[1])
    expect(within(sw()).getByText(/Cut PoE power on Rack switch port 2 \(pi-02\) and turn it back on: pi-02 loses power/)).toBeInTheDocument()
    await user.click(within(sw()).getAllByRole('button', { name: 'Power cycle' }).at(-1)!)
    await waitFor(() => expect(api.acted.at(-1)).toEqual({ device: 'unifi/switch-rack', action: 'power-cycle-port', port: 2 }))

    await user.click(within(sw()).getByRole('button', { name: 'Restart' }))
    expect(within(sw()).getByText(/Everything behind it loses the network/)).toBeInTheDocument()
    await user.click(within(sw()).getAllByRole('button', { name: 'Restart' }).at(-1)!)
    await waitFor(() => expect(api.acted.at(-1)).toEqual({ device: 'unifi/switch-rack', action: 'restart', port: undefined }))
  })

  it('says what went wrong', async () => {
    const { user, api } = show(snap(), 'unifi/gateway')
    api.set({ actError: { status: 422, body: { error: 'Gateway is busy' } } })
    await user.click(within(device('gateway')).getByRole('button', { name: 'Restart' }))
    expect(within(device('gateway')).getByText(/The whole LAN loses the internet/)).toBeInTheDocument()
    await user.click(within(device('gateway')).getAllByRole('button', { name: 'Restart' }).at(-1)!)
    expect(await within(device('gateway')).findByText('Gateway is busy')).toBeInTheDocument()
  })

  it('requests: waiting, done, failed', () => {
    const s = snap()
    s.network!.devices[1].requests = [
      { name: 'power-cycle-port.2', request: 'a' },
      { name: 'restart', request: 'b', result: 'Failed', message: 'device offline', time: new Date().toISOString() },
    ]
    show(s, 'unifi/switch-rack')
    const sw = device('switch-rack')
    expect(within(sw).getByText('Power cycle port 2')).toBeInTheDocument()
    expect(within(sw).getByText('asked for, waiting for the operator')).toBeInTheDocument()
    expect(within(sw).getByText('failed: device offline')).toBeInTheDocument()
    expect(within(sw).getByRole('button', { name: 'Cycling…' })).toBeDisabled()
  })

  it('read-only without the network actions', () => {
    show(snap(['nodes']), 'unifi/switch-rack')
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Power cycle' })).toBeNull()
  })

  it('says why there is nothing to show', () => {
    show(demoSnap({ network: undefined }))
    expect(screen.getByText(/BALSA_NETWORK_DEVICES/)).toBeInTheDocument()
  })
})
