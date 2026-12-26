import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { defineConfig } from 'vitest/config'

// `jsuite stub test` (TICK-1653): makes a throwaway app from stub/ under
// ~/code/jstub-test, starts its Docker stack and checks it. Heavy — an
// install, a stack and, in later builds, a browser — so it is kept out of
// `pnpm test` (vitest.config.ts excludes *.stub.test.ts), as the e2e harness
// is. Run it with `./jsuite stub test` or `pnpm test:stub`.
export default defineConfig({
  test: {
    include: ['tests/**/*.stub.test.ts'],
    environment: 'node',
    // One app, one stack, one run on the machine: never in parallel.
    fileParallelism: false,
    // The wizard runs in beforeAll: the install, the image build and the
    // first page compile, then its smoke test — at the full level the app's
    // whole sweep — and its commit.
    hookTimeout: 120 * 60_000,
    testTimeout: 5 * 60_000,
    // The wizard's step lines and the cleanup report stream as they happen.
    disableConsoleIntercept: true,
    // Nothing here reads jTicket's store; should anything load it, it gets a
    // throwaway root, never the live .data.
    env: { JSUITE_DATA_DIR: join(tmpdir(), 'jticket-stub-test-data') },
  },
})
