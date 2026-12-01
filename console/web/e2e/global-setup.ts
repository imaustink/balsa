import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Builds the frontend and the server once for the whole run, into e2e/.bin
// (not web/dist, which `go build` embeds and other builds may be writing).
const web = join(dirname(fileURLToPath(import.meta.url)), '..')

export default function globalSetup() {
  if (process.env.E2E_SKIP_BUILD) return
  execFileSync('npx', ['vite', 'build', '--outDir', 'e2e/.bin/dist', '--emptyOutDir', '--logLevel', 'warn'], { cwd: web, stdio: 'inherit' })
  // The server embeds web/dist. The tests serve e2e/.bin/dist instead
  // (--static), so on a fresh checkout any page will do for the build.
  const dist = join(web, 'dist')
  if (!existsSync(join(dist, 'index.html'))) {
    mkdirSync(dist, { recursive: true })
    writeFileSync(join(dist, 'index.html'), '<!doctype html>\n')
  }
  execFileSync('go', ['build', '-o', join(web, 'e2e/.bin/console'), '.'], { cwd: join(web, '..'), stdio: 'inherit' })
}
