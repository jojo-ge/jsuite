import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { machineLockFor, skipLocksVarFor, slotLockFor } from '../host-lock.js'
import { SUITES } from '../verification-sweep.js'

/**
 * `bin/verification-sweep` itself, end to end, in a scratch copy of `bin/`.
 * Each suite's script is a stand-in that writes down what it saw and ends the
 * way the case asks (`FAKE_<SUITE>`: `pass`, `fail` or `hang`), and `docker` is
 * a stand-in first on PATH that answers the preflight. What the specs read is
 * what the sweep's caller reads: the exit code, the last line of the output,
 * which suites ran, and which locks they ran under.
 *
 * A light sweep asks two more things of the world, and each has its stand-in.
 * The changed files come from git on the host, which a container has none of:
 * `bin/lib/changed-files.ts` is replaced by a module whose `hostChanges` notes
 * what it was asked and answers `FAKE_SCAN`. The related spec files come from
 * the probe in the app container: the `docker` stand-in notes the call and
 * answers `FAKE_RELATED`, or fails for `fail`.
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const TSX = path.join(repoRoot, 'node_modules', '.bin', 'tsx')
const MATCH = '{"lockfile":"a","installed":"a"}'
const STALE = '{"lockfile":"new","installed":"old"}'
/** Each sweep starts tsx and five scripts: seconds, with room for a loaded machine. */
const RUN_TIMEOUT_MS = 60_000

let dir: string
let app: string

/** A stand-in suite: it notes that it ran, the locks it found held and the lock skip it was handed, then ends as asked. */
function fakeSuite(name: string): string {
  const upper = name.toUpperCase()
  return [
    '#!/bin/sh',
    `echo ${name} >> "$SPEC_DIR/ran"`,
    `echo "$*" > "$SPEC_DIR/args-${name}"`,
    `[ -f "${machineLockFor(app)}.owner" ] && echo machine >> "$SPEC_DIR/held-${name}"`,
    `[ -f "${slotLockFor(app, null)}.owner" ] && echo slot >> "$SPEC_DIR/held-${name}"`,
    `echo "skip=$${skipLocksVarFor(app)}" >> "$SPEC_DIR/held-${name}"`,
    `case "\${FAKE_${upper}:-pass}" in`,
    `  pass) echo "${name} ok" ;;`,
    `  fail) echo " FAIL  test/${name}/x.test.ts > x > breaks"; echo "AssertionError: expected 1 to be 2"; exit 1 ;;`,
    `  hang) echo "  × ${name} hung after test/${name}/x.test.ts: it printed nothing for 6.0s and was killed"; exit 124 ;;`,
    'esac',
    '',
  ].join('\n')
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-runner-'))
  app = `sweepspec${Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(0, 8)}`
  fs.cpSync(path.join(repoRoot, 'bin'), path.join(dir, 'bin'), { recursive: true, filter: src => !src.includes('__tests__') })
  // The scripts' packages resolve from the app's own install.
  fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(dir, 'node_modules'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ name: app, portBase: 21000 }))
  for (const suite of SUITES)
    fs.writeFileSync(path.join(dir, 'bin', suite.script), fakeSuite(suite.name), { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'bin', 'lib', 'changed-files.ts'), [
    'import fs from \'node:fs\'',
    'import process from \'node:process\'',
    'export function hostChanges(dir: string, options: { since?: string } = {}) {',
    '  fs.writeFileSync(`${process.env.SPEC_DIR}/scan`, JSON.stringify({ dir, since: options.since ?? null }))',
    '  return JSON.parse(process.env.FAKE_SCAN ?? \'{"ok":false,"error":"no FAKE_SCAN"}\')',
    '}',
    '',
  ].join('\n'))
  fs.mkdirSync(path.join(dir, 'fakebin'))
  fs.writeFileSync(path.join(dir, 'fakebin', 'docker'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *"related-tests-probe.ts"*)',
    '    echo "$*" >> "$SPEC_DIR/probe"',
    '    if [ "$FAKE_RELATED" = fail ]; then echo "Error: vitest did not load" >&2; exit 1; fi',
    '    printf \'RELATED_TESTS=%s\\n\' "$FAKE_RELATED" ;;',
    '  *" ps "*) echo app ;;',
    '  *" exec -T app node -e "*) printf \'%s\' "$FAKE_PROBE" ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o755 })
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function sweep(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(TSX, [path.join(dir, 'bin', 'verification-sweep.ts'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    env: { ...process.env, PATH: `${path.join(dir, 'fakebin')}:${process.env.PATH}`, SPEC_DIR: dir, FAKE_PROBE: MATCH, ...env },
  })
  const stdout = result.stdout.replace(/\x1B\[[0-9;]*m/g, '')
  return { status: result.status, stdout, lastLine: stdout.trimEnd().split('\n').at(-1) }
}

const ranInOrder = () => fs.existsSync(path.join(dir, 'ran')) ? fs.readFileSync(path.join(dir, 'ran'), 'utf8').trim().split('\n') : []
const ran = () => ranInOrder().sort()
const argsOf = (suite: string) => fs.readFileSync(path.join(dir, `args-${suite}`), 'utf8').trim()
const held = (suite: string) => fs.readFileSync(path.join(dir, `held-${suite}`), 'utf8').trim().split('\n')

describe('bin/verification-sweep', () => {
  it('runs unit, check, be, fe and e2e under --all, and gives one green verdict', () => {
    const run = sweep(['--all'])
    expect(run.status).toBe(0)
    expect(ran()).toEqual(['be', 'check', 'e2e', 'fe', 'unit'])
    expect(run.lastLine).toContain('All 5 suite(s) passed: unit, check, be, fe, e2e.')
    expect(run.stdout).not.toContain('verification-sweep --only')
  }, RUN_TIMEOUT_MS)

  it('ends a red sweep with the exact command that reruns what failed, as its last line', () => {
    const run = sweep(['--all'], { FAKE_BE: 'fail', FAKE_CHECK: 'fail' })
    expect(run.status).toBe(1)
    // A failed suite stops nothing: every suite ran, and the verdict is one.
    expect(ran()).toEqual(['be', 'check', 'e2e', 'fe', 'unit'])
    expect(run.stdout).toContain('2 of 5 suite(s) failed.')
    expect(run.lastLine).toBe(`./${app} verification-sweep --only check,be`)
  }, RUN_TIMEOUT_MS)

  it('counts a suite its own watchdog stopped as hung: exit 124, and it is in the rerun line', () => {
    const run = sweep(['--all'], { FAKE_FE: 'hang' })
    expect(run.status).toBe(124)
    expect(run.stdout).toContain('fe hung after test/fe/x.test.ts: it printed nothing for')
    expect(run.lastLine).toBe(`./${app} verification-sweep --only fe`)
  }, RUN_TIMEOUT_MS)

  it('runs only the suites --only names', () => {
    const run = sweep(['--only', 'be,fe'], { FAKE_FE: 'fail' })
    expect(run.status).toBe(1)
    expect(ran()).toEqual(['be', 'fe'])
    expect(run.lastLine).toBe(`./${app} verification-sweep --only fe`)
  }, RUN_TIMEOUT_MS)

  it('holds the machine\'s suite lock and the slot\'s while every suite runs, and tells the suites not to queue on them', () => {
    expect(sweep(['--all']).status).toBe(0)
    for (const suite of SUITES)
      expect(held(suite.name), suite.name).toEqual(['machine', 'slot', 'skip=1'])
    // Both are released when the sweep ends.
    expect(fs.existsSync(`${machineLockFor(app)}.owner`)).toBe(false)
    expect(fs.existsSync(`${slotLockFor(app, null)}.owner`)).toBe(false)
  }, RUN_TIMEOUT_MS)

  it('refuses a stale install before any lock or suite, with the line that says how to fix it', () => {
    const run = sweep(['--all'], { FAKE_PROBE: STALE })
    expect(run.status).toBe(2)
    expect(ran()).toEqual([])
    expect(run.stdout).toContain(`Run \`docker compose -p ${app} exec app pnpm install --frozen-lockfile`)
    expect(run.lastLine?.trim()).toBe('No suite ran.')
    expect(fs.existsSync(`${machineLockFor(app)}.owner`)).toBe(false)
  }, RUN_TIMEOUT_MS)
})

describe('bin/verification-sweep --light', () => {
  const changed = (files: unknown[]) => JSON.stringify({ ok: true, branch: 'proj/app-18-x', tipOf: [], defaultBranch: 'main', baseRef: 'abc1234', base: '0123456789abcdef', files })
  const SOURCES = ['server/services/note.service.ts', 'app/utils/api-fetch.ts']
  const RELATED = JSON.stringify({
    unit: ['test/unit/failure.test.ts'],
    server: ['test/server/services/note.service.test.ts'],
    nuxt: ['test/nuxt/notes-page.test.ts', 'test/nuxt/note-page.test.ts'],
  })
  const scanAsked = () => JSON.parse(fs.readFileSync(path.join(dir, 'scan'), 'utf8')) as { dir: string, since: string | null }

  it('runs check whole, then each test suite on its related spec files alone, and E2E on the changed spec files that are there', () => {
    fs.mkdirSync(path.join(dir, 'test', 'playwright'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'test', 'playwright', 'notes.spec.ts'), '')
    const run = sweep(['--light', '--since', 'abc1234'], {
      FAKE_SCAN: changed([...SOURCES, 'test/playwright/notes.spec.ts', 'test/playwright/gone.spec.ts']),
      FAKE_RELATED: RELATED,
    })
    expect(run.status, run.stdout).toBe(0)
    // The changed files are git's, read on the host from the ref given, and the probe is asked about each of them.
    expect(scanAsked()).toEqual({ dir: fs.realpathSync(dir), since: 'abc1234' })
    expect(fs.readFileSync(path.join(dir, 'probe'), 'utf8')).toContain(`related-tests-probe.ts ${SOURCES.join(' ')} test/playwright/notes.spec.ts test/playwright/gone.spec.ts`)
    expect(ranInOrder().slice(0, 2)).toEqual(['check', 'unit'])
    expect(ran()).toEqual(['be', 'check', 'e2e', 'fe', 'unit'])
    expect(argsOf('check')).toBe('')
    expect(argsOf('unit')).toBe('test/unit/failure.test.ts')
    expect(argsOf('be')).toBe('test/server/services/note.service.test.ts')
    expect(argsOf('fe')).toBe('test/nuxt/note-page.test.ts test/nuxt/notes-page.test.ts')
    expect(argsOf('e2e')).toBe('test/playwright/notes\\.spec\\.ts')
    expect(run.lastLine).toContain('All 5 suite(s) passed: unit, check, be, fe, e2e.')
  }, RUN_TIMEOUT_MS)

  it('takes the slot\'s lock and never the machine\'s, and tells the suites not to queue', () => {
    expect(sweep(['--light', '--since', 'abc1234'], { FAKE_SCAN: changed(SOURCES), FAKE_RELATED: RELATED }).status).toBe(0)
    for (const suite of ['check', 'unit', 'be', 'fe'])
      expect(held(suite), suite).toEqual(['slot', 'skip=1'])
    expect(fs.existsSync(`${slotLockFor(app, null)}.owner`)).toBe(false)
  }, RUN_TIMEOUT_MS)

  it('reports a suite with no related test as skipped, in a green verdict, and reads the default base with no --since', () => {
    const run = sweep(['--light'], { FAKE_SCAN: changed(SOURCES), FAKE_RELATED: '{"server":["test/server/services/note.service.test.ts"]}' })
    expect(run.status, run.stdout).toBe(0)
    expect(scanAsked().since).toBeNull()
    expect(ran()).toEqual(['be', 'check'])
    expect(run.stdout).toContain('skip unit no test is related to the changed files')
    expect(run.stdout).toContain('skip e2e no E2E spec file was added or changed')
    expect(run.lastLine).toContain('All 2 suite(s) passed: check, be. Skipped, no related test: unit, fe, e2e.')
  }, RUN_TIMEOUT_MS)

  it('lists ten of a suite\'s spec files in the plan, counts the rest, and hands the script every one', () => {
    const specs = Array.from({ length: 12 }, (_, i) => `test/server/services/s${String(i).padStart(2, '0')}.test.ts`)
    const run = sweep(['--light', '--only', 'be'], { FAKE_SCAN: changed(SOURCES), FAKE_RELATED: JSON.stringify({ server: specs }) })
    expect(run.status, run.stdout).toBe(0)
    expect(run.stdout).toContain('run  be 12 spec files related to the changed files')
    expect(run.stdout).toContain(specs[9])
    expect(run.stdout).not.toContain(specs[10])
    expect(run.stdout).toContain('and 2 more')
    expect(argsOf('be')).toBe(specs.join(' '))
  }, RUN_TIMEOUT_MS)

  it('is green with nothing to run when the suites it was narrowed to have no related test', () => {
    const run = sweep(['--light', '--only', 'be,e2e'], { FAKE_SCAN: changed(['README.md']), FAKE_RELATED: '{}' })
    expect(run.status, run.stdout).toBe(0)
    expect(ran()).toEqual([])
    expect(run.lastLine).toContain('Nothing to run. Skipped, no related test: be, e2e.')
  }, RUN_TIMEOUT_MS)

  it('ends a red light sweep with a rerun line that stays light, from the same ref', () => {
    const run = sweep(['--light', '--since', 'abc1234'], { FAKE_SCAN: changed(SOURCES), FAKE_RELATED: RELATED, FAKE_FE: 'fail' })
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('1 of 4 suite(s) failed. Passed: unit, check, be; skipped, no related test: e2e.')
    expect(run.lastLine).toBe(`./${app} verification-sweep --light --since abc1234 --only fe`)
  }, RUN_TIMEOUT_MS)

  it('runs nothing, and no whole suite, when git cannot be read: exit 2 before any lock', () => {
    const run = sweep(['--light', '--since', 'nope'], { FAKE_SCAN: '{"ok":false,"error":"git merge-base nope HEAD: fatal: Not a valid object name nope"}', FAKE_RELATED: RELATED })
    expect(run.status).toBe(2)
    expect(ran()).toEqual([])
    expect(run.stdout).toContain('--light reads the changed files from git, and git failed (git merge-base nope HEAD: fatal: Not a valid object name nope).')
    expect(run.lastLine?.trim()).toBe('No suite ran.')
    expect(fs.existsSync(path.join(dir, 'probe'))).toBe(false)
  }, RUN_TIMEOUT_MS)

  it('runs nothing when the related spec files cannot be listed', () => {
    const run = sweep(['--light', '--since', 'abc1234'], { FAKE_SCAN: changed(SOURCES), FAKE_RELATED: 'fail' })
    expect(run.status).toBe(2)
    expect(ran()).toEqual([])
    expect(run.stdout).toContain('The related spec files could not be listed.')
    expect(run.stdout).toContain('Error: vitest did not load')
    expect(run.lastLine?.trim()).toBe('No suite ran.')
    expect(fs.existsSync(`${slotLockFor(app, null)}.owner`)).toBe(false)
  }, RUN_TIMEOUT_MS)
})
