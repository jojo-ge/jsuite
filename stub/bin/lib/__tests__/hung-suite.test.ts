import type { StackContext } from '../docker.js'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SUITE_IDLE_MIN, HUNG_EXIT, hungAfter, hungLine, MAX_SUITE_IDLE_MIN, parseHungLine, runWatchedInApp, SUITE_IDLE_ENV, suiteIdleMs } from '../hung-suite.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('suiteIdleMs', () => {
  it('is 10 minutes when SUITE_IDLE_MIN is unset or empty', () => {
    expect(SUITE_IDLE_ENV).toBe('SUITE_IDLE_MIN')
    expect(DEFAULT_SUITE_IDLE_MIN).toBe(10)
    expect(suiteIdleMs({})).toBe(600_000)
    expect(suiteIdleMs({ SUITE_IDLE_MIN: '' })).toBe(600_000)
    expect(suiteIdleMs({ SUITE_IDLE_MIN: '  ' })).toBe(600_000)
  })

  it('takes the limit from SUITE_IDLE_MIN, in minutes, a fraction included', () => {
    expect(suiteIdleMs({ SUITE_IDLE_MIN: '25' })).toBe(1_500_000)
    expect(suiteIdleMs({ SUITE_IDLE_MIN: ' 3 ' })).toBe(180_000)
    expect(suiteIdleMs({ SUITE_IDLE_MIN: '0.1' })).toBe(6000)
    expect(suiteIdleMs({ SUITE_IDLE_MIN: String(MAX_SUITE_IDLE_MIN) })).toBe(86_400_000)
  })

  it('refuses a value that is not a limit, naming the variable and the value', () => {
    for (const bad of ['ten', '0', '-5', 'Infinity', '10m', String(MAX_SUITE_IDLE_MIN + 1)])
      expect(() => suiteIdleMs({ SUITE_IDLE_MIN: bad }), bad).toThrow(`SUITE_IDLE_MIN must be a number of minutes above 0 and at most 1440, not "${bad}".`)
  })
})

describe('hungAfter', () => {
  const VITEST_HEAD = [
    '  \u2192 Backend Tests',
    '  * run pnpm exec drizzle-kit push --force',
    '  docker compose -p brain -f /code/brain/docker-compose.yml exec -T -e DATABASE_URL=postgresql://u:p@db-test:5432/t app pnpm exec drizzle-kit push --force',
    '  \u221A Done (2.1s)',
    '  * run pnpm exec vitest run --project server --reporter=default --reporter=json --outputFile.json=.cache/vitest-rerun/be-full.json',
    '  docker compose -p brain -f /code/brain/docker-compose.yml exec -T app pnpm exec vitest run --project server',
    '',
  ]

  it('names the last spec file a vitest suite printed, colours stripped', () => {
    const output = [
      ...VITEST_HEAD,
      ' \x1B[32m\u2713\x1B[39m \x1B[30m\x1B[42m server \x1B[49m\x1B[39m test/server/services/note.service.test.ts \x1B[2m(\x1B[22m\x1B[2m12 tests\x1B[22m\x1B[2m)\x1B[22m\x1B[33m 493\x1B[2mms\x1B[22m\x1B[39m',
      ' \x1B[32m\u2713\x1B[39m \x1B[30m\x1B[42m server \x1B[49m\x1B[39m test/server/routes/notes.test.ts \x1B[2m(\x1B[22m\x1B[2m11 tests\x1B[22m\x1B[2m)\x1B[22m\x1B[33m 826\x1B[2mms\x1B[22m\x1B[39m',
      'stdout | some log line with app/utils/thing.ts in it',
      '',
    ].join('\n')
    expect(hungAfter('vitest', output)).toBe('test/server/routes/notes.test.ts')
  })

  it('reads a route spec path, brackets and all', () => {
    expect(hungAfter('vitest', ' \u2713  server  test/server/routes/notes/[id].get.test.ts (4 tests) 20ms\n'))
      .toBe('test/server/routes/notes/[id].get.test.ts')
  })

  it('names the step a vitest suite had started when it printed no file after it', () => {
    expect(hungAfter('vitest', VITEST_HEAD.slice(0, 3).join('\n'))).toBe('starting "pnpm exec drizzle-kit push --force"')
    // A long step is cut at 100 characters, and the report path in it is not a spec file.
    const step = 'pnpm exec vitest run --project server --reporter=default --reporter=json --outputFile.json=.cache/vitest-rerun/be-full.json'
    expect(hungAfter('vitest', VITEST_HEAD.join('\n'))).toBe(`starting "${step.slice(0, 100)}\u2026"`)
  })

  it('names the last spec file a Playwright run printed, without the line and column', () => {
    const output = [
      'Running 4 tests using 2 workers',
      '  \u2713    1 [chromium] \u203A test/playwright/notes.spec.ts:20:3 \u203A notes \u203A creates a note',
      '[WebServer]  WARN  something',
    ].join('\n')
    expect(hungAfter('playwright', output)).toBe('test/playwright/notes.spec.ts')
  })

  it('names the step of a check, which prints steps and not spec files', () => {
    const output = [
      '  * run pnpm exec eslint .',
      '  docker compose -p brain exec app pnpm exec eslint .',
      '/app/test/unit/x.test.ts',
      '  12:3  error  Unexpected any',
      '  \u25CF run pnpm exec vue-tsc --noEmit',
      '  docker compose -p brain exec app pnpm exec vue-tsc --noEmit',
    ].join('\n')
    expect(hungAfter('check', output)).toBe('starting "pnpm exec vue-tsc --noEmit"')
    expect(hungAfter('check', '/app/test/unit/x.test.ts\n  12:3  error  Unexpected any\n')).toBe('it printed no file')
  })

  it('says so when the suite printed no file, or nothing', () => {
    expect(hungAfter('vitest', '\n  \u2192 Backend Tests\n\n')).toBe('it printed no file')
    expect(hungAfter('playwright', '')).toBe('no output')
    expect(hungAfter('vitest', ' \n\n')).toBe('no output')
  })
})

describe('the hung verdict', () => {
  it('says where the suite got to and the limit it ran under', () => {
    expect(hungLine({ after: 'test/server/routes/notes.test.ts', idleMs: 600_000 }))
      .toBe('hung after test/server/routes/notes.test.ts: it printed nothing for 10m00s and was killed')
    expect(hungLine({ after: 'no output', idleMs: 6000 })).toBe('hung after no output: it printed nothing for 6.0s and was killed')
  })

  it('exits with timeout(1)\'s code, apart from a plain failure, a refusal and the OOM killer', () => {
    expect(HUNG_EXIT).toBe(124)
  })
})

// The reader of the line `hungLine` writes, as `runWatchedInApp` prints it
// (`ui.fail`'s cross, then the suite): a reworded verdict fails here, beside
// its writer, and not only in the sweep that reads it.
describe('parseHungLine', () => {
  it('reads back the suite and where it got to from the line hungLine writes', () => {
    for (const after of ['test/server/routes/notes.test.ts', 'starting "pnpm exec drizzle-kit push --force"', 'it printed no file', 'no output']) {
      for (const idleMs of [400, 6000, 600_000]) {
        for (const cross of ['\u00D7', '\u2716']) {
          expect(parseHungLine(`noise\n  ${cross} be ${hungLine({ after, idleMs })}\n  Its process group got SIGTERM, then SIGKILL.\n`), `${after}, ${idleMs}`)
            .toEqual({ suite: 'be', after })
        }
      }
    }
  })

  it('reads through colour codes, and takes the last verdict of several', () => {
    expect(parseHungLine(`\x1B[31m\u2716\x1B[39m \x1B[31mfe ${hungLine({ after: 'test/nuxt/a.test.ts', idleMs: 6000 })}\x1B[39m`))
      .toEqual({ suite: 'fe', after: 'test/nuxt/a.test.ts' })
    expect(parseHungLine(`  \u00D7 be ${hungLine({ after: 'first', idleMs: 6000 })}\n  \u00D7 be ${hungLine({ after: 'second', idleMs: 6000 })}\n`)?.after).toBe('second')
  })

  it('is null for output that holds no verdict', () => {
    expect(parseHungLine('')).toBeNull()
    expect(parseHungLine('exited 124 by itself\n')).toBeNull()
    expect(parseHungLine(`be ${hungLine({ after: 'no output', idleMs: 6000 })}`)).toBeNull()
  })
})

describe('bin/test-be', () => {
  const runner = fs.readFileSync(path.join(repoRoot, 'bin/test-be.ts'), 'utf8')

  // Every container step of the backend suite goes through the watchdog; a bare
  // `runInApp` would wait on a hung step for ever. The vitest run, full and rerun,
  // goes through it inside the judged run (vitest-rerun.ts).
  it('runs every container step under the watchdog', () => {
    expect(runner).not.toMatch(/\brunInApp\b/)
    expect(runner).toMatch(/runWatchedInApp\(ctx, cmd, args, \{ suite: 'be', kind: 'vitest', idleMs, env \}\)/)
    expect(runner).toMatch(/runVitestSuite\(\{\s+label: 'be',\s+vitestArgs: \['--project', 'server', \.\.\.extra\],\s+filtered,/)
    expect(runner).toMatch(/run: watchedVitest\(ctx, \{ suite: 'be', idleMs,/)
    expect(runner).toMatch(/process\.exit\(HUNG_EXIT\)/)
  })

  // A full run queues on the machine's lock, then the slot's; a narrowed one takes none.
  it('takes the suite lock for a full run only', () => {
    expect(runner).toMatch(/const filtered = isFilteredRun\(extra\)\s+if \(filtered\)\s+info\([^)]*\)\s+else\s+await acquireSuiteLock\(ctx, 'bin\/test-be'\)/)
    expect(runner).not.toMatch(/acquireHostLock/)
  })
})

describe('bin/test-fe', () => {
  const runner = fs.readFileSync(path.join(repoRoot, 'bin/test-fe.ts'), 'utf8')

  // The frontend suite is one judged vitest run (vitest-rerun.ts), and every run
  // of it, full and rerun, goes through the watchdog too.
  it('runs the nuxt project under the watchdog', () => {
    expect(runner).not.toMatch(/\brunInApp\b/)
    expect(runner).toMatch(/runVitestSuite\(\{\s+label: 'fe',\s+vitestArgs: \['--project', 'nuxt', \.\.\.extra\],\s+filtered,/)
    expect(runner).toMatch(/run: watchedVitest\(ctx, \{ suite: 'fe', idleMs,/)
    expect(runner).toMatch(/process\.exit\(HUNG_EXIT\)/)
  })

  // A full run queues on the machine's lock, then the slot's, on the project's own
  // worker count; a narrowed one takes neither lock and runs on the filtered cap.
  it('takes the suite lock for a full run only', () => {
    expect(runner).toMatch(/const filtered = isFilteredRun\(extra\)\s+if \(filtered\)\s+info\(.*\)\s+else\s+await acquireSuiteLock\(ctx, 'bin\/test-fe'\)/)
    expect(runner).not.toMatch(/acquireHostLock/)
    expect(runner).toMatch(/env: workerEnv\(filtered \? FILTERED_FE_WORKERS : null\)/)
  })
})

describe('runWatchedInApp', () => {
  // A stand-in `docker` first on PATH: a step named `quiet` prints one finished
  // file and goes silent, `fails` exits 3, and the container scan (`sh -c …`)
  // answers that it killed 2 processes. It records every call.
  let dir: string
  let savedPath: string | undefined
  let printed: string[]
  beforeEach(() => {
    savedPath = process.env.PATH
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hung-suite-'))
    fs.writeFileSync(path.join(dir, 'docker'), [
      '#!/bin/sh',
      // One line a call: the scan's script spans several.
      `{ printf '%s ' "$@" | tr '\\n' ' '; echo; } >> "${dir}/calls"`,
      'case "$*" in',
      '  *" sh -c "*) echo 2 ;;',
      '  *" app quiet"*) echo " ✓  server  test/server/notes.test.ts (3 tests) 12ms"; exec sleep 300 ;;',
      '  *" app fails"*) echo boom; exit 3 ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 })
    // macOS takes 0.3 to 0.7 s over the first exec of a new script, and later ones
    // take milliseconds. The watchdog's idle timer starts at the spawn, so that
    // first exec would read as silence. Spend it here, and drop the call it records.
    execFileSync(path.join(dir, 'docker'))
    fs.rmSync(path.join(dir, 'calls'))
    // The scan spawns docker with this process's environment, the step with the stack's.
    process.env.PATH = `${dir}:${savedPath}`
    printed = []
    vi.spyOn(console, 'log').mockImplementation((...line: unknown[]) => { printed.push(line.join(' ')) })
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      printed.push(String(chunk))
      return true
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    process.env.PATH = savedPath
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const ctx = (): StackContext => ({
    app: { name: 'brain', portBase: 21000 },
    environment: 0,
    sandbox: null,
    projectName: 'brain',
    projectDir: dir,
    compose: ['compose', '-p', 'brain'],
    env: { ...process.env, PATH: `${dir}:${savedPath}` },
    testDatabaseUrl: 'postgresql://brain_test:brain_test@localhost:21002/brain_test',
  })
  const calls = () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').map(line => line.trim())
  const text = () => printed.join('\n').replace(/\x1B\[[0-9;]*m/g, '')

  it('stops a step that goes silent, names where it got to, kills what it left, and exits 124', async () => {
    const start = Date.now()
    const code = await runWatchedInApp(ctx(), 'quiet', ['run'], { suite: 'be', kind: 'vitest', idleMs: 400, env: { A: '1' } })

    expect(code).toBe(HUNG_EXIT)
    expect(Date.now() - start).toBeLessThan(5000)
    expect(text()).toContain('be hung after test/server/notes.test.ts: it printed nothing for 400ms and was killed')
    expect(text()).toContain('Killed 2 process(es) it left in the app container.')
    // The step ran with no TTY and its tag; the scan looked for that same tag.
    const [stepCall, scanCall] = calls()
    const tag = /BRAIN_SUITE_TAG=(\S+)/.exec(stepCall!)?.[1]
    expect(stepCall).toMatch(/^compose -p brain exec -T -e A=1 -e BRAIN_SUITE_TAG=\S+ app quiet run$/)
    expect(scanCall).toMatch(new RegExp(`^compose -p brain exec -T app sh -c .* sh BRAIN_SUITE_TAG ${tag}$`))
  })

  it('hands back a step\'s own exit code, with no verdict, when it ends by itself', async () => {
    const code = await runWatchedInApp(ctx(), 'fails', [], { suite: 'be', kind: 'vitest', idleMs: 5000 })

    expect(code).toBe(3)
    expect(text()).toContain('boom')
    expect(text()).not.toContain('hung after')
    expect(calls()).toHaveLength(1)
  })
})
