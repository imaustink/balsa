import { expect, open, test } from './fixtures'

test('the grid draws the datastore k3s keeps the cluster in, linked from each server', async ({ page }) => {
  await open(page)
  const st = page.locator('.datastore-station')
  await expect(st).toHaveCount(1)
  // Its hosts are on the nodes' network: on the plate, named like a node.
  await expect(st).toContainText('DATASTORE')
  await expect(st).toContainText('Patroni · 3 hosts')
  await expect(st.locator('.ds-member')).toHaveCount(3)
  await expect(st.locator('.ds-member.primary')).toHaveAttribute('data-member', 'db-a')
  await expect(st.locator('.ds-member.primary .ds-mark')).toHaveCount(1)
  // each host a server; WAL streams from the primary to both replicas
  await expect(st.locator('.ds-member .node-slab')).toHaveCount(3)
  await expect(st.locator('.ds-sign')).toContainText('PRIMARY')
  await expect(st.locator('.ds-repl .beam-dots')).toHaveCount(2)
  // pi-01, pi-02 and pi-03 are the servers.
  await expect(page.locator('.kine-link')).toHaveCount(3)
  await st.locator('.datastore-box').hover()
  const tip = page.locator('.tooltip')
  await expect(tip).toContainText('PostgreSQL on Patroni, through kine')
  await expect(tip).toContainText('db-b · 192.0.2.32')
  await expect(tip).toContainText('replica · streaming · 16 KiB behind')
  await expect(tip).toContainText('sync replica · streaming · in sync')
  await expect(tip).toContainText('the 3 k3s servers keep the cluster here')
  await expect(page.locator('.kine-link.active')).toHaveCount(3)
})
