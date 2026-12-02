import { expect, open, test } from './fixtures'

const VIEWS: [string, string, RegExp | null][] = [
  ['Grid', 'grid', null],
  ['Apps', 'apps', /^Apps$/],
  ['Forge', 'forge', /^Provision an app$/],
  ['DNS', 'dns', /^DNS$/],
  ['Firewall', 'firewall', /^Firewall$/],
  ['Staged', 'staged', /^Staged changes$/],
]

test('the shell is live and names the cluster', async ({ page }) => {
  await open(page)
  await expect(page.locator('.live')).toHaveText('Live')
  await expect(page.locator('.demo-tag')).toBeVisible()
  await expect(page.locator('.cluster-name')).toHaveText('example.com')
  await expect(page.locator('.ro-chip')).toHaveCount(0)
})

for (const [label, hash, heading] of VIEWS) {
  test(`the rail goes to ${label}`, async ({ page }) => {
    await open(page, hash === 'grid' ? '#/apps' : '#/grid')
    await page.locator('nav.rail').getByRole('link', { name: label }).click()
    await expect(page).toHaveURL(new RegExp(`#/${hash}$`))
    await expect(page.locator('.crumbs .where')).toHaveText(label)
    await expect(page.locator('nav.rail .rail-item.on')).toHaveText(new RegExp(label))
    if (heading) await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
    else await expect(page.locator('svg.scene, .scene').first()).toBeVisible()
  })
}

test('an unknown route falls back to the grid', async ({ page }) => {
  await open(page, '#/nowhere')
  await expect(page.locator('.crumbs .where')).toHaveText('Grid')
})

test('the staged badge counts open pull requests', async ({ page }) => {
  await open(page)
  await expect(page.locator('nav.rail .badge')).toHaveText('1')
})

test.describe('command palette', () => {
  test('opens with the keyboard, searches and navigates', async ({ page }) => {
    await open(page)
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByPlaceholder('Jump to an app, a view, or an action…')
    await expect(input).toBeFocused()
    await input.fill('firewall')
    await expect(page.locator('.palette-item').first()).toContainText('Firewall')
    await input.press('Enter')
    await expect(page).toHaveURL(/#\/firewall$/)
    await expect(page.locator('.palette')).toHaveCount(0)
  })

  test('opens from the search button, lists apps, and Escape closes it', async ({ page }) => {
    await open(page)
    await page.getByRole('button', { name: /Search/ }).click()
    const input = page.getByPlaceholder('Jump to an app, a view, or an action…')
    await input.fill('edit minecraft')
    await expect(page.locator('.palette-item').first()).toContainText('Edit minecraft')
    await input.press('Escape')
    await expect(page.locator('.palette')).toHaveCount(0)
  })

  test('arrow keys pick, and an Edit command opens the forge on the app', async ({ page }) => {
    await open(page)
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByPlaceholder('Jump to an app, a view, or an action…')
    await input.fill('edit whoami')
    await input.press('ArrowDown')
    await input.press('ArrowUp')
    await input.press('Enter')
    await expect(page).toHaveURL(/#\/forge\/whoami$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Edit whoami')
  })

  test('says when nothing matches', async ({ page }) => {
    await open(page)
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByPlaceholder('Jump to an app, a view, or an action…').fill('zzzzqqq')
    await expect(page.getByText('No match.')).toBeVisible()
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the tab bar replaces the rail', async ({ page }) => {
    await open(page)
    await expect(page.locator('nav.rail')).toBeHidden()
    const tabs = page.locator('nav.tabbar')
    await expect(tabs).toBeVisible()
    for (const [label, hash] of VIEWS) {
      await tabs.getByRole('link', { name: label }).click()
      await expect(page).toHaveURL(new RegExp(`#/${hash}$`))
      await expect(tabs.locator('a.on')).toContainText(label)
    }
  })
})

test.describe('read-only', () => {
  test.use({ readOnly: true })

  test('says so, and every way to stage a change is off', async ({ page }) => {
    await open(page)
    await expect(page.locator('.ro-chip')).toHaveText('READ-ONLY')
    await expect(page.getByRole('button', { name: /New app/ })).toBeDisabled()

    await open(page, '#/apps')
    await expect(page.locator('.page-tools').getByRole('button', { name: /New app/ })).toBeDisabled()
    await page.locator('.at-row', { hasText: 'whoami' }).click()
    await expect(page.locator('.inspector').getByRole('button', { name: /Reconfigure/ })).toBeDisabled()
    await expect(page.locator('.inspector').getByRole('button', { name: /Decommission/ })).toBeDisabled()

    await open(page, '#/forge')
    await expect(page.getByRole('button', { name: /Stage pull request/ })).toBeDisabled()

    await open(page, '#/dns')
    await expect(page.getByRole('button', { name: /^Stage/ })).toBeDisabled()
    await expect(page.locator('.dns-records').getByRole('button', { name: /Record/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(0)

    await open(page, '#/firewall')
    await expect(page.getByRole('button', { name: /New policy/ })).toBeDisabled()
    await expect(page.getByText(/Read-only/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'turn off' })).toHaveCount(0)

    await open(page)
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByPlaceholder('Jump to an app, a view, or an action…').fill('router port forwards')
    await page.keyboard.press('Enter')
    await expect(page.locator('.router-panel')).toBeVisible()
    await expect(page.locator('.router-panel').getByRole('button', { name: /New port forward/ })).toHaveCount(0)
    await expect(page.locator('.router-panel').getByText(/Read-only/)).toBeVisible()
  })
})
