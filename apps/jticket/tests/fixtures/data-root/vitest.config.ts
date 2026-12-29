import { defineConfig } from 'vitest/config'
import suite from '../../../vitest.config.ts'

// The suite's own config over the cases beside this file, which `pnpm test`
// never picks up: tests/vitestDataRoot.test.ts runs them to see what a run's
// data root is like from the inside. One worker, so the cases share its folder.
export default defineConfig({
  test: { ...suite.test, include: ['tests/fixtures/data-root/*.case.ts'], maxWorkers: 1 },
})
