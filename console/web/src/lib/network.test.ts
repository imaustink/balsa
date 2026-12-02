import { describe, expect, it } from 'vitest'
import type { NetDevice, Node, SiteCheck } from './api'
import {
  deviceKind, deviceTone, fmtBps, fmtRate, fmtSpeed, fmtUptime, powerCycleBy, powerOnBy, powerWays, requestLabel, siteLine, siteTone, waiting,
} from './network'

const dev = (o: Partial<NetDevice> = {}): NetDevice => ({ id: 'd', name: 'd', mac: '00:00:5e:00:53:ff', ready: true, ...o })
const node = (power: Node['power']): Node => ({
  name: 'n', roles: null, ready: true, unschedulable: false, arch: 'arm64', os: '', kernel: '', kubelet: '', ip: '',
  cpu: { capacity: 1, used: 0 }, memory: { capacity: 1, used: 0 }, podCapacity: 1, created: '', power,
})
const check = (o: Partial<SiteCheck>): SiteCheck => ({ host: 'h', url: 'https://h/', up: true, ms: 10, checked: '', ...o })

describe('network', () => {
  it('formats', () => {
    expect(fmtBps(38_200_000)).toBe('38.2 Mb/s')
    expect(fmtBps(1_500_000_000)).toBe('1.50 Gb/s')
    expect(fmtBps(900)).toBe('900 b/s')
    expect(fmtRate(4_775_000)).toBe('38.2 Mb/s') // bytes per second, in bits
    expect(fmtSpeed(2500)).toBe('2.5G')
    expect(fmtSpeed(100)).toBe('100M')
    expect(fmtSpeed()).toBe('')
    expect(fmtUptime(3_560_000)).toBe('41d 4h')
    expect(fmtUptime(3700)).toBe('1h 1m')
    expect(fmtUptime(0)).toBe('—')
  })

  it('a device: its light and kind', () => {
    expect(deviceTone(dev({ state: 'Connected' }))).toBe('ok')
    expect(deviceTone(dev({ state: 'Upgrading' }))).toBe('busy')
    expect(deviceTone(dev({ state: 'Heartbeat missed' }))).toBe('warn')
    expect(deviceTone(dev({ state: 'Disconnected' }))).toBe('bad')
    expect(deviceTone(dev())).toBe('unknown')
    expect(deviceKind(dev({ type: 'udm' }))).toBe('Gateway')
    expect(deviceKind(dev({ type: 'usw' }))).toBe('Switch')
    expect(deviceKind(dev({ type: 'uap' }))).toBe('Access point')
  })

  it('requests', () => {
    expect(requestLabel('power-cycle-port.5')).toBe('Power cycle port 5')
    expect(requestLabel('upgrade')).toBe('Firmware upgrade')
    const d = dev({ requests: [{ name: 'restart', request: 'a' }, { name: 'upgrade', request: 'b', result: 'Succeeded' }] })
    expect(waiting(d, 'restart')?.request).toBe('a')
    expect(waiting(d, 'upgrade')).toBeUndefined()
  })

  it('site checks', () => {
    expect(siteTone(undefined)).toBeUndefined()
    expect(siteTone(check({ ms: 40 }))).toBe('ok')
    expect(siteTone(check({ ms: 1900 }))).toBe('slow')
    expect(siteTone(check({ up: false }))).toBe('bad')
    expect(siteLine(check({ code: 302, ms: 40 }))).toBe('302 · 40 ms')
    expect(siteLine(check({ up: false, code: 502, error: 'Bad Gateway' }))).toBe('down: Bad Gateway')
    expect(siteLine(check({ up: false, error: '' }))).toBe('down: no answer')
  })

  it('how a node is powered', () => {
    const poe = node({ poe: { device: 'unifi/sw', name: 'Rack switch', port: 3, powerW: '5.1' }, mac: '00:00:5e:00:53:01', can: ['power-cycle', 'power-on'], onBy: 'wol', cycleBy: 'poe' })
    expect(powerWays(poe)).toEqual([['PoE', 'Rack switch port 3, 5.1 W'], ['MAC', '00:00:5e:00:53:01']])
    expect(powerCycleBy(poe)).toBe('cycles PoE on Rack switch port 3')
    expect(powerOnBy(poe)).toMatch(/Wake-on-LAN to 00:00:5e:00:53:01/)
    const plug = node({ outlet: ['off', 'on'], onBy: 'outlet', cycleBy: 'outlet-off-on' })
    expect(powerCycleBy(plug)).toBe('switches its outlet off and on')
    expect(powerOnBy(plug)).toBe('switches its outlet on')
    expect(powerWays(node(undefined))).toEqual([])
  })
})
