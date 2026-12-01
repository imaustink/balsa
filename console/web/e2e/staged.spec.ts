import type { APIRequestContext } from '@playwright/test'
import { afterMerge, expect, open, test, type Page } from './fixtures'

/** Stages a change through the API, as the pages do. */
async function propose(request: APIRequestContext, title: string, changes: { path: string; content?: string; delete?: boolean }[]) {
  const r = await request.post('/api/proposals', {
    headers: { 'X-Balsa-Console': '1', 'Content-Type': 'application/json' },
    data: { title, body: 'From the end-to-end tests.', changes },
  })
  expect(r.status(), await r.text()).toBe(201)
  return (await r.json()).number as number
}

const pr = (page: Page, title: string) => page.locator('.pr').filter({ hasText: title })

test('the demo starts with one pull request waiting for review', async ({ page }) => {
  await open(page, '#/staged')
  const p = pr(page, 'Add uptime-kuma')
  await expect(p).toContainText('#40')
  await expect(p).toContainText('checks: success')
  await expect(p).toContainText('apps/uptime.yaml (new)')
  await expect(p.getByTitle('Open on GitHub')).toHaveAttribute('href', 'https://github.com/example/homelab/pull/40')
})

test('diffs of every kind of file the console writes', async ({ page, request }) => {
  await propose(request, 'Every kind of file', [
    { path: 'apps/notes.yaml', content: 'name: notes\nimage: ghcr.io/example/notes:1.0.0\n' },
    { path: 'apps/whoami.yaml', delete: true },
    { path: 'router/forwards/portforward-minecraft-java.yaml', delete: true },
    { path: 'router/forwards/firewall-guest-to-printer.yaml', delete: true },
    { path: 'balsa/blocky/values.yaml', content: 'config:\n  customDNS:\n    mapping:\n      nas.home.arpa: 198.51.100.30\n' },
  ])
  await open(page, '#/staged')
  const p = pr(page, 'Every kind of file')
  await expect(p).toContainText('checks: pending')
  await expect(p.locator('.diff-head')).toHaveCount(5)
  await expect(p).toContainText('apps/notes.yaml (new)')
  await expect(p).toContainText('apps/whoami.yaml (deleted)')
  await expect(p).toContainText('portforward-minecraft-java.yaml (deleted)')
  await expect(p).toContainText('firewall-guest-to-printer.yaml (deleted)')
  // Against the files as they are: deletions and the DNS change show what goes.
  const dns = p.locator('.diff').filter({ hasText: 'balsa/blocky/values.yaml' })
  await expect(dns.locator('.diff-head')).not.toContainText('(new)')
  await expect(dns).toContainText('printer.home.arpa')
  await expect(p.locator('.diff').filter({ hasText: 'firewall-guest-to-printer' })).toContainText('kind: FirewallPolicy')
  await expect(page.locator('nav.rail .badge')).toHaveText('2')
})

test('the pull request merges itself and leaves the list', async ({ page, request }) => {
  await propose(request, 'Add notes', [{ path: 'apps/notes.yaml', content: 'name: notes\nimage: ghcr.io/example/notes:1.0.0\n' }])
  await open(page, '#/staged')
  await expect(pr(page, 'Add notes')).toContainText('checks: pending')
  await afterMerge(page)
  await expect(pr(page, 'Add notes')).toHaveCount(0)
  await expect(pr(page, 'Add uptime-kuma')).toBeVisible()
  await expect(page.locator('nav.rail .badge')).toHaveText('1')
})

test('the server refuses files outside what the console may write', async ({ request }) => {
  for (const path of ['balsa/cluster.yaml', 'router/forwards/030-port-forwards.yaml', 'apps/../balsa/cluster.yaml']) {
    const r = await request.post('/api/proposals', {
      headers: { 'X-Balsa-Console': '1', 'Content-Type': 'application/json' },
      data: { title: 'nope', changes: [{ path, content: 'x: 1\n' }] },
    })
    expect(r.status(), path).toBe(422)
  }
  const noHeader = await request.post('/api/proposals', { data: { title: 'nope', changes: [] } })
  expect(noHeader.status()).toBe(403)
})

test.describe('read-only', () => {
  test.use({ readOnly: true })
  test('the server refuses to stage', async ({ request }) => {
    const r = await request.post('/api/proposals', {
      headers: { 'X-Balsa-Console': '1', 'Content-Type': 'application/json' },
      data: { title: 'nope', changes: [{ path: 'apps/notes.yaml', content: 'name: notes\nimage: x:1\n' }] },
    })
    expect(r.status()).toBe(403)
  })
})
