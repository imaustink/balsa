import { afterMerge, expect, open, prompt, stagePR, test } from './fixtures'

test.describe('grid', () => {
  test('draws the cluster: nodes, the router and the HUD', async ({ page }) => {
    await open(page)
    await expect(page.locator('.scene svg').first()).toBeVisible()
    await expect(page.locator('.router-box')).toBeVisible()
    await expect(page.locator('.cluster-sub').first()).toContainText('7 nodes') // with a Mac away, in through WireGuard, and one at home on the Wi-Fi
    await expect(page.locator('.tenant-row', { hasText: 'whoami' })).toBeVisible()
  })

  test('a tenant in the HUD opens its inspector, and Escape closes it', async ({ page }) => {
    await open(page)
    await page.locator('.tenant-row', { hasText: 'reader' }).click()
    const insp = page.locator('aside.inspector')
    await expect(insp.getByRole('heading', { level: 2 })).toContainText('reader')
    await page.keyboard.press('Escape')
    await expect(insp).toHaveCount(0)
  })

  test('the router opens its panel', async ({ page }) => {
    await open(page)
    // The scene pans and zooms to fit; the click itself is what's tested.
    await page.locator('.router-box').dispatchEvent('click')
    await expect(page.locator('.router-panel')).toBeVisible()
    await expect(page.locator('.router-panel h2')).toHaveText('gateway')
  })

  test('the staged chip goes to the staged page', async ({ page }) => {
    await open(page)
    await page.locator('.staged-chip').click()
    await expect(page).toHaveURL(/#\/staged$/)
  })
})

test.describe('apps', () => {
  test('lists every namespace with its Argo CD state', async ({ page }) => {
    await open(page, '#/apps')
    for (const n of ['whoami', 'reader', 'dashboard', 'minecraft', 'argocd', 'monitoring']) {
      await expect(page.locator('.at-row', { hasText: n }).first()).toBeVisible()
    }
    await expect(page.locator('.at-row', { hasText: 'whoami' }).first()).toContainText('Synced')
  })

  test('filters by name and by host', async ({ page }) => {
    await open(page, '#/apps')
    const filter = page.getByPlaceholder('Filter by name or host')
    await filter.fill('mine')
    await expect(page.locator('.at-row')).toHaveCount(1)
    await expect(page.locator('.at-row')).toContainText('minecraft')
    await filter.fill('whoami.example.com')
    await expect(page.locator('.at-row')).toHaveCount(1)
    await filter.fill('no-such-thing')
    await expect(page.getByText('Nothing matches.')).toBeVisible()
  })

  test('the tenant and platform segments split the list', async ({ page }) => {
    await open(page, '#/apps')
    await page.getByRole('button', { name: 'tenants' }).click()
    await expect(page.locator('.at-row', { hasText: 'minecraft' })).toHaveCount(1)
    await expect(page.locator('.at-row', { hasText: 'argocd' })).toHaveCount(0)
    await page.getByRole('button', { name: 'platform' }).click()
    await expect(page.locator('.at-row', { hasText: 'argocd' }).first()).toBeVisible()
    await expect(page.locator('.at-row', { hasText: 'minecraft' })).toHaveCount(0)
  })

  test('a row opens the inspector with its details', async ({ page }) => {
    await open(page, '#/apps')
    await page.locator('.at-row', { hasText: 'minecraft' }).click()
    const insp = page.locator('aside.inspector')
    await expect(insp.locator('.eyebrow')).toContainText('Tenant app · ns/minecraft')
    for (const h of ['Applications', 'Pods', 'Storage', 'Services']) await expect(insp.getByRole('heading', { name: new RegExp(`^${h}`) })).toBeVisible()
    await expect(insp).toContainText('192.0.2.210')
    await expect(insp).toContainText('apps/minecraft.yaml')
  })

  test('a platform component points at the cluster config', async ({ page }) => {
    await open(page, '#/apps')
    await page.locator('.at-row', { hasText: 'monitoring' }).first().click()
    await expect(page.locator('aside.inspector')).toContainText('components.monitoring')
    await expect(page.locator('aside.inspector').getByRole('button', { name: /Reconfigure/ })).toHaveCount(0)
  })

  test('an app with its own chart can\'t be reconfigured here', async ({ page }) => {
    await open(page, '#/apps')
    await page.locator('.at-row', { hasText: 'podinfo' }).click()
    const insp = page.locator('aside.inspector')
    await expect(insp).toContainText('brings its own chart')
    await expect(insp.getByRole('button', { name: /Reconfigure/ })).toBeDisabled()
  })

  test('Reconfigure goes to the forge on the app', async ({ page }) => {
    await open(page, '#/apps')
    await page.locator('.at-row', { hasText: 'whoami' }).click()
    await page.locator('aside.inspector').getByRole('button', { name: /Reconfigure/ }).click()
    await expect(page).toHaveURL(/#\/forge\/whoami$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Edit whoami')
  })

  test('Expose a port opens a new port on the app', async ({ page }) => {
    await open(page, '#/apps')
    await page.locator('.at-row', { hasText: 'whoami' }).click()
    await page.locator('aside.inspector').getByRole('button', { name: /Expose a port/ }).click()
    await expect(page).toHaveURL(/#\/forge\/whoami\?s=ports$/)
    await expect(prompt(page)).toContainText('New port')
  })

  test('decommissioning stages the removal, and the app goes once merged', async ({ page }) => {
    await open(page, '#/apps')
    await page.locator('.at-row', { hasText: 'whoami' }).click()
    await page.locator('aside.inspector').getByRole('button', { name: /Decommission/ }).click()
    const modal = page.locator('.modal')
    await expect(modal.getByText('Remove · 1 file')).toBeVisible()
    await expect(modal.locator('textarea')).toHaveValue(/kubectl delete namespace whoami/)
    await expect(modal).toContainText('apps/whoami.yaml (deleted)')
    await stagePR(page)
    await afterMerge(page)
    await page.goto('/#/apps')
    await expect(page.locator('.at-row', { hasText: 'minecraft' })).toBeVisible()
    await expect(page.locator('.at-row', { hasText: 'whoami' })).toHaveCount(0)
  })

  test('decommissioning an app with a console forward removes the forward too', async ({ page }) => {
    await open(page, '#/apps')
    await page.locator('.at-row', { hasText: 'minecraft' }).click()
    await page.locator('aside.inspector').getByRole('button', { name: /Decommission/ }).click()
    const modal = page.locator('.modal')
    await expect(modal.getByText('Remove · 2 files')).toBeVisible()
    await expect(modal).toContainText('router/forwards/portforward-minecraft-java.yaml (deleted)')
  })
})
