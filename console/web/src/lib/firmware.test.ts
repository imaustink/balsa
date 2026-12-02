import { describe, expect, it } from 'vitest'
import type { AppFile, NetDevice, Repo } from './api'
import { deviceDocs, findDevice, firmwareChanges, firmwareTitle, setFirmware, stagedFirmware, stagedFor } from './firmware'

const file = `# Exported by unifi-export.
---
# UniFi id 1: matches the spec
apiVersion: unifi.imaustink.github.io/v1alpha1
kind: Device
metadata:
  name: switch
  namespace: unifi
spec:
  mac: 00:00:5e:00:53:02 # the rack switch
  portOverrides: [{port_idx: 8, name: Uplink}]
---
apiVersion: v1
kind: ConfigMap
metadata: { name: switch }
---
# no namespace: Argo CD's destination gives it one
apiVersion: unifi.imaustink.github.io/v1alpha1
kind: Device
metadata:
  name: ap
spec:
  mac: 00:00:5e:00:53:03
  firmware:
    version: "6.6.77"
# the end
`
const f: AppFile = { name: 'devices', path: 'network/devices/devices.yaml', sha: 's', content: file }
const dev = (o: Partial<NetDevice>): NetDevice => ({ id: 'switch', namespace: 'unifi', name: 'Switch', mac: '', ready: true, version: '7.1', upgradable: true, upgradeTo: '7.2', ...o })

describe('firmware in git', () => {
  it('finds Device documents in a multi-document file', () => {
    expect(deviceDocs(file)).toEqual([
      { name: 'switch', namespace: 'unifi', index: 0, version: undefined },
      { name: 'ap', namespace: undefined, index: 2, version: '6.6.77' },
    ])
    expect(findDevice([f], dev({}))?.doc.index).toBe(0)
    expect(findDevice([f], dev({ id: 'ap', namespace: 'unifi' }))?.doc.index).toBe(2) // no namespace in the file
    expect(findDevice([f], dev({ namespace: 'other' }))).toBeNull()
    expect(deviceDocs('a: [\n')).toEqual([]) // not YAML
  })

  it('sets spec.firmware.version, keeping comments, flow style and the other documents', () => {
    const out = setFirmware(file, new Map([[0, '7.2'], [2, '6.7.10']]))
    expect(out).toBe(file
      .replace('  portOverrides: [{port_idx: 8, name: Uplink}]\n', '  portOverrides: [{port_idx: 8, name: Uplink}]\n  firmware:\n    version: "7.2"\n')
      .replace('version: "6.6.77"', 'version: "6.7.10"'))
    expect(setFirmware(file, new Map())).toBe(file)
    // Untouched documents stay byte for byte, whatever the writer would do.
    expect(setFirmware(file, new Map([[2, '6.7.10']]))).toBe(file.replace('version: "6.6.77"', 'version: "6.7.10"'))
    expect(() => setFirmware('a: [\n', new Map([[0, '1']]))).toThrow(/not YAML/)
  })

  it('one change per file, devices not in git left out', () => {
    const { changes, devices } = firmwareChanges([f], [dev({}), dev({ id: 'ap', upgradeTo: '6.7.10' }), dev({ id: 'elsewhere' })])
    expect(changes).toHaveLength(1)
    expect(changes[0].before).toBe(file)
    expect(devices.map(d => d.id)).toEqual(['switch', 'ap'])
    expect(firmwareTitle(devices)).toBe('Update firmware on 2 devices')
    expect(firmwareTitle([dev({})])).toBe('Update Switch firmware to 7.2')
  })

  it('open pull requests that set a version are staged, by device', () => {
    const repo = { devicesPath: 'network/devices' } as Repo
    const p = (path: string, content: string) => ({ number: 7, title: 't', url: 'u', branch: 'b', created: '', changes: [{ path, content }] })
    const staged = stagedFirmware([
      p(f.path, setFirmware(file, new Map([[0, '7.2']]))),
      p('apps/x.yaml', file),
    ], repo, [f])
    expect([...staged.keys()]).toEqual(['unifi/switch']) // the ap's version is as it was
    expect(stagedFor(staged, dev({}))?.version).toBe('7.2')
    expect(stagedFirmware([p(f.path, file)], { ...repo, devicesPath: undefined }, [f]).size).toBe(0)
  })
})
