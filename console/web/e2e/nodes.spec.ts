import { expect, open, test, type Page } from './fixtures'

async function openNode(page: Page, name: string) {
  await open(page)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByPlaceholder('Jump to an app, a view, or an action…').fill(name)
  await page.keyboard.press('Enter')
  const panel = page.locator('.node-panel')
  await expect(panel.getByRole('heading', { name })).toBeVisible()
  return panel
}

test('a node: what it runs, whether it is up to date, and its update light on the grid', async ({ page }) => {
  const panel = await openNode(page, 'nuc-01')
  await expect(panel.locator('.upd-chip')).toHaveText('update queued')
  await expect(panel).toContainText('Debian GNU/Linux 13 (trixie)')
  await expect(page.locator('.update-led.t-pending')).toHaveCount(1)
  await expect(page.locator('.update-led.t-reboot')).toHaveCount(1) // pi-02
  await expect(page.locator('.updates-line')).toContainText('reboot pending: pi-02')
})

test('update one node now: it upgrades straight away', async ({ page }) => {
  const panel = await openNode(page, 'nuc-01')
  await panel.getByRole('button', { name: 'Update now' }).click()
  await panel.locator('.confirm-box').getByRole('button', { name: 'Update now' }).click()
  await expect(panel.locator('.ok-line')).toHaveText('nodes-os queued on nuc-01')
  await expect(panel.locator('.upd-chip')).toHaveText('updating')
  await expect(page.locator('.update-title', { hasText: 'UPDATING' })).toBeVisible()
})

test('cordon and reboot, asked first; events say who', async ({ page }) => {
  const panel = await openNode(page, 'pi-01')
  await panel.getByRole('button', { name: 'Cordon' }).click()
  await expect(panel.locator('.confirm-box')).toContainText('Stop scheduling new pods on pi-01')
  await panel.locator('.confirm-box').getByRole('button', { name: 'Cordon' }).click()
  await expect(panel.locator('.insp-stats')).toContainText('cordoned')
  await expect(panel.getByRole('button', { name: 'Uncordon' })).toBeVisible()
  await panel.getByRole('button', { name: 'Reboot' }).click()
  await expect(panel.locator('.confirm-box')).toContainText('It isn\'t drained')
  await panel.locator('.confirm-box').getByRole('button', { name: 'Reboot' }).click()
  await expect(panel.locator('.insp-stats')).toContainText('not ready')
  await expect(page.locator('.hud-events')).toContainText('ConsoleReboot')
})

test('roll an OS upgrade across the nodes: a pull request, then node by node', async ({ page }) => {
  const panel = await openNode(page, 'pi-01')
  await panel.getByRole('button', { name: /Roll an OS upgrade across all/ }).click()
  const modal = page.locator('.modal')
  await expect(modal).toContainText('nodesOs.run')
  await modal.getByRole('button', { name: /Open pull request/ }).click()
  await expect(modal).toContainText('is staged')
  await modal.getByRole('button', { name: 'Close' }).click()
  // The demo merges it in 1.5 seconds; then the first node upgrades.
  await expect(panel.locator('.roll .dim').first()).toContainText('upgrading now', { timeout: 15_000 })
})

test('the rack and the trace: the same cluster as lists', async ({ page }) => {
  await open(page)
  await page.getByRole('tab', { name: 'rack' }).click()
  await expect(page.locator('.ru')).toHaveCount(7)
  await expect(page.locator('.ru.cordoned')).toContainText('pi-04')
  await page.locator('.ru', { hasText: 'nuc-01' }).locator('.bezel').click()
  await expect(page.locator('.node-panel').getByRole('heading', { name: 'nuc-01' })).toBeVisible()
  await page.getByRole('tab', { name: 'trace' }).click()
  await expect(page.locator('.flow', { hasText: 'minecraft' }).first()).toContainText('192.0.2.')
  await page.reload()
  await expect(page.locator('.flows')).toBeVisible() // remembered
})

test('from away: the router\'s ways in, a tunnel each from the router, and who is on them', async ({ page }) => {
  await open(page)
  await expect(page.locator('.vpn-plate')).toContainText('FROM AWAY')
  await expect(page.locator('.vpn-plate')).toContainText('2 ways in · 3 connected')
  for (const k of ['teleport/Teleport', 'wireguard/WireGuard'])
    await expect(page.locator(`.vpn-tunnel[data-lane="${k}"]`)).toHaveClass(/t-up/)
  await expect(page.locator('.scene-motion .vpn-dots')).toHaveCount(2)
  // the Mac stands in WireGuard's lane as its node; the phone and the travel router as clients
  await expect(page.locator('.remote-client')).toHaveCount(2)
  await page.locator('.remote-client[data-ip="100.64.1.6"]').hover({ force: true })
  const tip = page.locator('.tooltip')
  await expect(tip).toContainText('travel-router')
  await expect(tip).toContainText('connected from away through Teleport')
  await page.locator('.vpn-tunnel[data-lane="wireguard/WireGuard"] .vpn-lock').hover({ force: true })
  await expect(tip).toContainText('mac-01 (node)')
  await expect(tip).toContainText('from MacWireGuard mac-system/mac-01')
})

test('at home off the cluster\'s network: a Mac the router sees on the Wi-Fi stands on that network\'s plate, not away', async ({ page }) => {
  await open(page)
  const home = page.locator('.home-net[data-network="Default"]')
  await expect(home).toContainText('DEFAULT')
  await expect(home).toContainText('198.51.100.0/24 · 1 node here')
  await expect(home).toContainText('mac-02 · Hallway AP, Wi-Fi home · WireGuard up too')
  // its tunnel is up, but it isn't in WireGuard's lane
  await expect(page.locator('.vpn-plate')).toContainText('2 ways in · 3 connected')
})
