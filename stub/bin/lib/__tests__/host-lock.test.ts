import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readAppFile } from '../app.js'
import { acquireHostLock, acquireSuiteLock, hasFlock, machineLockFor, skipLocksVarFor, slotLockFor } from '../host-lock.js'
import { isFilteredRun } from '../vitest-args.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const helper = fileURLToPath(new URL('../host-lock.ts', import.meta.url))
const app = readAppFile(repoRoot).name
/** The main stack of this app, as the locks read it: the specs that pass a `file` of their own never touch its locks. */
const MAIN = { app: { name: app, portBase: 21000 }, environment: 0 }

describe('slotLockFor', () => {
  it('gives the main checkout slot 0 and each slot its own file, named after the app', () => {
    expect(slotLockFor(app, 0)).toBe(`/tmp/${app}-verify-slot-0.lock`)
    expect(slotLockFor(app, 2)).toBe(`/tmp/${app}-verify-slot-2.lock`)
    expect(slotLockFor(app, 1)).not.toBe(slotLockFor(app, 2))
  })

  it('keeps the machine\'s lock apart from every slot\'s', () => {
    expect(machineLockFor(app)).toBe(`/tmp/${app}-verify-machine.lock`)
    for (const slot of [0, 1, 2])
      expect(slotLockFor(app, slot)).not.toBe(machineLockFor(app))
  })

  it('never gives two apps the same lock file', () => {
    const files = (name: string) => [machineLockFor(name), ...[0, 1, 2, 3, 4].map(slot => slotLockFor(name, slot))]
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
    expect(skipLocksVarFor(app)).toBe(`${app.toUpperCase()}_NO_HOST_LOCK`)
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
    `const release = await acquireHostLock(${JSON.stringify(MAIN)}, 'holder', { file: ${JSON.stringify(file)}, strategy: ${JSON.stringify(strategy)}, log: () => {} })`,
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
    const first = await acquireHostLock(MAIN, 'first', { file, strategy, log: l => lines.push(l) })
    expect(lines).toEqual([])
    let second: (() => void) | null = null
    const pending = acquireHostLock(MAIN, 'second', { file, strategy, log: l => lines.push(l) }).then((r) => { second = r })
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
    const release = await acquireHostLock(MAIN, 'waiter', { file, strategy, log: l => lines.push(l) })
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
    const release = await acquireHostLock(MAIN, 'waiter', { file, strategy, log: () => {} })
    release()
    expect(Date.now() - start).toBeLessThan(5000)
  }, 20_000)

  it('skips the lock under <APP>_NO_HOST_LOCK=1', async () => {
    const first = await acquireHostLock(MAIN, 'first', { file, strategy, log: () => {} })
    const release = await acquireHostLock(MAIN, 'second', { file, strategy, env: { [skipLocksVarFor(app)]: '1' }, log: () => {} })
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
    const release = await acquireSuiteLock(MAIN, 'suite', { file: slotFile(1), machineFile, strategy, log: () => {} })
    expect(fs.existsSync(`${machineFile}.owner`)).toBe(true)
    expect(fs.existsSync(`${slotFile(1)}.owner`)).toBe(true)
    release()
    expect(fs.existsSync(`${machineFile}.owner`)).toBe(false)
    expect(fs.existsSync(`${slotFile(1)}.owner`)).toBe(false)
    const again = await acquireSuiteLock(MAIN, 'suite', { file: slotFile(1), machineFile, strategy, log: () => {} })
    again()
  }, 20_000)

  it('makes a suite in another slot wait, and leaves that slot\'s check alone', async () => {
    const first = await acquireSuiteLock(MAIN, 'first', { file: slotFile(1), machineFile, strategy, log: () => {} })
    const lines: string[] = []
    let second: (() => void) | null = null
    const pending = acquireSuiteLock(MAIN, 'second', { file: slotFile(2), machineFile, strategy, log: l => lines.push(l) }).then((r) => { second = r })
    await new Promise(r => setTimeout(r, 700))
    expect(second).toBeNull()
    expect(lines[0]).toMatch(new RegExp(`Queued: the machine's suite lock is held by pid ${process.pid} \\(first in `))
    // The queued suite holds no slot lock yet, so a `check` in its slot runs at once.
    const check = await acquireHostLock(MAIN, 'check', { file: slotFile(2), strategy, log: l => lines.push(l) })
    expect(lines).toHaveLength(1)
    check()
    first()
    await pending
    expect(second).not.toBeNull()
    expect(lines[1]).toMatch(/Machine's suite lock acquired after/)
    second!()
  }, 20_000)

  it('waits for a check that holds its own slot', async () => {
    const check = await acquireHostLock(MAIN, 'check', { file: slotFile(1), strategy, log: () => {} })
    const lines: string[] = []
    let suite: (() => void) | null = null
    const pending = acquireSuiteLock(MAIN, 'suite', { file: slotFile(1), machineFile, strategy, log: l => lines.push(l) }).then((r) => { suite = r })
    await new Promise(r => setTimeout(r, 700))
    expect(suite).toBeNull()
    expect(lines[0]).toMatch(/Queued: the verify lock is held by pid/)
    check()
    await pending
    suite!()
  }, 20_000)

  it('skips both locks under <APP>_NO_HOST_LOCK=1', async () => {
    const first = await acquireSuiteLock(MAIN, 'first', { file: slotFile(1), machineFile, strategy, log: () => {} })
    const release = await acquireSuiteLock(MAIN, 'second', { file: slotFile(1), machineFile, strategy, env: { [skipLocksVarFor(app)]: '1' }, log: () => {} })
    release()
    first()
  })
})

/**
 * The locks are the stack's: its app's name and its environment come with the
 * context the caller holds (docker.ts `StackContext`), never from app.json at
 * import, so a slot's run never queues on slot 0's lock. The app here is one
 * of the spec's own, so no real run's lock is touched.
 */
describe('the stack a lock is for', () => {
  const name = `lockspec${process.pid}${Math.floor(Math.random() * 1e6)}`
  const slot = (environment: number) => ({ app: { name, portBase: 21000 }, environment })
  const files = () => [machineLockFor(name), ...[0, 1, 2, 3].map(n => slotLockFor(name, n))].flatMap(f => [f, `${f}.owner`])
  afterEach(() => {
    for (const file of files())
      fs.rmSync(file, { force: true })
    vi.doUnmock('../app.js')
    vi.resetModules()
  })

  it('takes the lock of the stack\'s environment, not slot 0\'s', async () => {
    const release = await acquireHostLock(slot(3), 'check', { log: () => {} })
    expect(fs.existsSync(`${slotLockFor(name, 3)}.owner`)).toBe(true)
    expect(fs.existsSync(`${slotLockFor(name, 0)}.owner`)).toBe(false)
    release()
    expect(fs.existsSync(`${slotLockFor(name, 3)}.owner`)).toBe(false)
  }, 20_000)

  it('gives a suite the machine lock of the stack\'s app, then its environment\'s slot lock', async () => {
    const release = await acquireSuiteLock(slot(2), 'suite', { log: () => {} })
    expect(fs.existsSync(`${machineLockFor(name)}.owner`)).toBe(true)
    expect(fs.existsSync(`${slotLockFor(name, 2)}.owner`)).toBe(true)
    expect(fs.existsSync(`${slotLockFor(name, 0)}.owner`)).toBe(false)
    release()
  }, 20_000)

  it('is skipped by the stack\'s app\'s variable', async () => {
    const release = await acquireSuiteLock(slot(1), 'suite', { env: { [skipLocksVarFor(name)]: '1' }, log: () => {} })
    expect(files().filter(f => fs.existsSync(f))).toEqual([])
    release()
  })

  // A bad app.json is `activeStack`'s to refuse, in one line and exit 2. A read
  // at import would throw a stack trace before it could.
  it('reads no app.json when it is imported', async () => {
    vi.resetModules()
    vi.doMock('../app.js', async importOriginal => ({
      ...await importOriginal<typeof import('../app.js')>(),
      readAppFile: () => { throw new Error('app.json: bad') },
    }))
    await expect(import('../host-lock.js')).resolves.toHaveProperty('acquireHostLock')
  })
})
