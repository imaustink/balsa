// Vitest setup. Component tests (*.test.tsx) run in happy-dom: they get
// jest-dom's matchers and a clean document after each test. Logic tests run
// in plain Node and skip all of it.
import { afterEach } from 'vitest'

if (typeof document !== 'undefined') {
  await import('@testing-library/jest-dom/vitest')
  const { cleanup } = await import('@testing-library/react')
  afterEach(() => cleanup())
}
