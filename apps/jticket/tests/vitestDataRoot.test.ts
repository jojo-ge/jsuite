import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The suite's own data root (tests/setup/): one per vitest process, made by the
// global setup and removed when the run ends, with a folder per worker below it
// that is wiped before each file. Checked from outside, on real vitest runs —
// the auto loop has several sessions run this suite on one machine at once, and
// with one shared path each run deleted the stores under the others.

const APP = join(__dirname, '..')
const VITEST = join(APP, 'node_modules', 'vitest', 'vitest.mjs')
const CASES = ['--config', 'tests/fixtures/data-root/vitest.config.ts']

describe('the data root of a vitest run', () => {
  /** The runs' temp folder: shared by the runs of a test, as the machine's is, and seen by nothing else. */
  let tmp = ''
  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jticket-data-root-')))
  })
  afterEach(() => rmSync(tmp, { recursive: true, force: true }))

  function start(...args: string[]) {
    // Not this run's own settings: a session's vitest starts with none of them.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST') && k !== 'JSUITE_DATA_DIR'))
    const child = spawn(process.execPath, [VITEST, 'run', ...args], { cwd: APP, env: { ...env, TMPDIR: tmp, NO_COLOR: '1' } })
    const ended = new Promise<{ code: number | null; signal: string | null; out: string }>((resolve, reject) => {
      let out = ''
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (out += d))
      child.on('error', reject)
      child.on('close', (code, signal) => resolve({ code, signal, out }))
    })
    return { child, ended }
  }
  const vitest = (...args: string[]) => start(...args).ended
  const rootsLeft = () => readdirSync(tmp).filter((f) => f.startsWith('jticket-vitest'))

  it('two runs at once leave each other’s stores alone', async () => {
    const pair = ['tests/planReadyAdrs.test.ts', 'tests/chartStore.test.ts']
    const runs = await Promise.all([vitest(...pair), vitest(...pair)])
    for (const { code, out } of runs) expect(code, out).toBe(0)
    expect(rootsLeft()).toEqual([])
  }, 120_000)

  it('starts every file from an empty folder of the run’s own, and removes the root after', async () => {
    const { code, out } = await vitest(...CASES, 'first.case.ts', 'second.case.ts')
    expect(code, out).toBe(0)
    expect(out).toContain('2 passed')
    expect(rootsLeft()).toEqual([])
  }, 60_000)

  it('removes the root after a failed run too', async () => {
    const { code, out } = await vitest(...CASES, 'failing.case.ts')
    expect(code, out).toBe(1)
    expect(out).toContain('fails on purpose')
    expect(rootsLeft()).toEqual([])
  }, 60_000)

  it.each(['SIGINT', 'SIGTERM'] as const)('removes the root of a run stopped by %s', async (stop) => {
    const { child, ended } = start(...CASES, 'hanging.case.ts')
    // The case itself says it is running, by the file it leaves in the root.
    await vi.waitFor(() => expect(rootsLeft().flatMap((r) => readdirSync(join(tmp, r)))).not.toEqual([]), { timeout: 50_000, interval: 50 })
    child.kill(stop)
    const { code, signal, out } = await ended
    // Ended by the signal, or by a handler of vitest's own that exits with the signal's code: whichever gets there first.
    expect(signal ?? code, out).toBeOneOf([stop, 128 + constants.signals[stop]])
    expect(rootsLeft()).toEqual([])
  }, 60_000)
})
