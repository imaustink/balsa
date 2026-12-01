import { expect, open, test } from './fixtures'

test('the grid draws what the controllers talk to outside the cluster', async ({ page }) => {
  await open(page)
  await expect(page.locator('.provider-station')).toHaveCount(2)
  const cf = page.locator('[data-provider="cloudflare"]')
  await expect(cf).toContainText('CLOUDFLARE')
  await expect(cf).toContainText('DNS · external-dns')
  await expect(page.locator('.prov-link')).toHaveCount(3)
  await cf.locator('.provider-box').hover()
  await expect(page.locator('.tooltip')).toContainText('DNS records for example.com')
  await expect(page.locator('.prov-link.active')).toHaveCount(2)
})

test('a provider opens the list; Inspect goes to the controller, which says what it talks to', async ({ page }) => {
  await open(page)
  await page.locator('[data-provider="letsencrypt"] .provider-box').click()
  const panel = page.locator('.providers-panel')
  await expect(panel).toContainText('What the controllers talk to')
  await expect(panel.locator('.prov-sec')).toHaveCount(2)
  await panel.locator('.prov-sec[data-provider="letsencrypt"]').getByRole('button', { name: 'Inspect' }).click()
  await expect(panel).toHaveCount(0)
  const sec = page.locator('.inspector .insp-sec', { has: page.locator('h3', { hasText: /^Talks to/ }) })
  await expect(sec).toContainText("Let's Encrypt")
  await expect(sec).toContainText('Cloudflare')
})

test('the palette opens it too, and Esc closes it', async ({ page }) => {
  await open(page)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByPlaceholder('Jump to an app, a view, or an action…').fill('outside the cluster')
  await page.keyboard.press('Enter')
  await expect(page.locator('.providers-panel')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.providers-panel')).toHaveCount(0)
})
