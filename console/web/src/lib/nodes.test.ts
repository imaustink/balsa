import { describe, expect, it } from 'vitest'
import type { Node } from './api'
import { dedicatedBy, newestKernels, workloadNodes, nextRun, nodeUpdate, osLabel, readRun, setRun, summarizeUpdates, versionCmp } from './nodes'

const node = (o: Partial<Node> = {}): Node => ({
  name: 'n', roles: [], ready: true, unschedulable: false, arch: 'arm64', os: 'Ubuntu 24.04.5 LTS', kernel: '6.8.0-1068-raspi',
  kubelet: 'v1.34.1+k3s1', ip: '192.0.2.1', cpu: { capacity: 4000, used: 0 }, memory: { capacity: 1, used: 0 }, podCapacity: 110, created: '', ...o,
})

describe('nodes', () => {
  it('shortens OS names', () => {
    expect(osLabel('Ubuntu 24.04.5 LTS')).toBe('Ubuntu 24.04.5')
    expect(osLabel('Debian GNU/Linux 13 (trixie)')).toBe('Debian 13')
    expect(osLabel('Talos (v1.9.0)')).toBe('Talos')
  })

  it('leaves nodes tainted to keep pods off out of the totals', () => {
    const plain = node({ name: 'plain' })
    const cordoned = node({ name: 'cordoned', taints: [{ key: 'node.kubernetes.io/unschedulable', effect: 'NoSchedule' }] })
    const soft = node({ name: 'soft', taints: [{ key: 'gpu', effect: 'PreferNoSchedule' }] })
    const mac = node({ name: 'mac', taints: [{ key: 'skiff.kurpuis.com/managed', value: 'true', effect: 'NoSchedule' }] })
    const bastion = node({ name: 'bastion', taints: [{ key: 'bastion', effect: 'NoExecute' }] })
    expect(dedicatedBy(mac)).toBe('skiff.kurpuis.com/managed=true:NoSchedule')
    expect(dedicatedBy(cordoned)).toBeNull()
    expect(dedicatedBy(soft)).toBeNull()
    const w = workloadNodes([plain, cordoned, soft, mac, bastion])
    expect(w.counted.map(n => n.name)).toEqual(['plain', 'cordoned', 'soft'])
    expect(w.left.map(n => n.name)).toEqual(['mac', 'bastion'])
    // A cluster of nothing but tainted nodes still has totals.
    expect(workloadNodes([mac, bastion])).toEqual({ counted: [mac, bastion], left: [] })
  })

  it('compares versions by their numbers', () => {
    expect(versionCmp('6.8.0-1068-raspi', '6.8.0-1031-raspi')).toBe(1)
    expect(versionCmp('6.8.0', '6.8.0')).toBe(0)
    expect(versionCmp('6.8', '6.8.1')).toBe(-1)
  })

  it('says how up to date a node is, worst first', () => {
    expect(nodeUpdate(node()).tone).toBe('unknown')
    const cur = node({ upgrades: [{ plan: 'nodes-os', kind: 'os', state: 'current' }], rebootRequired: false })
    expect(nodeUpdate(cur)).toMatchObject({ tone: 'current', label: 'up to date', os: 'Ubuntu 24.04.5' })
    expect(nodeUpdate({ ...cur, upgrades: [{ plan: 'nodes-os', kind: 'os', state: 'pending' }] }).tone).toBe('pending')
    expect(nodeUpdate({ ...cur, rebootRequired: true, upgrades: [{ plan: 'nodes-os', kind: 'os', state: 'pending' }] }).tone).toBe('reboot')
    const applying = nodeUpdate({ ...cur, rebootRequired: true, upgrades: [{ plan: 'nodes-os', kind: 'os', version: 'noble', state: 'applying' }] })
    expect(applying.tone).toBe('applying')
    expect(applying.detail[0]).toBe('OS packages (noble): upgrading now (nodes-os)')
    // A kernel older than its peers' is behind, even if every Plan has run.
    const nodes = [cur, { ...cur, name: 'm', kernel: '6.8.0-1031-raspi' }, { ...cur, name: 'x', arch: 'amd64', kernel: '6.1.0' }]
    const newest = newestKernels(nodes)
    expect(nodeUpdate(nodes[1], newest)).toMatchObject({ tone: 'behind', behind: '6.8.0-1068-raspi' })
    expect(nodeUpdate(nodes[2], newest).tone).toBe('current') // amd64 is its own kind
  })

  it('sums the cluster up in a line', () => {
    const c = (name: string, o: Partial<Node> = {}) => node({ name, upgrades: [{ plan: 'nodes-os', kind: 'os', state: 'current' }], rebootRequired: false, ...o })
    expect(summarizeUpdates([c('a'), c('b')])).toMatchObject({ known: 2, current: 2, lines: [], tone: 'current' })
    const s = summarizeUpdates([c('a'), c('b', { rebootRequired: true }), c('c', { upgrades: [{ plan: 'nodes-os', kind: 'os', state: 'applying' }] }), node({ name: 'd' })])
    expect(s).toMatchObject({ known: 3, current: 1, tone: 'applying', first: 'c', lines: ['updating: c', 'reboot pending: b'] })
    expect(summarizeUpdates([node()]).known).toBe(0)
  })

  it('bumps nodesOs.run, keeping the file', () => {
    const now = new Date('2026-12-01T10:00:00Z')
    expect(nextRun(undefined, now)).toBe('2026-12-01.1')
    expect(nextRun('2026-12-01.3', now)).toBe('2026-12-01.4')
    expect(nextRun('2026-11-28.1', now)).toBe('2026-12-01.1')
    expect(nextRun('1', now)).toBe('2026-12-01.1')
    const file = '# overrides\nk3sUpgrade:\n  enabled: true  # yes\n\nnodesOs:\n  run: 2026-11-28.1\n  nodeSelector:\n    matchLabels: { a: b }\n'
    expect(readRun(file)).toBe('2026-11-28.1')
    const out = setRun(file, '2026-12-01.1')
    expect(out).toBe(file.replace('run: 2026-11-28.1', 'run: 2026-12-01.1'))
    expect(readRun(setRun('', '2026-12-01.1'))).toBe('2026-12-01.1')
    expect(readRun(setRun('k3sUpgrade:\n  enabled: true\n', 'x'))).toBe('x')
  })
})
