import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FILTERED_FE_WORKERS, UNIT_WORKERS, workerEnv } from '../vitest-workers.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), 'utf8')

describe('workerEnv', () => {
  it('hands the cap to vitest when the host shell names no count', () => {
    expect(workerEnv(2, {})).toEqual({ VITEST_MAX_WORKERS: '2' })
    expect(workerEnv(UNIT_WORKERS, {})).toEqual({ VITEST_MAX_WORKERS: String(UNIT_WORKERS) })
  })

  it('hands nothing when the run keeps its config\'s count', () => {
    expect(workerEnv(null, {})).toEqual({})
  })

  it.each(['6', '1', '50%', ' 4 '])('lets the host shell\'s %j win over the cap', (asked) => {
    expect(workerEnv(2, { VITEST_MAX_WORKERS: asked })).toEqual({ VITEST_MAX_WORKERS: asked.trim() })
    expect(workerEnv(null, { VITEST_MAX_WORKERS: asked })).toEqual({ VITEST_MAX_WORKERS: asked.trim() })
  })

  it.each(['', '  ', 'many', '-2', '2.5', '--maxWorkers=4'])('ignores a host value that is no count: %j', (asked) => {
    expect(workerEnv(2, { VITEST_MAX_WORKERS: asked })).toEqual({ VITEST_MAX_WORKERS: '2' })
    expect(workerEnv(null, { VITEST_MAX_WORKERS: asked })).toEqual({})
  })
})

describe('the caps', () => {
  // Four sessions side by side, each with a unit or filtered run going: at these
  // caps they ask for about as many cores as the machine has, not several times more.
  it('stay small enough for four sessions at once', () => {
    expect(FILTERED_FE_WORKERS).toBeGreaterThanOrEqual(1)
    expect(FILTERED_FE_WORKERS).toBeLessThanOrEqual(2)
    expect(UNIT_WORKERS).toBeGreaterThanOrEqual(1)
    expect(UNIT_WORKERS).toBeLessThanOrEqual(4)
  })
})

describe('the runners that take no lock run under a cap', () => {
  it('bin/test-unit caps every run', () => {
    expect(read('bin/test-unit.ts')).toMatch(/env: workerEnv\(UNIT_WORKERS\)/)
  })

  // Nothing queues a unit run, whole or filtered: the runner reaches for
  // nothing but these modules, none of which holds a lock, so `test-unit` and
  // `test-unit <spec>` alike start at once, beside any suite that holds the
  // machine. A lock module imported here, by any name, fails this case.
  it('bin/test-unit takes no lock, in any form', () => {
    const runner = read('bin/test-unit.ts')
    const imported = [...runner.matchAll(/^import .* from '([^']+)'$/gm)].map(m => m[1])
    expect(imported).toEqual(['node:process', './lib/docker.js', './lib/install-freshness.js', './lib/ui.js', './lib/vitest-workers.js'])
  })
})
