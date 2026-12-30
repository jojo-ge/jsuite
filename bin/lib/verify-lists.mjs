// Two lists that decide what `./jsuite verify` runs (bin/verify.mjs). Each is a
// copy of something kept elsewhere, so tests/verify.test.ts holds it to that.
//
// Pure: no git, no disk.

export const APP = 'apps/jticket'
export const RELAY = 'packages/relay'
export const OWNERSHIP = 'server/utils/ownership.test.ts' // a node:test file, which vitest leaves out

/** The changes that call for the stub test: CLAUDE.md, "The stub test is not part of `pnpm test`", and what the test imports from the app. */
export const STUB_TEST_PATHS = [
  'stub/',
  'bin/stub.mjs',
  'bin/lib/stub.',
  'bin/stub-nuxt-ui/',
  `${APP}/tests/stub/`,
  `${APP}/vitest.stub.config.ts`,
  `${APP}/app/utils/fleet.ts`,
  `${APP}/app/utils/fleetLocks.ts`,
  `${APP}/app/utils/fleetSlots.ts`,
  `${APP}/server/utils/fleet.ts`,
  `${APP}/server/utils/worktrees.ts`,
]

/**
 * Who runs a single spec, by its path from the runner's `dir`: what the vitest
 * config it is run with includes. A spec none of these takes is refused:
 * vitest says nothing about a named file its config leaves out.
 */
export const SPEC_RUNNERS = [
  { name: 'ownership', dir: APP, takes: (f) => f === OWNERSHIP, command: ['node', '--test'] },
  { name: 'e2e-specs', dir: APP, takes: (f) => /^test\/.*\.e2e\.test\.ts$/.test(f), command: ['pnpm', 'exec', 'vitest', 'run', '-c', 'vitest.e2e.config.ts'] },
  { name: 'specs', dir: APP, takes: (f) => /^(tests|test|server)\/.*(?<!\.stub)\.test\.ts$/.test(f), command: ['pnpm', 'exec', 'vitest', 'run'] },
  { name: 'relay-specs', dir: RELAY, takes: (f) => /^test\/.*\.test\.mjs$/.test(f), command: ['pnpm', 'exec', 'vitest', 'run'] },
]
