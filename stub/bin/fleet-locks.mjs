// The app's verification locks as jTicket's Fleet page reads them: the
// `locks` command of the app's fleet record
// (contract: GET http://localhost:43000/api/fleet/contract, "Locks").
//
//   node bin/fleet-locks.mjs
//
// Reads bin/lib/host-lock.ts's locks from the outside and never takes one:
// it runs `ps` (and `lsof` for a script started by a relative path) and reads
// the locks' `.owner` files, nothing more.
//
//   - Every run that holds or wants a lock has a `flock -x <file> sh -c …`
//     helper process. The holder's has a child (the exec'd `cat`), a waiter's
//     has none. The helper's start is when the run asked for the lock, its
//     child's when it got it.
//   - The helper's parent is the script (`…/<checkout>/bin/<name>.ts args`),
//     which names the command and the checkout it runs in.
//   - A holder's current step is the youngest `bin/<x>.ts` script below it
//     (verification-sweep runs each suite as one).
//   - Without flock(1), host-lock.ts writes the holder's pid into the lock
//     file itself; that holder is read from it, and its waiters, which only
//     sleep and retry, cannot be seen.
//
// flock(1) wakes any waiter when a lock frees, not the oldest, so every lock
// reports `order: "any"`.
//
// The locks are the app's own: the machine lock and the slot locks 0 to 4,
// named after the app in app.json, always listed, held or not. A helper on
// any other file — another app's lock — is not looked at.
//
// Plain node, with no import from bin/lib: jTicket polls it every few seconds,
// so it must start fast, with no TypeScript loader.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const APP_NAME = /^[a-z][a-z0-9]*$/
// The environments (bin/lib/app.ts's `ENVIRONMENTS`) and the flock helper's
// command line (bin/lib/host-lock.ts's `flockArgs`), restated: the reader
// imports nothing. bin/lib/__tests__/fleet-locks.test.ts fails when either,
// or a lock file's name below, differs from its source.
const SLOTS = [0, 1, 2, 3, 4]
export const HELPER = /^\S*flock\s+-x\s+(\S+)\s+sh\s+-c\b/
// A script by its absolute path (`./stubapp check`, a sweep's suites) names its checkout;
// one run by a relative path (`bin/check.ts` typed in a sandbox) is placed by its working directory.
const SCRIPT = /(\/\S+)\/bin\/([\w.-]+)\.ts(?:\s+(.*))?$/
const RELATIVE_SCRIPT = /(?:^|\s)(?:\.\/)?bin\/([\w.-]+)\.ts(?:\s+(.*))?$/
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/

const iso = ms => new Date(ms).toISOString()

/** The app's name from app.json at the repo root, the directory above bin/. */
export function readAppName(rootDir) {
  const name = JSON.parse(fs.readFileSync(`${rootDir}/app.json`, 'utf8')).name
  if (typeof name !== 'string' || !APP_NAME.test(name))
    throw new Error(`app.json's name must be lowercase letters and digits, starting with a letter; got ${JSON.stringify(name)}.`)
  return name
}

/** The app's lock files, as bin/lib/host-lock.ts names them, the machine's first. */
export function lockFiles(app) {
  return [
    {
      file: `/tmp/${app}-verify-machine.lock`,
      id: 'machine',
      name: 'Machine suite lock',
      about: 'One whole test suite at a time on this machine (a full test-be or test-fe, verification-sweep), whatever the slot. Taken before the slot\'s lock.',
    },
    ...SLOTS.map(n => ({
      file: `/tmp/${app}-verify-slot-${n}.lock`,
      id: `slot-${n}`,
      name: n === 0 ? 'Main checkout verify lock' : `Slot ${n} verify lock`,
      about: `check, and whole suites once they hold the machine lock, in ${n === 0 ? 'the main checkout' : `slot ${n}`} and the sandboxes cut in it, one at a time.`,
    })),
  ]
}

/** `ps -o pid=,ppid=,lstart=,command=` output as processes; lstart is the start to the second, the same on every read. */
export function parsePs(text, now = Date.now()) {
  return text.split('\n')
    .map(line => PS_LINE.exec(line))
    .filter(Boolean)
    .map(m => ({ pid: Number(m[1]), ppid: Number(m[2]), startedAt: new Date(m[3]).getTime() || now, command: m[4] }))
}

/**
 * The locks, from what was read: `procs` (parsePs), `readFile(path)` (a file's
 * text, or null), `cwdOf(pid)` (a process's working directory, or ''), and
 * `alive(pid)`.
 */
export function readLocks({ app, procs, readFile, cwdOf, alive }) {
  const byPid = new Map(procs.map(p => [p.pid, p]))
  const kids = new Map()
  for (const p of procs) {
    if (!kids.has(p.ppid))
      kids.set(p.ppid, [])
    kids.get(p.ppid).push(p)
  }
  const owner = (file) => {
    try { return JSON.parse(readFile(`${file}.owner`) ?? 'null') }
    catch { return null }
  }

  const script = (p, withDir = false) => {
    if (!p)
      return null
    const abs = SCRIPT.exec(p.command)
    if (abs)
      return { dir: abs[1], name: abs[2], args: (abs[3] ?? '').trim() }
    const rel = RELATIVE_SCRIPT.exec(p.command)
    return rel ? { dir: withDir ? cwdOf(p.pid) : '', name: rel[1], args: (rel[2] ?? '').trim() } : null
  }

  // The youngest bin/ script below a run, the suite a sweep is on, with when its outermost process began.
  const stepOf = (pid, own) => {
    const seen = []
    const walk = (at) => {
      for (const c of kids.get(at) ?? []) {
        if (HELPER.test(c.command))
          continue
        const s = script(c)
        if (s && s.name !== own)
          seen.push({ name: s.name, startedAt: c.startedAt })
        walk(c.pid)
      }
    }
    walk(pid)
    if (!seen.length)
      return null
    const youngest = seen.reduce((a, b) => (b.startedAt > a.startedAt ? b : a))
    return { name: youngest.name, startedAt: Math.min(...seen.filter(s => s.name === youngest.name).map(s => s.startedAt)) }
  }

  const locks = lockFiles(app).map(l => ({ ...l, order: 'any', holder: null, waiting: [] }))
  const byFile = new Map(locks.map(l => [l.file, l]))

  for (const helper of procs) {
    const m = HELPER.exec(helper.command)
    const lock = m && byFile.get(m[1])
    if (!lock)
      continue
    const parent = byPid.get(helper.ppid)
    const s = script(parent, true)
    const o = owner(lock.file)
    const own = o?.pid === helper.ppid
    const run = {
      pid: helper.ppid,
      command: (s ? `${s.name}${s.args ? ` ${s.args}` : ''}` : own ? String(o.cmd ?? '') : parent?.command ?? '').slice(0, 200),
      dir: s?.dir || (own ? String(o.cwd ?? '') : ''),
      queuedAt: iso(helper.startedAt),
    }
    const child = (kids.get(helper.pid) ?? [])[0]
    if (child) {
      const step = stepOf(helper.ppid, s?.name)
      lock.holder = { ...run, acquiredAt: iso(Math.max(child.startedAt, helper.startedAt)), step: step?.name ?? '', stepStartedAt: step ? iso(step.startedAt) : '' }
    }
    else {
      lock.waiting.push(run)
    }
  }

  // Without flock: the lock file holds the holder's pid while it is held.
  for (const lock of locks) {
    if (lock.holder)
      continue
    const pid = Number((readFile(lock.file) ?? '').trim())
    if (!Number.isInteger(pid) || pid <= 0 || !alive(pid))
      continue
    const o = owner(lock.file)
    const proc = byPid.get(pid)
    const s = script(proc, true)
    const own = o?.pid === pid
    const since = own && Number.isFinite(o.since) ? o.since : proc?.startedAt
    if (!since)
      continue
    const step = stepOf(pid, s?.name)
    lock.holder = {
      pid,
      command: (s ? `${s.name}${s.args ? ` ${s.args}` : ''}` : own ? String(o.cmd ?? '') : proc?.command ?? '').slice(0, 200),
      dir: s?.dir || (own ? String(o.cwd ?? '') : ''),
      queuedAt: iso(proc?.startedAt ?? since),
      acquiredAt: iso(since),
      step: step?.name ?? '',
      stepStartedAt: step ? iso(step.startedAt) : '',
    }
  }

  for (const lock of locks)
    lock.waiting.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))
  return { locks: locks.map(({ file: _file, ...lock }) => lock) }
}

function cwdOf(pid) {
  try {
    const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return out.split('\n').find(l => l.startsWith('n'))?.slice(1) ?? ''
  }
  catch { return '' }
}

function readFile(path) {
  try { return fs.readFileSync(path, 'utf8') }
  catch { return null }
}

function alive(pid) {
  try { process.kill(pid, 0); return true }
  catch (err) { return err.code === 'EPERM' }
}

function main() {
  const app = readAppName(fileURLToPath(new URL('..', import.meta.url)))
  const ps = execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })
  process.stdout.write(`${JSON.stringify(readLocks({ app, procs: parsePs(ps), readFile, cwdOf, alive }))}\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1]))
  main()
