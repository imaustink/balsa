import { expect, open, test } from './fixtures'

test('the grid draws the datastore k3s keeps the cluster in, linked from each server', async ({ page }) => {
  await open(page)
  const st = page.locator('.datastore-station')
  await expect(st).toHaveCount(1)
  await expect(st).toContainText('K3S DATASTORE')
  await expect(st).toContainText('k3s-datastore · Patroni')
  await expect(st).toContainText('db-a · primary')
  await expect(st).toContainText('db-c · replica · 16 KiB behind')
  await expect(st.locator('.ds-member')).toHaveCount(3)
  await expect(st.locator('.ds-member.primary')).toHaveAttribute('data-member', 'db-a')
  // pi-01, pi-02 and pi-03 are the servers.
  await expect(page.locator('.kine-link')).toHaveCount(3)
  await st.locator('.datastore-box').hover()
  const tip = page.locator('.tooltip')
  await expect(tip).toContainText('PostgreSQL on Patroni, through kine')
  await expect(tip).toContainText('db-b · 192.0.2.32')
  await expect(tip).toContainText('sync replica · streaming · in sync')
  await expect(tip).toContainText('the 3 k3s servers keep the cluster here')
  await expect(page.locator('.kine-link.active')).toHaveCount(3)
})
