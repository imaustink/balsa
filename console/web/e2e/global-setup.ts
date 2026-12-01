import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Builds the frontend and the server once for the whole run, into e2e/.bin
// (not web/dist, which `go build` embeds and other builds may be writing).
const web = join(dirname(fileURLToPath(import.meta.url)), '..')

export default function globalSetup() {
  if (process.env.E2E_SKIP_BUILD) return
  execFileSync('npx', ['vite', 'build', '--outDir', 'e2e/.bin/dist', '--emptyOutDir', '--logLevel', 'warn'], { cwd: web, stdio: 'inherit' })
  execFileSync('go', ['build', '-o', join(web, 'e2e/.bin/console'), '.'], { cwd: join(web, '..'), stdio: 'inherit' })
}
