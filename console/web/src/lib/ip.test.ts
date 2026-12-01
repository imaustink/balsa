import { describe, expect, it } from 'vitest'
import { lb, pool, service } from '../test/fixtures'
import { isIPv4, poolAddresses, poolOf, usedAddresses } from './ip'

describe('poolAddresses', () => {
  it.each([
    ['a range', ['192.0.2.10-192.0.2.12'], ['192.0.2.10', '192.0.2.11', '192.0.2.12']],
    ['a /30, without network and broadcast', ['192.0.2.0/30'], ['192.0.2.1', '192.0.2.2']],
    ['a /30 from a host address', ['192.0.2.2/30'], ['192.0.2.1', '192.0.2.2']],
    ['a /31: both', ['192.0.2.4/31'], ['192.0.2.4', '192.0.2.5']],
    ['a /32', ['192.0.2.7/32'], ['192.0.2.7']],
    ['a single address', ['192.0.2.9'], ['192.0.2.9']],
    ['across an octet', ['192.0.2.255-192.0.3.1'], ['192.0.2.255', '192.0.3.0', '192.0.3.1']],
    ['several entries, in order', ['192.0.2.9', '192.0.2.1-192.0.2.2'], ['192.0.2.9', '192.0.2.1', '192.0.2.2']],
    ['junk is skipped', ['nope', '192.0.2.300', '192.0.2.0/33', '192.0.2.5-x', '192.0.2.1'], ['192.0.2.1']],
    ['a backwards range is empty', ['192.0.2.5-192.0.2.1'], []],
  ])('%s', (_, addresses, want) => {
    expect(poolAddresses(pool(addresses))).toEqual(want)
  })

  it('caps the list', () => {
    expect(poolAddresses(pool(['10.0.0.0/8']), 5)).toHaveLength(5) // check-public: ok (a big CIDR to test the cap)
    expect(poolAddresses(pool(['10.0.0.0/16']))).toHaveLength(512) // check-public: ok (a big CIDR to test the cap)
    expect(poolAddresses(pool(['192.0.2.0-192.0.2.255', '198.51.100.1']), 3)).toEqual(['192.0.2.0', '192.0.2.1', '192.0.2.2'])
  })
})

describe('usedAddresses', () => {
  it('maps LoadBalancer addresses and requested ones to their Service', () => {
    const used = usedAddresses([
      lb('a', 'one', '192.0.2.1'),
      service({ namespace: 'b', name: 'two', type: 'LoadBalancer', requested: '192.0.2.2, 192.0.2.3' }),
      service({ namespace: 'c', name: 'internal', type: 'ClusterIP', addresses: ['192.0.2.9'] }),
    ])
    expect([...used]).toEqual([['192.0.2.1', 'a/one'], ['192.0.2.2', 'b/two'], ['192.0.2.3', 'b/two']])
  })
})

describe('poolOf', () => {
  const pools = [pool(['192.0.2.0/28'], 'small'), pool(['192.0.2.100-192.0.2.110'], 'big')]
  it.each([['192.0.2.5', 'small'], ['192.0.2.105', 'big'], ['192.0.2.50', undefined]])('%s is in %s', (ip, want) => {
    expect(poolOf(pools, ip)?.name).toBe(want)
  })
})

describe('isIPv4', () => {
  it.each([
    ['192.0.2.1', true], ['0.0.0.0', true], ['255.255.255.255', true], [' 192.0.2.1 ', true],
    ['256.0.0.1', false], ['192.0.2', false], ['192.0.2.1.1', false], ['a.b.c.d', false], ['', false], ['1.2.3.-1', false], ['1.2.3.4.5', false], ['1.2.3.1.5', false],
  ])('%j: %s', (s, want) => expect(isIPv4(s)).toBe(want))
})
