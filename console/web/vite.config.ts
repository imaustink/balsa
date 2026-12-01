/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// `npm run dev` proxies the API to a console running on :8080, e.g.
// `go run . --demo` in console/.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8080' } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  // Unit tests: next to the code, *.test.ts(x). End-to-end: e2e/, Playwright.
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    // Logic in Node; components (*.test.tsx) in happy-dom.
    environment: 'node',
    environmentMatchGlobs: [['src/**/*.test.tsx', 'happy-dom']],
    setupFiles: ['src/test/setup.ts'],
    coverage: { include: ['src/**/*.{ts,tsx}'], exclude: ['src/**/*.test.{ts,tsx}', 'src/main.tsx'] },
  },
})
