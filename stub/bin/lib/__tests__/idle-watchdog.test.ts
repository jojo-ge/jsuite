import type { WatchedChild } from '../idle-watchdog.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hungAfter } from '../hung-suite.js'
import { exitCodeOf, spawnWatched } from '../idle-watchdog.js'

/**
 * A hung vitest suite would hold its run, and the machine's suite lock, for
 * ever. These specs drive the watchdog with scratch `sh` children: one that keeps printing, one that prints a
 * file and goes silent with a child of its own, and one that ignores SIGTERM.
 *
 * The children are `sh`, not node, because `sh` starts in milliseconds on a loaded
 * host, and a slow start would read as silence.
 */

const IDLE_MS = 600

let dir: string
let started: WatchedChild[]
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-watchdog-'))
  started = []
})
afterEach(() => {
  // A case that failed must not leave its scratch processes behind.
  for (const child of started)
    child.signalGroup('SIGKILL')
  fs.rmSync(dir, { recursive: true, force: true })
})

function watch(script: string, args: string[] = [], opts: { idleMs?: number, killGraceMs?: number } = {}) {
  const chunks: Buffer[] = []
  const child = spawnWatched('sh', ['-c', script, 'sh', ...args], {
    idleMs: opts.idleMs ?? IDLE_MS,
    killGraceMs: opts.killGraceMs,
    onOutput: chunk => chunks.push(chunk),
  })
  started.push(child)
  return { child, output: () => Buffer.concat(chunks).toString('utf8') }
}

/**
 * The size of the file a scratch process appends to for as long as it lives. A
 * size that stays is the proof of its death: in the app container nothing reaps
 * an orphan, so a signal to a killed group still finds its zombies.
 */
const beats = (file: string): number => fs.existsSync(file) ? fs.statSync(file).size : 0

describe('spawnWatched: a child that keeps printing', () => {
  it('runs past the idle limit, and its own exit code comes back', async () => {
    const start = Date.now()
    // 12 lines, 0.1 s apart: twice the idle limit in all, never silent for it.
    const { child, output } = watch('i=0; while [ $i -lt 12 ]; do echo "tick $i"; sleep 0.1; i=$((i+1)); done; exit 3')
    const exit = await child.done

    expect(exit).toEqual({ code: 3, hung: false })
    expect(Date.now() - start).toBeGreaterThan(IDLE_MS)
    expect(output()).toContain('tick 11')
  })

  it('counts stderr as output too', async () => {
    const { child } = watch('i=0; while [ $i -lt 12 ]; do echo "tick $i" >&2; sleep 0.1; i=$((i+1)); done')
    expect(await child.done).toEqual({ code: 0, hung: false })
  })

  it('reports a command that cannot start as a failure, not a hang', async () => {
    const chunks: Buffer[] = []
    const child = spawnWatched(path.join(dir, 'no-such-script'), [], { idleMs: IDLE_MS, onOutput: c => chunks.push(c) })

    expect(await child.done).toEqual({ code: 1, hung: false })
    expect(Buffer.concat(chunks).toString('utf8')).toContain('ENOENT')
    expect(child.signalGroup('SIGTERM')).toBe(false)
  })
})

describe('spawnWatched: a child that goes silent', () => {
  // It prints one finished file, starts a child of its own that appends to a
  // file for as long as it lives, and then says nothing.
  const SILENT = 'echo " ✓  server  test/server/a.test.ts (3 tests) 12ms"; (while :; do echo beat >> "$1"; sleep 0.05; done) & sleep 300'

  it('is killed after the idle limit, with the whole of its process group', async () => {
    const heartbeat = path.join(dir, 'heartbeat')
    const start = Date.now()
    const { child, output } = watch(SILENT, [heartbeat])
    const exit = await child.done

    expect(exit.hung).toBe(true)
    expect(Date.now() - start).toBeGreaterThanOrEqual(IDLE_MS)
    // The grandchild lived until the kill, and is gone after it.
    const atKill = beats(heartbeat)
    expect(atKill).toBeGreaterThan(0)
    await sleep(300)
    expect(beats(heartbeat)).toBe(atKill)
    // What the verdict names.
    expect(`hung after ${hungAfter('vitest', output())}`).toBe('hung after test/server/a.test.ts')
  })

  it('takes the limit it is given', async () => {
    const start = Date.now()
    const { child } = watch('echo started; sleep 300', [], { idleMs: 150 })

    expect((await child.done).hung).toBe(true)
    expect(Date.now() - start).toBeLessThan(IDLE_MS + 5000)
    expect(Date.now() - start).toBeGreaterThanOrEqual(150)
  })

  it('gets SIGKILL after the grace period when it ignores SIGTERM', async () => {
    const heartbeat = path.join(dir, 'heartbeat')
    const start = Date.now()
    // An ignored signal stays ignored in the children, so SIGTERM stops nothing here.
    const { child } = watch('trap "" TERM; echo started; while :; do echo beat >> "$1"; sleep 0.05; done', [heartbeat], { idleMs: 300, killGraceMs: 400 })
    const exit = await child.done

    expect(exit.hung).toBe(true)
    expect(Date.now() - start).toBeGreaterThanOrEqual(300 + 400)
    const atKill = beats(heartbeat)
    await sleep(300)
    expect(beats(heartbeat)).toBe(atKill)
  })
})

describe('spawnWatched: signalGroup', () => {
  it('hands an interrupt to the whole group, and that is not a hang', async () => {
    const heartbeat = path.join(dir, 'heartbeat')
    const { child } = watch('(while :; do echo beat >> "$1"; sleep 0.05; done) & while :; do echo tick; sleep 0.1; done', [heartbeat])
    await expect.poll(() => beats(heartbeat)).toBeGreaterThan(0)

    expect(child.signalGroup('SIGTERM')).toBe(true)
    expect(await child.done).toEqual({ code: 143, hung: false })
    const after = beats(heartbeat)
    await sleep(300)
    expect(beats(heartbeat)).toBe(after)
  })
})

describe('exitCodeOf', () => {
  it('reads an exit status, a signal as 128 plus its number, and a child that never started as 1', () => {
    expect(exitCodeOf({ status: 3, signal: null })).toBe(3)
    expect(exitCodeOf({ status: null, signal: 'SIGTERM' })).toBe(143)
    expect(exitCodeOf({ status: null, signal: 'SIGKILL' })).toBe(137)
    expect(exitCodeOf({ status: null, signal: null })).toBe(1)
  })

  it('never reads an OOM as a pass: SIGABRT (a V8 heap OOM) and a clean exit', () => {
    expect(exitCodeOf({ status: null, signal: 'SIGABRT' })).toBe(134)
    expect(exitCodeOf({ status: 0, signal: null })).toBe(0)
  })
})
