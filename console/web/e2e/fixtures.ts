import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test as base, expect, type Locator, type Page } from '@playwright/test'

const bin = join(dirname(fileURLToPath(import.meta.url)), '.bin')

/** How long a staged pull request takes to merge itself in the demo. */
export const MERGE_MS = 1500

const freePort = () => new Promise<number>((ok, fail) => {
  const s = createServer()
  s.unref()
  s.on('error', fail)
  s.listen(0, '127.0.0.1', () => {
    const port = (s.address() as { port: number }).port
    s.close(() => ok(port))
  })
})

async function waitFor(url: string, proc: ChildProcess, log: () => string) {
  const until = Date.now() + 15_000
  while (Date.now() < until) {
    if (proc.exitCode !== null) throw new Error(`console exited (${proc.exitCode}):\n${log()}`)
    try {
      if ((await fetch(url)).ok) return
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error(`console didn't come up at ${url}:\n${log()}`)
}

interface Fixtures {
  /** Start the demo with a read-only repo (BALSA_DEMO_READONLY). */
  readOnly: boolean
  server: { url: string }
  /** Fails the test on uncaught page errors and console.error. */
  noErrors: void
}

export const test = base.extend<Fixtures>({
  readOnly: [false, { option: true }],

  // A server of its own for every test: a fresh demo cluster and repo.
  server: async ({ readOnly }, use) => {
    const port = await freePort()
    let out = ''
    const proc = spawn(join(bin, 'console'), ['--demo', '--listen', `127.0.0.1:${port}`, '--static', join(bin, 'dist'), '--interval', '200ms'], {
      env: { ...process.env, BALSA_DEMO_MERGE_IN: `${MERGE_MS}ms`, ...(readOnly ? { BALSA_DEMO_READONLY: 'true' } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.stdout!.on('data', d => { out += d })
    proc.stderr!.on('data', d => { out += d })
    const url = `http://127.0.0.1:${port}`
    try {
      // Up, and with a first snapshot: the page never sees "reading the cluster".
      await waitFor(`${url}/api/snapshot`, proc, () => out)
      await use({ url })
    } finally {
      proc.kill()
    }
  },

  baseURL: async ({ server }, use) => use(server.url),

  noErrors: [async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`) })
    await use()
    expect(errors, 'errors in the page').toEqual([])
  }, { auto: true }],
})

export { expect }
export type { Locator, Page }

// ---- helpers ----

/** Opens a view and waits for the app to have its first snapshot. */
export async function open(page: Page, hash = '#/grid') {
  await page.goto('/' + hash)
  await expect(page.locator('.live')).toHaveText(/Live/)
}

/** Waits for staged pull requests to merge themselves, then reloads (the
 *  page only polls the repo every 12s). */
export async function afterMerge(page: Page) {
  await page.waitForTimeout(MERGE_MS + 300)
  await page.reload()
  await expect(page.locator('.live')).toHaveText(/Live/)
}

/** The stage modal: opens the pull request and checks it went out. */
export async function stagePR(page: Page) {
  const modal = page.locator('.modal').filter({ has: page.getByText('Title', { exact: true }) })
  await expect(modal).toBeVisible()
  await modal.getByRole('button', { name: /Open pull request|Stage removal/ }).click()
  const sent = page.locator('.modal .sent')
  const heading = sent.getByRole('heading', { name: /Pull request #\d+ is staged/ })
  await expect(heading).toBeVisible()
  const n = Number((await heading.innerText()).match(/#(\d+)/)![1])
  await sent.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.modal-back')).toHaveCount(0)
  return n
}

// Forge locators.
export const paletteItem = (page: Page, label: string) => page.locator('.fp-item').filter({ has: page.locator('.fp-text b', { hasText: new RegExp(`^${label}$`) }) })
export const fnode = (page: Page, kind: string, title?: string): Locator => {
  let l = page.locator('.fnode').filter({ has: page.locator('.fn-text em', { hasText: new RegExp(`^${kind}$`, 'i') }) })
  if (title) l = l.filter({ has: page.locator('.fn-text b', { hasText: title }) })
  return l
}
export const prompt = (page: Page) => page.locator('.modal.prompt')

/** A form field, by its label. */
export const field = (scope: Locator, label: string) =>
  scope.locator('.field').filter({ has: scope.page().locator('.f-label', { hasText: new RegExp(`^${label}`) }) }).locator('input, select').first()
