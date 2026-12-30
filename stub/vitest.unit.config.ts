import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

// The time limit of one test, in every project. The limit is there to stop
// a hung test. vitest's default, 5 s, also stopped tests that were only slow:
// a sweep runs suites side by side, and a test there runs at half its speed.
// Beside the runs of other sessions, tests that take 0.5 s took more than 5 s.
// test/unit/vitest-timeouts.test.ts holds each project to it.
export const TEST_TIMEOUT_MS = 20_000

// The `unit` project: plain node, no Nuxt. `bin/test-unit` runs it from this
// file, and `vitest.config.ts` lists it beside the other two for a run of more
// than one project. That file builds the `nuxt` project whichever project
// runs, which loads the whole Nuxt config: seconds, for a spec that needs none
// of it. So this file imports nothing of Nuxt's.
export const unitProject = {
  // Nothing teaches Vite the repo's path aliases here.
  // Mirror Nuxt's own mapping (`~~`/`@@` → rootDir, `~`/`@` → srcDir) so a
  // unit spec can import by alias like every other layer does.
  resolve: {
    alias: {
      '~~': rootDir,
      '@@': rootDir,
      '~': path.join(rootDir, 'app'),
      '@': path.join(rootDir, 'app'),
    },
  },
  test: {
    name: 'unit',
    include: ['test/unit/*.{test,spec}.ts', 'bin/**/__tests__/*.{test,spec}.ts'],
    environment: 'node',
    testTimeout: TEST_TIMEOUT_MS,
  },
}

export default defineConfig(unitProject)
