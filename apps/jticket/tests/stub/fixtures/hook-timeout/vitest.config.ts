import { defineConfig } from 'vitest/config'

// Runs hookTimeout.fixture.ts alone (TICK-1724), with a hook timeout short
// enough to fire while its wizard still runs. stubTest.test.ts runs it.
export default defineConfig({
  test: {
    root: __dirname,
    include: ['*.fixture.ts'],
    environment: 'node',
    hookTimeout: 1_500,
  },
})
