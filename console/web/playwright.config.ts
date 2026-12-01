import { cpus } from 'node:os'
import { defineConfig, devices } from '@playwright/test'

// End-to-end: the real Go server in demo mode, one per test (e2e/fixtures.ts),
// driven in Chromium. `npm run e2e`.
const CI = !!process.env.CI

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  workers: cpus().length,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: CI ? [['list'], ['github']] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1500, height: 940 },
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium' }],
})
