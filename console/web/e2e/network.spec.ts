import { expect, open, stagePR, test } from './fixtures'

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

test('the network: the internet link, a device restarted, a port cycled', async ({ page }) => {
  await open(page)
  await page.locator('.rail').getByRole('link', { name: 'Network' }).click()
  await expect(page.locator('.wan-card')).toContainText('Example Fiber')
  const sw = page.locator('[data-device="switch-rack"]')
  await sw.getByRole('button', { name: /Rack switch/ }).click()
  await expect(sw.getByRole('heading', { name: 'Ports' })).toBeVisible()
  await expect(sw.locator('.net-node', { hasText: 'pi-01' })).toBeVisible()

  await sw.locator('.net-port', { hasText: 'pi-03' }).getByRole('button', { name: 'Power cycle' }).click()
  await sw.locator('.confirm-box').getByRole('button', { name: 'Power cycle' }).click()
  await expect(sw.locator('.ok-line')).toHaveText('port 3 on Rack switch is power cycling')

  const ap = page.locator('[data-device="ap-hallway"]')
  await ap.getByRole('button', { name: /Hallway AP/ }).click()
  await ap.getByRole('button', { name: 'Restart' }).click()
  await ap.locator('.confirm-box').getByRole('button', { name: 'Restart' }).click()
  await expect(ap.locator('.ok-line')).toHaveText('Hallway AP is restarting')
})

test('firmware through git: the update is a pull request; once merged, the operator upgrades the switch', async ({ page }) => {
  test.setTimeout(60_000)
  await open(page)
  await page.locator('.rail').getByRole('link', { name: 'Network' }).click()
  const sw = page.locator('[data-device="switch-rack"]')
  const fw = sw.locator('.net-fw-line')
  await expect(fw).toContainText('Firmware 7.2.123.16565 is available')
  await expect(sw.getByRole('button', { name: 'Upgrade now' })).toHaveCount(0) // it's in git
  await fw.getByRole('button', { name: 'Update' }).click()
  const modal = page.locator('.modal')
  await expect(modal.locator('input')).toHaveValue('Update Rack switch firmware to 7.2.123.16565')
  await expect(modal).toContainText('network/devices/devices.yaml')
  await expect(modal).toContainText('version: "7.2.123.16565"')
  await stagePR(page)
  await expect(fw).toContainText('is waiting to merge')
  await expect(fw.getByRole('button', { name: 'Update' })).toHaveCount(0)
  // The demo merges it in 1.5 seconds; Argo CD and the operator take it from there.
  await expect(fw).toContainText('Firmware in git: 7.2.123.16565', { timeout: 15_000 })
  await expect(sw.locator('.net-dev-head')).toContainText('upgrading')
  await expect(fw).toContainText('running 7.2.123.16565', { timeout: 40_000 })
  await expect(sw.locator('.net-fw .mono')).toHaveText('7.2.123.16565')
  await expect(sw.locator('.net-req', { hasText: 'Firmware update (git)' })).toContainText('succeeded')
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

test('hovering a public DNS record lights its way in: the gate, the site, its Service', async ({ page }) => {
  await open(page)
  const rec = page.locator('[data-record="argocd.example.com"]')
  await expect(page.locator('.rec')).toHaveCount(12)
  await rec.hover()
  await expect(page.locator('.site.on .site-text')).toHaveText('argocd')
  await expect(page.locator('.svc.on')).toHaveAttribute('data-svc', 'argocd/argocd-server')
  await expect(page.locator('.rec.on')).toHaveCount(2) // argocd, and lab it points to
  await expect(page.locator('.tooltip')).toContainText('lab.example.com, then the router')
  await expect(page.locator('.net-boundary')).toContainText('Servers · VLAN 4 · Servers zone')
  await page.getByRole('tab', { name: 'trace' }).click()
  await expect(page.locator('.way-hop', { hasText: 'argocd.example.com' }).locator('.way.rec')).toHaveText('dnslab')
})
