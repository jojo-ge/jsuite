// bin/fleet-locks.mjs, jTicket's reader of the app's locks, run as jTicket
// runs it: `node bin/fleet-locks.mjs` in a root with its own app.json. `ps`,
// `lsof` and `flock` are stand-ins on PATH: `ps` prints the processes a case
// sets up, and `flock` records that it was called, which it never may be.
//
// The reader imports nothing from bin/lib, so it restates the lock files'
// names, the flock helper's command line and the environments. The cases here
// take all three from their sources (host-lock.ts, app.ts), and the last
// group holds the reader's own copies to them.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HELPER, lockFiles } from '../../fleet-locks.mjs'
import { ENVIRONMENTS } from '../app.js'
import { flockArgs, machineLockFor, slotLockFor } from '../host-lock.js'

const reader = fileURLToPath(new URL('../../fleet-locks.mjs', import.meta.url))

interface Proc { pid: number, ppid: number, start: string, command: string }
interface Run { pid: number, command: string, dir: string, queuedAt: string }
interface Lock { id: string, name: string, about: string, order: string, holder: (Run & { acquiredAt: string, step: string, stepStartedAt: string }) | null, waiting: Run[] }

const at = (time: string): string => `Thu Dec 24 ${time} 2026`
const iso = (time: string): string => new Date(at(time)).toISOString()

let root: string
let app: string
/** Every lock file of `name`, as host-lock.ts names them: the machine's, then each environment's. */
const sourceLockFiles = (name: string): string[] => [machineLockFor(name), ...ENVIRONMENTS.map(n => slotLockFor(name, n))]
/** The lock file behind one of the reader's ids: `machine`, or `slot-<n>`. */
const lockFile = (id: string): string => id === 'machine' ? machineLockFor(app) : slotLockFor(app, Number(id.slice('slot-'.length)))
/** A flock helper's command line as `ps` prints it: host-lock.ts's own arguments, joined. */
const helperCommand = (file: string): string => ['flock', ...flockArgs(file)].join(' ')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-locks-'))
  app = `lockspec${Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 8)}`
  fs.mkdirSync(path.join(root, 'bin'))
  fs.mkdirSync(path.join(root, 'fake'))
  fs.copyFileSync(reader, path.join(root, 'bin', 'fleet-locks.mjs'))
  fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ name: app, portBase: 21000 }))
  fs.writeFileSync(path.join(root, 'fake', 'ps'), `#!/bin/sh\ncat '${root}/ps.txt'\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'fake', 'lsof'), `#!/bin/sh\nprintf 'p1\\nfcwd\\nn/from/lsof\\n'\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'fake', 'flock'), `#!/bin/sh\necho "$@" >> '${root}/flock-called'\n`, { mode: 0o755 })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  for (const file of sourceLockFiles(app)) {
    fs.rmSync(file, { force: true })
    fs.rmSync(`${file}.owner`, { force: true })
  }
})

/** Runs the reader over these processes: its locks, by id. */
function read(procs: Proc[]): Record<string, Lock> {
  fs.writeFileSync(path.join(root, 'ps.txt'), procs.map(p => `${p.pid} ${p.ppid} ${p.start} ${p.command}`).join('\n'))
  const out = spawnSync('node', [path.join(root, 'bin', 'fleet-locks.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${path.join(root, 'fake')}:${process.env.PATH}` },
  })
  expect(out.stderr).toBe('')
  expect(out.status).toBe(0)
  expect(fs.existsSync(path.join(root, 'flock-called'))).toBe(false)
  const { locks } = JSON.parse(out.stdout) as { locks: Lock[] }
  return Object.fromEntries(locks.map(l => [l.id, l]))
}

const helper = (pid: number, ppid: number, id: string, time: string): Proc =>
  ({ pid, ppid, start: at(time), command: helperCommand(lockFile(id)) })

describe('fleet-locks', () => {
  it('lists the machine lock and slot locks 0 to 4, free, in that order, when nothing runs', () => {
    const locks = read([{ pid: 1, ppid: 0, start: at('09:00:00'), command: '/sbin/init' }])
    expect(Object.keys(locks)).toEqual(['machine', 'slot-0', 'slot-1', 'slot-2', 'slot-3', 'slot-4'])
    for (const lock of Object.values(locks)) {
      expect(lock.holder).toBeNull()
      expect(lock.waiting).toEqual([])
      expect(lock.order).toBe('any')
      expect(lock.name).not.toBe('')
    }
  })

  it('shows a held lock\'s holder: its script, checkout, when it asked, when it got it, and the step it is on', () => {
    const locks = read([
      { pid: 100, ppid: 1, start: at('10:00:00'), command: `node /repo/.worktrees/slot-2/bin/verification-sweep.ts --all` },
      helper(101, 100, 'machine', '10:00:01'),
      { pid: 102, ppid: 101, start: at('10:00:05'), command: 'cat' },
      { pid: 103, ppid: 100, start: at('10:01:00'), command: `node /repo/.worktrees/slot-2/bin/test-be.ts` },
    ])
    expect(locks.machine!.holder).toEqual({
      pid: 100,
      command: 'verification-sweep --all',
      dir: '/repo/.worktrees/slot-2',
      queuedAt: iso('10:00:01'),
      acquiredAt: iso('10:00:05'),
      step: 'test-be',
      stepStartedAt: iso('10:01:00'),
    })
    expect(locks.machine!.waiting).toEqual([])
    expect(locks['slot-2']!.holder).toBeNull()
  })

  it('shows a run behind the holder as waiting, placed by its working directory when started by a relative path', () => {
    const locks = read([
      { pid: 200, ppid: 1, start: at('10:00:00'), command: 'node /repo/bin/check.ts' },
      helper(201, 200, 'slot-0', '10:00:01'),
      { pid: 202, ppid: 201, start: at('10:00:02'), command: 'cat' },
      { pid: 300, ppid: 1, start: at('10:05:00'), command: 'node bin/check.ts --fast' },
      helper(301, 300, 'slot-0', '10:05:01'),
    ])
    expect(locks['slot-0']!.holder).toMatchObject({ pid: 200, command: 'check', dir: '/repo' })
    expect(locks['slot-0']!.waiting).toEqual([{ pid: 300, command: 'check --fast', dir: '/from/lsof', queuedAt: iso('10:05:01') }])
    expect(locks['slot-0']!.order).toBe('any')
  })

  it('looks at no other app\'s lock', () => {
    const locks = read([
      { pid: 400, ppid: 1, start: at('10:00:00'), command: 'node /other/bin/check.ts' },
      { pid: 401, ppid: 400, start: at('10:00:01'), command: helperCommand(machineLockFor('otherapp')) },
      { pid: 402, ppid: 401, start: at('10:00:02'), command: 'cat' },
    ])
    expect(Object.keys(locks)).toHaveLength(6)
    expect(Object.values(locks).every(l => l.holder === null && l.waiting.length === 0)).toBe(true)
  })

  it('reads a holder without flock from the pid in the lock file and its owner file', () => {
    fs.writeFileSync(lockFile('slot-1'), String(process.pid))
    const since = Date.parse(iso('10:10:00'))
    fs.writeFileSync(`${lockFile('slot-1')}.owner`, JSON.stringify({ pid: process.pid, cmd: 'check', cwd: '/repo/.worktrees/slot-1', since }))
    const locks = read([{ pid: process.pid, ppid: 1, start: at('10:09:00'), command: 'vitest' }])
    expect(locks['slot-1']!.holder).toMatchObject({ pid: process.pid, command: 'check', dir: '/repo/.worktrees/slot-1', queuedAt: iso('10:09:00'), acquiredAt: iso('10:10:00') })
  })
})

// A rename in host-lock.ts, another helper command line or a fifth slot in
// app.ts would leave the reader looking at files no run locks: every lock
// would read free while a sweep held it.
describe('fleet-locks, in step with host-lock.ts and app.ts', () => {
  it('names the lock files as host-lock.ts does, one slot lock for each environment of app.ts', () => {
    for (const name of ['stubapp', 'brain'])
      expect(lockFiles(name).map(l => l.file)).toEqual(sourceLockFiles(name))
    expect(lockFiles('brain').map(l => l.id)).toEqual(['machine', ...ENVIRONMENTS.map(n => `slot-${n}`)])
  })

  it('finds the lock file in the command line of the flock helper host-lock.ts spawns', () => {
    for (const file of sourceLockFiles('brain'))
      expect(HELPER.exec(helperCommand(file))?.[1]).toBe(file)
  })
})
