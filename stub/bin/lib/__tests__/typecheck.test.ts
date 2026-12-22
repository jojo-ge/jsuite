import { spawnSync } from 'node:child_process'
import { constants } from 'node:os'
import { describe, expect, it } from 'vitest'
import { exitCodeOf, generateTypes, runChecker, runCheckerCaptured, TYPECHECK_HEAP_MB, typecheckEnv } from '../typecheck.js'

// A child that fills the heap until V8 aborts: the same death a type checker
// dies when its program outgrows the heap.
const OOM_CHILD = ['--max-old-space-size=16', '-e', 'const a = []; for (;;) a.push(new Array(1e5).fill(1))']

describe('exitCodeOf', () => {
  it('passes a clean exit through', () => {
    expect(exitCodeOf({ status: 0, signal: null })).toBe(0)
  })

  it('passes a non-zero exit code through', () => {
    expect(exitCodeOf({ status: 2, signal: null })).toBe(2)
  })

  it('turns a SIGABRT death (a V8 heap OOM) into 128 + the signal number', () => {
    expect(exitCodeOf({ status: null, signal: 'SIGABRT' })).toBe(128 + constants.signals.SIGABRT)
  })

  it('turns a SIGKILL death (the kernel OOM killer) into 128 + the signal number', () => {
    expect(exitCodeOf({ status: null, signal: 'SIGKILL' })).toBe(128 + constants.signals.SIGKILL)
  })

  it('fails a child that never started: neither a status nor a signal', () => {
    expect(exitCodeOf({ status: null, signal: null })).toBe(1)
  })
})

describe('runChecker', () => {
  it('returns 0 for a checker that passes', () => {
    expect(runChecker(process.execPath, ['-e', ''], 'ignore')).toBe(0)
  })

  it('returns the exit code of a checker that reports errors', () => {
    expect(runChecker(process.execPath, ['-e', 'process.exit(2)'], 'ignore')).toBe(2)
  })

  it('fails a checker that dies of a heap OOM', () => {
    expect(runChecker(process.execPath, OOM_CHILD, 'ignore')).toBe(128 + constants.signals.SIGABRT)
  })

  it('fails a checker binary that does not exist', () => {
    expect(runChecker('/nonexistent/vue-tsc', [], 'ignore')).toBe(1)
  })
})

describe('runCheckerCaptured', () => {
  it('returns the exit code with stdout and stderr captured', () => {
    const run = runCheckerCaptured(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(2)'])
    expect(run).toEqual({ exitCode: 2, stdout: 'out', stderr: 'err' })
  })

  it('fails a checker that dies of a heap OOM', () => {
    expect(runCheckerCaptured(process.execPath, OOM_CHILD).exitCode).toBe(128 + constants.signals.SIGABRT)
  })

  it('fails a checker binary that does not exist', () => {
    expect(runCheckerCaptured('/nonexistent/vue-tsc', []).exitCode).toBe(1)
  })
})

describe('typecheckEnv', () => {
  it('raises the heap of every node process under it to TYPECHECK_HEAP_MB', () => {
    const res = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(String(require("node:v8").getHeapStatistics().heap_size_limit))'],
      { env: { ...process.env, ...typecheckEnv() }, encoding: 'utf8' },
    )
    expect(res.status).toBe(0)
    // V8 adds young-generation space on top of the old-space cap.
    expect(Number(res.stdout) / 1024 / 1024).toBeGreaterThanOrEqual(TYPECHECK_HEAP_MB)
  })

  it('sits above the ~2 GiB default that ran out on the sandbox', () => {
    expect(TYPECHECK_HEAP_MB).toBeGreaterThan(4096)
  })
})

describe('generateTypes', () => {
  function fakeNuxt(log: string[]) {
    return { close: async () => { log.push('close') } }
  }

  it('runs every step in order, then closes Nuxt', async () => {
    const log: string[] = []
    await generateTypes(fakeNuxt(log), [
      async () => { log.push('writeTypes') },
      async () => { log.push('buildNuxt') },
    ])
    expect(log).toEqual(['writeTypes', 'buildNuxt', 'close'])
  })

  it('closes Nuxt when a step throws, and rethrows the step error', async () => {
    const log: string[] = []
    await expect(generateTypes(fakeNuxt(log), [
      async () => { log.push('writeTypes') },
      async () => { throw new Error('buildNuxt failed') },
      async () => { log.push('never') },
    ])).rejects.toThrow('buildNuxt failed')
    expect(log).toEqual(['writeTypes', 'close'])
  })
})
