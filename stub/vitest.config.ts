import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineVitestProject } from '@nuxt/test-utils/config'
import { defineConfig } from 'vitest/config'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

// The time limit of one test in the `nuxt` project. The limit is there to stop
// a hung test. vitest's default, 5 s, also stopped tests that were only slow:
// a sweep runs suites side by side, and a test there runs at half its speed.
// Beside the runs of other sessions, tests that take 0.5 s took more than 5 s.
const TEST_TIMEOUT_MS = 20_000

// The projects of the app's suites: `bin/test-unit` runs `unit`, `bin/test-be`
// runs `server`.
export default defineConfig({
  test: {
    projects: [
      {
        // Plain node — no Nuxt, so nothing teaches Vite the repo's path aliases.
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
        },
      },
      await defineVitestProject({
        test: {
          name: 'nuxt',
          include: [
            'test/nuxt/*.{test,spec}.ts',
            'layers/ui/app/components/App/**/*.{test,spec}.ts',
            'layers/ui/app/composables/**/*.{test,spec}.ts',
            'layers/ui/app/utils/**/*.{test,spec}.ts',
            'app/composables/**/*.{test,spec}.ts',
            'app/utils/**/*.{test,spec}.ts',
          ],
          environment: 'nuxt',
          testTimeout: TEST_TIMEOUT_MS,
          // Half the cores, not vitest's default of all but one. Every file
          // boots a whole Nuxt app in a fresh fork, and one boot keeps about two
          // cores busy (the JS thread plus V8's compile and GC threads), while
          // the main process serves every worker's module fetches on one thread.
          // So a run stops getting faster at half the cores: a full suite took
          // 156 s with 10 workers, 152 s with 5, 288 s with 2 (11 cores). Workers
          // past that add no throughput; they only stretch each boot's wall time.
          // Four runs at 10 workers stretched it past the 10 s hook timeout in
          // half the files.
          // A CLI `--maxWorkers=<n>` does not reach this project. vitest 4.1
          // reads a project's own `maxWorkers` before the root one, so the run
          // keeps half the cores, with no warning. For one worker, pass
          // `--no-file-parallelism`. For another count, set
          // `VITEST_MAX_WORKERS=<n>` in the process that runs vitest, which
          // overrides each project's value. The runners forward it from the host
          // shell, and set their own for the runs that take no lock
          // (bin/lib/vitest-workers.ts).
          maxWorkers: '50%',
          // test/setup/heap-ceiling.ts collects a worker's garbage between cases
          // once its heap passes a ceiling, and needs `gc()` for it.
          execArgv: ['--expose-gc'],
          // vitest runs projects that share a `groupOrder` in one pool, and
          // refuses to start when they differ in `maxWorkers` ("Projects "unit"
          // and "nuxt" have different 'maxWorkers' …"). So a run that schedules
          // both, a bare `vitest` or a path list that hits both, needs its own
          // group here. Group 1 runs after `unit` finishes, which also keeps
          // unit workers off the Nuxt boots. test/unit/vitest-worker-groups.test.ts
          // holds the rule.
          sequence: { groupOrder: 1 },
          environmentOptions: {
            nuxt: {
              rootDir: fileURLToPath(new URL('.', import.meta.url)),
              domEnvironment: 'happy-dom',
            },
          },
          setupFiles: [
            // A same-origin absolute URL is served in-process like a path, so
            // no boot ever reaches the container's real port 3000.
            './test/setup/same-origin-fetch.ts',
            // A `stubApiFetch` is undone after each test.
            './test/setup/restore-api-fetch.ts',
            // Every wrapper unmounts after each test. After the api-fetch
            // restore above, so its afterEach runs before that one: vitest runs
            // afterEach hooks last-registered first. A setup file whose
            // afterEach must run before this one goes below it.
            './test/setup/auto-unmount.ts',
            // A full collection between cases past a heap ceiling. It registers
            // only a beforeEach, so its place here moves no afterEach.
            './test/setup/heap-ceiling.ts',
          ],
        },
      }),
      {
        test: {
          name: 'server',
          include: ['test/server/**/*.{test,spec}.ts'],
          environment: 'node',
          testTimeout: TEST_TIMEOUT_MS,
          setupFiles: ['test/server/global-setup.ts'],
          // The worker cap of the backend suite: one file at a time. Every spec
          // file shares the one test database, and the clean before each test
          // (test/server/setup.ts) turns foreign-key checks off while it
          // deletes, so nothing may write beside it. A sequential project runs
          // in a group of its own (test/unit/vitest-worker-groups.test.ts).
          fileParallelism: false,
        },
      },
    ],
    coverage: {
      enabled: false,
      provider: 'v8',
    },
  },
})
