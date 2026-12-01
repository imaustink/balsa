import { describe, expect, it } from 'vitest'
import { applyDNSEdits } from './dns'
import { diffLines, diffStats } from './diff'
import { setPolicyEnabled } from './firewall'
import { padsFlow, styleOf } from './yaml'

describe('padsFlow', () => {
  it.each([
    ['a: [ x ]\nb: { c: 1 }\n', true],
    ['a: [x]\nb: {c: 1}\n', false],
    ['a: [x]\nb: [ y ]\n', true], // a tie: the default
    ['a: 1\n', true], // none: the default
    ['a: []\nb: {}\n', true], // empty ones don't count
    ['a: [x]\nb: [y]\nc: [ z ]\n', false],
  ])('%j: %s', (text, want) => {
    expect(padsFlow(text)).toBe(want)
    expect(styleOf(text)).toEqual({ lineWidth: 0, flowCollectionPadding: want })
  })
})

// An edit changes its own line and nothing else: never the file's other
// flow collections.
const oneLine = (before: string, after: string) => diffStats(diffLines(before, after))

describe('setPolicyEnabled keeps the file’s flow style', () => {
  const policy = (pad: boolean) => {
    const l = pad ? '[ ' : '[', r = pad ? ' ]' : ']', lo = pad ? '{ ' : '{', ro = pad ? ' }' : '}'
    return `# Firewall policy, staged by balsa console.
apiVersion: unifi.imaustink.github.io/v1alpha1
kind: FirewallPolicy
metadata:
  name: guest-to-printer
  namespace: unifi
spec:
  controllerRef: ${lo}name: home${ro}
  action: ALLOW
  protocol: tcp
  source: ${lo}zone: Hotspot${ro}
  destination:
    zone: Internal
    ips: ${l}198.51.100.31${r}
    port: "631,9100"
  enabled: true
`
  }
  it.each([['tight', false], ['padded', true]])('%s: only the enabled line changes', (_, pad) => {
    const before = policy(pad)
    const after = setPolicyEnabled(before, false)
    expect(oneLine(before, after)).toEqual({ add: 1, del: 1 })
    expect(after).toBe(before.replace('enabled: true', 'enabled: false'))
    expect(setPolicyEnabled(after, true)).toBe(before)
  })
})

describe('applyDNSEdits keeps the file’s flow style', () => {
  const values = (pad: boolean) => {
    const l = pad ? '[ ' : '[', r = pad ? ' ]' : ']'
    return `config:
  upstreams:
    groups:
      default: ${l}tcp-tls:1.1.1.1:853, tcp-tls:9.9.9.9:853${r}
  customDNS:
    mapping:
      nas.lan: 192.0.2.30
resources:
  limits: ${pad ? '{ memory: 256Mi }' : '{memory: 256Mi}'}
`
  }
  it.each([['tight', false], ['padded', true]])('%s: only the record’s line changes', (_, pad) => {
    const before = values(pad)
    const added = applyDNSEdits(before, [{ kind: 'record', name: 'printer.lan', value: '192.0.2.31' }])
    expect(oneLine(before, added)).toEqual({ add: 1, del: 0 })
    const changed = applyDNSEdits(before, [{ kind: 'record', name: 'nas.lan', value: '192.0.2.40' }])
    expect(oneLine(before, changed)).toEqual({ add: 1, del: 1 })
  })
})
