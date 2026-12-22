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
  fs.mkdirSync(path.join(dir, 'fakebin'))
  fs.writeFileSync(path.join(dir, 'fakebin', 'docker'), [
    '#!/bin/sh',
    'case "$*" in',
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

const ran = () => fs.existsSync(path.join(dir, 'ran')) ? fs.readFileSync(path.join(dir, 'ran'), 'utf8').trim().split('\n').sort() : []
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
