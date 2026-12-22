import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readAppFile } from '../app.js'
import { acquireHostLock, acquireSuiteLock, hasFlock, lockFileFor, MACHINE_LOCK_FILE, machineLockFor, SKIP_LOCKS_VAR, skipLocksVarFor, slotLockFor } from '../host-lock.js'
import { isFilteredRun } from '../vitest-args.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const helper = fileURLToPath(new URL('../host-lock.ts', import.meta.url))
const app = readAppFile(repoRoot).name

describe('lockFileFor', () => {
  it('gives the main checkout slot 0 and each slot its own file, named after the app', () => {
    expect(lockFileFor(null)).toBe(`/tmp/${app}-verify-slot-0.lock`)
    expect(lockFileFor(2)).toBe(`/tmp/${app}-verify-slot-2.lock`)
    expect(lockFileFor(1)).not.toBe(lockFileFor(2))
  })

  it('keeps the machine\'s lock apart from every slot\'s', () => {
    expect(MACHINE_LOCK_FILE).toBe(`/tmp/${app}-verify-machine.lock`)
    for (const slot of [null, 1, 2])
      expect(lockFileFor(slot)).not.toBe(MACHINE_LOCK_FILE)
  })

  it('never gives two apps the same lock file', () => {
    const files = (name: string) => [machineLockFor(name), ...[null, 1, 2, 3, 4].map(slot => slotLockFor(name, slot))]
    const pairs = [['brain', 'brain2'], ['a', 'ab'], [app, 'other'], ['x1', 'x']]
    for (const [one, two] of pairs) {
      const theirs = new Set(files(two!))
      for (const file of files(one!))
        expect(theirs.has(file), `${one} and ${two} share ${file}`).toBe(false)
    }
    expect(machineLockFor('brain')).toBe('/tmp/brain-verify-machine.lock')
    expect(slotLockFor('brain', 3)).toBe('/tmp/brain-verify-slot-3.lock')
  })

  it('refuses a name that is no app\'s name', () => {
    expect(() => machineLockFor('../etc')).toThrow(/lowercase letters and digits/)
    expect(() => slotLockFor('Brain', 1)).toThrow(/lowercase letters and digits/)
  })
})

describe('the variable that skips the locks', () => {
  it('carries the app\'s name in capitals', () => {
    expect(SKIP_LOCKS_VAR).toBe(`${app.toUpperCase()}_NO_HOST_LOCK`)
    expect(skipLocksVarFor('brain')).toBe('BRAIN_NO_HOST_LOCK')
    expect(skipLocksVarFor('brain')).not.toBe(skipLocksVarFor('brain2'))
  })
})

describe('isFilteredRun', () => {
  it.each([
    [[], false],
    [['--reporter', 'verbose'], false],
    [['--reporter=dot', '--project', 'server'], false],
    [['test/server/services/note.service.test.ts'], true],
    [['note.service'], true],
    [['-t', 'creates a note'], true],
    [['--testNamePattern=creates'], true],
    [['--changed'], true],
    [['--changed=HEAD~1'], true],
    // A value-taking flag's value is not a test filter, so these full runs
    // take the lock.
    [['--hookTimeout', '60000'], false],
    [['--hook-timeout', '60000'], false],
    [['--testTimeout', '30000'], false],
    [['--teardownTimeout', '10000'], false],
    [['--bail', '1'], false],
    [['--environment', 'node'], false],
    [['--sequence.seed', '42'], false],
    [['--sequence.shuffle', 'true'], false],
    [['--maxConcurrency', '2'], false],
    [['--silent', 'passed-only'], false],
    [['--exclude', 'test/server/slow/**'], false],
    [['-r', 'test'], false],
    [['--hookTimeout=60000', '--bail', '1'], false],
    [['--someFutureFlag', '5'], false],
    // …and a path after a value flag still narrows the run.
    [['--hookTimeout', '60000', 'test/server/services/note.service.test.ts'], true],
    [['--bail', '1', 'note.service'], true],
    [['--hookTimeout=60000', 'note.service'], true],
  ])('%j → %s', (argv, filtered) => {
    expect(isFilteredRun(argv)).toBe(filtered)
  })
})

/**
 * A second process that takes the lock the real way: `node --import tsx` on a
 * script that imports the helper, prints LOCKED once it holds the lock, and
 * then holds it for `holdMs` (or until killed).
 */
function spawnHolder(file: string, strategy: string, holdMs: number | 'forever', dir: string): Promise<ChildProcess> {
  const script = path.join(dir, `holder-${strategy}-${holdMs}.mjs`)
  fs.writeFileSync(script, [
    `import { acquireHostLock } from ${JSON.stringify(helper)}`,
    `const release = await acquireHostLock('holder', { file: ${JSON.stringify(file)}, strategy: ${JSON.stringify(strategy)}, log: () => {} })`,
    `console.log('LOCKED')`,
    `setInterval(() => {}, 1000)`,
    holdMs === 'forever' ? '' : `setTimeout(() => { release(); process.exit(0) }, ${holdMs})`,
  ].join('\n'))
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr!.on('data', (c: Buffer) => { err += c.toString() })
    child.stdout!.once('data', () => resolve(child))
    child.once('exit', code => reject(new Error(`holder exited with ${code} before locking: ${err}`)))
  })
}

const strategies = (['excl', 'flock'] as const).filter(s => s !== 'flock' || hasFlock())

describe.each(strategies)('acquireHostLock (%s)', (strategy) => {
  let dir: string
  let file: string
  const children: ChildProcess[] = []
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-lock-'))
    file = path.join(dir, 'verify.lock')
  })
  afterEach(() => {
    for (const child of children.splice(0))
      child.kill('SIGKILL')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('takes a free lock at once and a second take waits for the release', async () => {
    const lines: string[] = []
    const first = await acquireHostLock('first', { file, strategy, log: l => lines.push(l) })
    expect(lines).toEqual([])
    let second: (() => void) | null = null
    const pending = acquireHostLock('second', { file, strategy, log: l => lines.push(l) }).then((r) => { second = r })
    await new Promise(r => setTimeout(r, 700))
    expect(second).toBeNull()
    expect(lines[0]).toMatch(new RegExp(`held by pid ${process.pid} \\(first in `))
    first()
    await pending
    expect(second).not.toBeNull()
    expect(lines[1]).toMatch(/acquired after/)
    second!()
  }, 20_000)

  it('queues behind another process and names it', async () => {
    const holder = await spawnHolder(file, strategy, 1500, dir)
    children.push(holder)
    // Listen before waiting: under `excl` the waiter polls every 500 ms, so the
    // holder has usually exited by the time the lock is ours, and a listener
    // attached then never hears it.
    const exited = new Promise(r => holder.once('exit', r))
    const lines: string[] = []
    const start = Date.now()
    const release = await acquireHostLock('waiter', { file, strategy, log: l => lines.push(l) })
    const waited = Date.now() - start
    release()
    expect(waited).toBeGreaterThan(800)
    expect(lines[0]).toMatch(new RegExp(`Queued: the verify lock is held by pid ${holder.pid} \\(holder in `))
    // The holder released the lock, then exited cleanly.
    expect(await exited).toBe(0)
  }, 20_000)

  it('is released when the holder dies without cleaning up', async () => {
    const holder = await spawnHolder(file, strategy, 'forever', dir)
    children.push(holder)
    holder.kill('SIGKILL')
    const start = Date.now()
    const release = await acquireHostLock('waiter', { file, strategy, log: () => {} })
    release()
    expect(Date.now() - start).toBeLessThan(5000)
  }, 20_000)

  it('skips the lock under <APP>_NO_HOST_LOCK=1', async () => {
    const first = await acquireHostLock('first', { file, strategy, log: () => {} })
    const release = await acquireHostLock('second', { file, strategy, env: { [SKIP_LOCKS_VAR]: '1' }, log: () => {} })
    release()
    first()
  })
})

describe.each(strategies)('acquireSuiteLock (%s)', (strategy) => {
  let dir: string
  let machineFile: string
  const slotFile = (n: number) => path.join(dir, `slot-${n}.lock`)
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-lock-'))
    machineFile = path.join(dir, 'machine.lock')
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('holds the machine\'s lock and the slot\'s, and gives both back', async () => {
    const release = await acquireSuiteLock('suite', { file: slotFile(1), machineFile, strategy, log: () => {} })
    expect(fs.existsSync(`${machineFile}.owner`)).toBe(true)
    expect(fs.existsSync(`${slotFile(1)}.owner`)).toBe(true)
    release()
    expect(fs.existsSync(`${machineFile}.owner`)).toBe(false)
    expect(fs.existsSync(`${slotFile(1)}.owner`)).toBe(false)
    const again = await acquireSuiteLock('suite', { file: slotFile(1), machineFile, strategy, log: () => {} })
    again()
  }, 20_000)

  it('makes a suite in another slot wait, and leaves that slot\'s check alone', async () => {
    const first = await acquireSuiteLock('first', { file: slotFile(1), machineFile, strategy, log: () => {} })
    const lines: string[] = []
    let second: (() => void) | null = null
    const pending = acquireSuiteLock('second', { file: slotFile(2), machineFile, strategy, log: l => lines.push(l) }).then((r) => { second = r })
    await new Promise(r => setTimeout(r, 700))
    expect(second).toBeNull()
    expect(lines[0]).toMatch(new RegExp(`Queued: the machine's suite lock is held by pid ${process.pid} \\(first in `))
    // The queued suite holds no slot lock yet, so a `check` in its slot runs at once.
    const check = await acquireHostLock('check', { file: slotFile(2), strategy, log: l => lines.push(l) })
    expect(lines).toHaveLength(1)
    check()
    first()
    await pending
    expect(second).not.toBeNull()
    expect(lines[1]).toMatch(/Machine's suite lock acquired after/)
    second!()
  }, 20_000)

  it('waits for a check that holds its own slot', async () => {
    const check = await acquireHostLock('check', { file: slotFile(1), strategy, log: () => {} })
    const lines: string[] = []
    let suite: (() => void) | null = null
    const pending = acquireSuiteLock('suite', { file: slotFile(1), machineFile, strategy, log: l => lines.push(l) }).then((r) => { suite = r })
    await new Promise(r => setTimeout(r, 700))
    expect(suite).toBeNull()
    expect(lines[0]).toMatch(/Queued: the verify lock is held by pid/)
    check()
    await pending
    suite!()
  }, 20_000)

  it('skips both locks under <APP>_NO_HOST_LOCK=1', async () => {
    const first = await acquireSuiteLock('first', { file: slotFile(1), machineFile, strategy, log: () => {} })
    const release = await acquireSuiteLock('second', { file: slotFile(1), machineFile, strategy, env: { [SKIP_LOCKS_VAR]: '1' }, log: () => {} })
    release()
    first()
  })
})
