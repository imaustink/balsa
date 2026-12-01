import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import type { Answer } from '../lib/api'
import { readBlocky } from '../lib/dns'
import { demoRepo, demoSnap, fakeAPI } from '../test/api'
import { DNS } from './DNS'

afterEach(() => vi.unstubAllGlobals())

// What Blocky and the internet answer, in the demo: records are live, the
// cluster's public sites hairpin, LAN-only ones are published privately.
function answers(names: string[]): Answer[] {
  return names.map(name => {
    if (name === 'nas.home.arpa') return { name, lan: { addrs: ['198.51.100.30'] }, public: { nx: true } }
    if (name === 'printer.home.arpa') return { name, lan: { addrs: ['198.51.100.99'] }, public: { nx: true } } // not live yet
    if (name === 'grafana.example.com') return { name, lan: { addrs: ['192.0.2.200'] }, public: { addrs: ['198.18.0.77'] } }
    if (name === 'vault.example.com') return { name, lan: { addrs: ['10.0.0.200'] }, public: { addrs: ['10.0.0.200'] } } // check-public: ok (a LAN-only name published with a private address)
    if (name === 'argocd.example.com') return { name, lan: { addrs: ['198.18.0.77'] }, public: { addrs: ['198.18.0.77'] } }
    if (name === 'pocket-id.example.com') return { name, lan: { nx: true }, public: { addrs: ['198.18.0.77'] } }
    return { name, lan: { error: 'timeout' } }
  })
}

const settle = () => act(async () => {})
async function show(o: { snap?: ReturnType<typeof demoSnap>; repo?: ReturnType<typeof demoRepo> | null } = {}) {
  const api = fakeAPI({ dns: answers })
  const onStaged = vi.fn()
  render(<DNS snap={o.snap ?? demoSnap()} repo={o.repo === undefined ? demoRepo() : o.repo} onStaged={onStaged} />)
  await settle()
  return { api, onStaged, user: userEvent.setup() }
}
const row = (name: string) => screen.getAllByText((_, el) => !!el?.classList.contains('name') && el.textContent!.startsWith(name))[0].closest('.dt-row') as HTMLElement
const button = (name: RegExp | string) => screen.getByRole('button', { name })
const stage = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(button(/^Stage \d* ?changes?$/))
  await user.click(button(/Open pull request/))
  await settle()
}

describe('DNS', () => {
  it('heads with Blocky’s address and file; lists records with their live state', async () => {
    await show()
    expect(screen.getByText('DNS · BLOCKY · 192.0.2.207:53 · balsa/blocky/values.yaml')).toBeInTheDocument()
    expect(within(row('nas.home.arpa')).getByText('live')).toBeInTheDocument()
    expect(within(row('printer.home.arpa')).getByText('not live')).toBeInTheDocument()
    const g = document.querySelectorAll('.dns-records .dt-row')
    expect([...g].map(r => r.querySelector('.name')!.textContent!.replace(/split|LAN only/, ''))).toEqual(['nas.home.arpa', 'printer.home.arpa', 'grafana.example.com'])
    expect(within(g[0] as HTMLElement).getByText('LAN only')).toBeInTheDocument()
    expect(within(g[2] as HTMLElement).getByText('split')).toBeInTheDocument()
    expect(screen.getByText('blocky.blocky-system.svc:53 · internet: 1.1.1.1:53')).toBeInTheDocument()
    expect(screen.getByText("balsa's defaults: Cloudflare and Quad9, over DNS-over-TLS")).toBeInTheDocument()
    expect(screen.getByText('off: no lists')).toBeInTheDocument()
    expect(button(/^Stage/)).toBeDisabled()
  })

  it('split horizon: what each site gets, and notes', async () => {
    await show()
    const split = document.querySelector('.dns-split') as HTMLElement
    const r = (h: string) => within(split).getByText(h).closest('.dt-row') as HTMLElement
    expect(within(r('grafana.example.com')).getByText('split')).toBeInTheDocument()
    expect(within(r('grafana.example.com')).getByText(/local record/)).toBeInTheDocument()
    expect(within(r('vault.example.com')).getByText('public record')).toBeInTheDocument()
    expect(within(r('argocd.example.com')).getByText('hairpin')).toBeInTheDocument()
    expect(within(r('pocket-id.example.com')).getByText('no answer')).toBeInTheDocument()
    expect(within(r('grafana.example.com')).queryByText('answer on the LAN')).toBeNull()
  })

  it('answer a site on the LAN: a pending edit, then one pull request', async () => {
    const { user, api, onStaged } = await show()
    const split = document.querySelector('.dns-split') as HTMLElement
    const argo = within(split).getByText('argocd.example.com').closest('.dt-row') as HTMLElement
    await user.click(within(argo).getByText('answer on the LAN'))
    expect(within(argo).getByText(/→ 192.0.2.200/)).toBeInTheDocument()
    expect(within(row('argocd.example.com')).getByText('new')).toBeInTheDocument()
    expect(button('Stage 1 change')).toBeEnabled()
    await stage(user)
    const p = api.proposed[0]
    expect(p.title).toBe('DNS: argocd.example.com → 192.0.2.200')
    expect(p.body).toContain('- add **argocd.example.com** → 192.0.2.200')
    expect(p.changes).toHaveLength(1)
    expect(p.changes[0].path).toBe('balsa/blocky/values.yaml')
    expect(parse(p.changes[0].content!).config.customDNS.mapping['argocd.example.com']).toBe('192.0.2.200')
    expect(p.changes[0].content).toContain('# Our own names.') // comments kept
    await screen.findByText(/is staged/, undefined, { timeout: 3000 })
    expect(onStaged).toHaveBeenCalled()
  })

  it('add, change and remove records; discard', async () => {
    const { user, api } = await show()
    await user.click(button('Record'))
    const name = screen.getByPlaceholderText(/nas.home.arpa/)
    const value = screen.getByPlaceholderText('192.0.2.30')
    expect(value).toHaveValue('192.0.2.200') // the ingress, to start
    await user.type(name, 'Bad Name')
    expect(screen.getByText(/lowercase letters, digits, dashes and dots/)).toBeInTheDocument()
    await user.clear(name)
    await user.type(name, 'grafana.example.com')
    expect(screen.getByText(/there's a record for it already/)).toBeInTheDocument()
    await user.clear(name)
    await user.type(name, 'Wiki.Home.Arpa.')
    await user.click(screen.getByRole('button', { name: /blocky-system\/blocky-lb/ }))
    expect(value).toHaveValue('192.0.2.207')
    await user.clear(value)
    await user.type(value, 'CNAME(nas.home.arpa), 192.0.2.1')
    expect(screen.getByText(/A CNAME stands alone/)).toBeInTheDocument()
    expect(button('Add')).toBeDisabled()
    await user.clear(value)
    await user.type(value, 'CNAME(nas.home.arpa)')
    await user.click(button('Add'))
    expect(within(row('wiki.home.arpa')).getByText('new')).toBeInTheDocument()

    // change nas, remove printer, then keep printer after all, and remove it again
    await user.click(within(row('nas.home.arpa')).getByTitle('Edit'))
    const v2 = screen.getByDisplayValue('198.51.100.30')
    await user.clear(v2)
    await user.type(v2, '198.51.100.40 , 2001:db8::40')
    await user.click(button('Change'))
    expect(within(row('nas.home.arpa')).getByText('changed')).toBeInTheDocument()
    await user.click(within(row('printer.home.arpa')).getByTitle('Remove'))
    expect(row('printer.home.arpa')).toHaveClass('gone')
    await user.click(within(row('printer.home.arpa')).getByTitle('Keep it'))
    expect(row('printer.home.arpa')).not.toHaveClass('gone')
    await user.click(within(row('printer.home.arpa')).getByTitle('Remove'))
    expect(button('Stage 3 changes')).toBeEnabled()

    await stage(user)
    const p = api.proposed[0]
    expect(p.title).toBe('DNS: 3 records')
    const v = readBlocky(p.changes[0].content)
    expect(v.records.map(r => [r.name, r.value])).toEqual([
      ['nas.home.arpa', '198.51.100.40,2001:db8::40'], ['wiki.home.arpa', 'CNAME(nas.home.arpa)'], ['grafana.example.com', '192.0.2.200'],
    ])
    expect(p.body).toContain('- **nas.home.arpa**: 198.51.100.30 → 198.51.100.40,2001:db8::40')
    expect(p.body).toContain('- remove **printer.home.arpa** (was 198.51.100.31)')
  })

  it('renaming a record moves it; changing it back is no edit; discard drops all', async () => {
    const { user } = await show()
    await user.click(within(row('printer.home.arpa')).getByTitle('Edit'))
    const n = screen.getByDisplayValue('printer.home.arpa')
    await user.clear(n)
    await user.type(n, 'lp.home.arpa')
    await user.click(button('Change'))
    expect(row('printer.home.arpa')).toHaveClass('gone')
    expect(button('Stage 2 changes')).toBeEnabled()
    await user.click(within(row('nas.home.arpa')).getByTitle('Edit'))
    await user.click(button('Change')) // the same value: nothing new
    expect(button('Stage 2 changes')).toBeEnabled()
    await user.click(button('Discard'))
    expect(button(/^Stage/)).toBeDisabled()
    expect(screen.queryByText('lp.home.arpa')).toBeNull()
  })

  it('conditional forwarding: add, edit, remove, keep', async () => {
    const { user, api } = await show()
    const cond = () => document.querySelector('.dns-cond') as HTMLElement
    await user.click(button('Rule'))
    await user.type(screen.getByPlaceholderText(/lan, 1.168/), 'iot.lan')
    await user.type(screen.getByPlaceholderText('192.0.2.1'), 'bad server!')
    expect(screen.getByText(/not a resolver address/)).toBeInTheDocument()
    await user.clear(screen.getByPlaceholderText('192.0.2.1'))
    await user.type(screen.getByPlaceholderText('192.0.2.1'), '203.0.113.1')
    await user.click(button('Add'))
    const lan = () => within(cond()).getByText('lan').closest('.dt-row') as HTMLElement
    await user.click(within(lan()).getByTitle('Edit'))
    const s = screen.getByDisplayValue('198.51.100.1')
    await user.clear(s)
    await user.type(s, '198.51.100.2')
    await user.click(button('Change'))
    expect(lan()).toHaveClass('edited')
    const rev = () => within(cond()).getByText('100.51.198.in-addr.arpa').closest('.dt-row') as HTMLElement
    await user.click(within(rev()).getByTitle('Remove'))
    await user.click(within(rev()).getByTitle('Keep it'))
    await user.click(within(rev()).getByTitle('Remove'))
    await stage(user)
    const p = api.proposed[0]
    expect(p.title).toBe('DNS: 3 forwarding rules')
    expect(readBlocky(p.changes[0].content).conditional).toEqual([{ domain: 'lan', servers: '198.51.100.2' }, { domain: 'iot.lan', servers: '203.0.113.1' }])
    expect(p.body).toContain('- forward **iot.lan** to 203.0.113.1')
    expect(p.body).toContain('- stop forwarding **100.51.198.in-addr.arpa**')
  })

  it('a record and a rule together: the title says both', async () => {
    const { user, api } = await show()
    const split = document.querySelector('.dns-split') as HTMLElement
    await user.click(within(within(split).getByText('argocd.example.com').closest('.dt-row') as HTMLElement).getByText('answer on the LAN'))
    await user.click(within(within(document.querySelector('.dns-cond') as HTMLElement).getByText('lan').closest('.dt-row') as HTMLElement).getByTitle('Remove'))
    await stage(user)
    expect(api.proposed[0].title).toBe('DNS: 1 record, 1 forwarding rule')
  })

  it('cancel closes the forms', async () => {
    const { user } = await show()
    await user.click(button('Record'))
    await user.click(button('Cancel'))
    expect(screen.queryByPlaceholderText(/nas.home.arpa/)).toBeNull()
    await user.click(button('Rule'))
    await user.click(button('Cancel'))
    expect(screen.queryByPlaceholderText(/lan, 1.168/)).toBeNull()
  })

  it('pull requests waiting to merge, with their record changes', async () => {
    const repo = demoRepo({ proposals: [
      { number: 50, title: 'DNS: wiki', url: 'https://x/50', branch: 'b', created: '', changes: [{ path: 'balsa/blocky/values.yaml', content: 'config:\n  customDNS:\n    mapping:\n      wiki.lan: 192.0.2.9\n' }] },
      { number: 51, title: 'Upstreams', url: 'https://x/51', branch: 'b', created: '', changes: [{ path: 'balsa/blocky/values.yaml', content: demoRepo().dns!.content }] },
    ] })
    await show({ repo })
    const staged = document.querySelector('.dns-staged') as HTMLElement
    expect(within(staged).getByRole('link', { name: '#50' })).toHaveAttribute('href', 'https://x/50')
    expect(within(staged).getByText(/wiki.lan → 192.0.2.9/)).toBeInTheDocument()
    expect(within(staged).getByText(/grafana.example.com removed/)).toBeInTheDocument()
    expect(within(staged).getByText('other settings')).toBeInTheDocument()
  })

  it('upstreams and blocking from the file', async () => {
    const repo = demoRepo()
    repo.dns!.content = 'config:\n  upstreams:\n    groups:\n      default: [9.9.9.9]\n  blocking:\n    denylists:\n      ads: [https://x]\n    clientGroupsBlock:\n      default: [ads]\n'
    await show({ repo })
    expect(screen.getByText('9.9.9.9')).toBeInTheDocument()
    expect(screen.getByText('ads · for default')).toBeInTheDocument()
    expect(screen.getByText('No local records yet.')).toBeInTheDocument()
    expect(screen.getByText('Nothing forwarded: every name goes to the upstreams.')).toBeInTheDocument()
  })

  it('without a DNS file: why; read-only: no editing; errors shown', async () => {
    const s = demoSnap()
    s.cluster.repo.dnsFile = undefined
    s.services = (s.services ?? []).filter(x => x.name !== 'blocky-lb')
    await show({ snap: s, repo: demoRepo({ error: 'rate limited' }) })
    expect(screen.getByText(/needs Blocky's values file/)).toBeInTheDocument()
    expect(screen.getByText('Config repo: rate limited')).toBeInTheDocument()
    expect(screen.getByText('DNS · BLOCKY')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull()
  })
  it('read-only says why', async () => {
    const s = demoSnap()
    s.cluster.repo.writable = false
    s.cluster.repo.readOnly = 'only members of admins can stage changes'
    await show({ snap: s })
    expect(screen.getByText('Read-only: only members of admins can stage changes.')).toBeInTheDocument()
    expect(screen.queryByText('answer on the LAN')).toBeNull()
  })
  it('a file that isn’t YAML, and a resolver that fails', async () => {
    const repo = demoRepo()
    repo.dns!.content = 'config: [oops\n'
    const api = fakeAPI()
    api.fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/dns')) return { ok: false, status: 404, statusText: '', json: async () => ({ error: 'no DNS server to ask' }) }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    render(<DNS snap={demoSnap()} repo={repo} onStaged={vi.fn()} />)
    await settle()
    expect(screen.getByText(/balsa\/blocky\/values.yaml: /)).toBeInTheDocument()
    expect(screen.getByText('Live answers: no DNS server to ask')).toBeInTheDocument()
  })
})
