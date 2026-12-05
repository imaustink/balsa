import { describe, expect, it } from 'vitest'
import { demoSnap } from '../test/api'
import { cutOff, reachOf, sourceZones } from './reach'

const fw = demoSnap().router!.firewall!

describe('reach: who on your network gets to an address', () => {
  it('lists the zones that have networks, once each', () => {
    expect(sourceZones(fw)).toEqual(['Internal', 'Servers', 'IoT', 'Hotspot'])
  })
  it('the ingress: the LAN by its policy, the cluster by being there', () => {
    expect(reachOf(fw, { ip: '192.0.2.200', ports: [{ port: 443, protocol: 'TCP' }] })).toEqual([
      { zone: 'Internal', line: 'internal-to-cluster' },
      { zone: 'Servers', line: 'same zone' },
    ])
    expect(cutOff(fw, { ip: '192.0.2.200', ports: [{ port: 443, protocol: 'TCP' }] })).toEqual(['IoT', 'Hotspot'])
  })
  it('a zone let in on some ports says which', () => {
    const r = reachOf(fw, { ip: '192.0.2.210', ports: [{ port: 8123, protocol: 'tcp' }, { port: 25565, protocol: 'tcp' }] })
    expect(r).toContainEqual({ zone: 'IoT', line: ':8123 only · iot-to-home-assistant' })
  })
  it("can't tell without a firewall, an address, or one it doesn't know", () => {
    expect(reachOf(undefined, { ip: '192.0.2.200', ports: [{ port: 443, protocol: 'tcp' }] })).toBeUndefined()
    expect(reachOf(fw, { ip: '', ports: [{ port: 443, protocol: 'tcp' }] })).toBeUndefined()
    expect(reachOf(fw, { ip: '8.8.8.8', ports: [{ port: 443, protocol: 'tcp' }] })).toBeUndefined()
    expect(cutOff(fw, { ip: '', ports: [] })).toEqual([])
  })
})
