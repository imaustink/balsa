import { expect, open, test } from './fixtures'

test('power cycle a Pi from its panel: its switch port, by the operator', async ({ page }) => {
  await open(page)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByPlaceholder('Jump to an app, a view, or an action…').fill('pi-02')
  await page.keyboard.press('Enter')
  const panel = page.locator('.node-panel')
  await expect(panel).toContainText('Rack switch port 2')
  await panel.getByRole('button', { name: 'Power cycle' }).click()
  await expect(panel.locator('.confirm-box')).toContainText('cycles PoE on Rack switch port 2')
  await panel.locator('.confirm-box').getByRole('button', { name: 'Power cycle' }).click()
  await expect(panel.locator('.ok-line')).toHaveText('port 2 on Rack switch is power cycling: pi-02 loses power and starts again')
  await expect(panel.locator('.insp-stats')).toContainText('not ready')
  await expect(panel.getByRole('button', { name: 'Power on' })).toBeVisible() // it's down now
  await expect(page.locator('.hud-events')).toContainText('ConsolePower-cycle')
})

test('the network: the internet link, a device restarted and upgraded, a port cycled', async ({ page }) => {
  await open(page)
  await page.locator('.rail').getByRole('link', { name: 'Network' }).click()
  await expect(page.locator('.wan-card')).toContainText('Example Fiber')
  const sw = page.locator('[data-device="switch-rack"]')
  await sw.getByRole('button', { name: /Rack switch/ }).click()
  await expect(sw.getByRole('heading', { name: 'Ports' })).toBeVisible()
  await expect(sw.locator('.net-node', { hasText: 'pi-01' })).toBeVisible()

  await sw.getByRole('button', { name: 'Upgrade firmware' }).click()
  await sw.locator('.confirm-box').getByRole('button', { name: 'Upgrade firmware' }).click()
  await expect(sw.locator('.ok-line')).toHaveText('Rack switch is upgrading to 7.2.123.16565')
  // The demo's operator gets to it in a moment.
  await expect(sw.locator('.net-req', { hasText: 'Firmware upgrade' })).toContainText('succeeded', { timeout: 10_000 })
  await expect(sw.locator('.net-dev-head')).toContainText('upgrading')

  await sw.locator('.net-port', { hasText: 'pi-03' }).getByRole('button', { name: 'Power cycle' }).click()
  await sw.locator('.confirm-box').getByRole('button', { name: 'Power cycle' }).click()
  await expect(sw.locator('.ok-line')).toHaveText('port 3 on Rack switch is power cycling')

  const ap = page.locator('[data-device="ap-hallway"]')
  await ap.getByRole('button', { name: /Hallway AP/ }).click()
  await ap.getByRole('button', { name: 'Restart' }).click()
  await ap.locator('.confirm-box').getByRole('button', { name: 'Restart' }).click()
  await expect(ap.locator('.ok-line')).toHaveText('Hallway AP is restarting')
})

test('a device from ⌘K opens on the network page', async ({ page }) => {
  await open(page)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByPlaceholder('Jump to an app, a view, or an action…').fill('Hallway AP')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-device="ap-hallway"]').getByRole('heading', { name: /Wireless clients/ })).toBeVisible()
})

test('a site that is down shows on the grid and in the trace', async ({ page }) => {
  await open(page)
  await expect(page.locator('.site.down')).toHaveCount(1)
  await expect(page.locator('.site.down .site-text')).toHaveText('alertmanager')
  await page.getByRole('tab', { name: 'trace' }).click()
  await expect(page.locator('.way', { hasText: 'alertmanager.example.com' }).locator('.site-check.t-bad')).toHaveCount(1)
})
