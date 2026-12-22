// The parts of `jsuite stub new` that decide something: the name rule, the
// rename, which files are copied, the target rule, the port block, the
// generated secrets, and the start step that follows the copy (its steps, the
// OrbStack check before the copy, the addresses it ends with). Plain node, no
// dependencies and no import from jTicket or from stub/ (DOC-305): stub/ holds
// only what is copied into an app.
//
// bin/stub.mjs is the command; everything it writes itself goes through
// copyStub, writeAppFile, writeEnv and gitInit, and every check runs before the
// first of them. The start step's writes after those — node_modules, `.env`'s
// derived values, the stack — are the app's own runner's.
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'

/** The stub's own name, in its one lowercase form. The rename replaces it and its two other forms. */
export const PLACEHOLDER = 'stubapp'

/** The block layout of DOC-303: 100 ports from a multiple of 100, from 21000 to 42900. */
export const BLOCK_SIZE = 100
export const BASE_MIN = 21000
export const BASE_MAX = 42900

/** The app's committed JSON file: its name and its port base. */
export const APP_FILE = 'app.json'

const APP_NAME = /^[a-z][a-z0-9]*$/

/** What is wrong with an app's name, in one line, or null when it can be used (DOC-303). */
export function nameProblem(name) {
  if (typeof name !== 'string' || !APP_NAME.test(name))
    return `The app's name must be lowercase letters and digits, starting with a letter; got ${JSON.stringify(name) ?? String(name)}.`
  if (name === 'tnt') return 'The app\'s name cannot be "tnt": trythings has it.'
  return null
}

/** What is wrong with a port base, in one line, or null when it starts a block. */
export function baseProblem(base) {
  if (typeof base !== 'number' || !Number.isInteger(base) || base % BLOCK_SIZE !== 0 || base < BASE_MIN || base > BASE_MAX)
    return `The port base must be a multiple of ${BLOCK_SIZE} from ${BASE_MIN} to ${BASE_MAX}; got ${JSON.stringify(base) ?? String(base)}.`
  return null
}

/** The name's three forms, keyed by the placeholder form each replaces. */
export function nameForms(name) {
  return {
    [PLACEHOLDER]: name,
    [PLACEHOLDER.toUpperCase()]: name.toUpperCase(),
    [PLACEHOLDER[0].toUpperCase() + PLACEHOLDER.slice(1)]: name[0].toUpperCase() + name.slice(1),
  }
}

/**
 * `text` with every `stubapp`, `STUBAPP` and `Stubapp` replaced by the name's
 * matching form — one blanket replace, the same for file contents and file
 * names. There is no list of files; any other casing is left as it is.
 */
export function renameText(text, name) {
  const forms = nameForms(name)
  return text.replace(new RegExp(Object.keys(forms).join('|'), 'g'), (form) => forms[form])
}

const UTF8 = new TextDecoder('utf-8', { fatal: true })

/** A file is copied byte for byte, unrenamed, when its first 8000 bytes hold a NUL or it is not UTF-8. */
export function isBinary(buffer) {
  if (buffer.subarray(0, 8000).includes(0)) return true
  try {
    UTF8.decode(buffer)
    return false
  } catch {
    return true
  }
}

/**
 * The files git knows under `stubDir`, relative to it: tracked files and new
 * files that are not ignored, as `git ls-files --cached --others
 * --exclude-standard` lists them. A tracked file deleted from the working tree
 * is not there to copy and is left out.
 */
export function stubFiles(stubDir) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], {
    cwd: stubDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const seen = new Set()
  const files = []
  for (const rel of out.split('\0')) {
    if (!rel || seen.has(rel)) continue
    seen.add(rel)
    let stat
    try {
      stat = fs.lstatSync(path.join(stubDir, rel))
    } catch {
      continue
    }
    if (stat.isFile() || stat.isSymbolicLink()) files.push(rel)
  }
  return files.sort()
}

/**
 * What is wrong with `target` as the folder an app is made in, or null: it must
 * not exist yet, or be an empty folder. A folder with anything in it — a `.git`
 * included — is refused, so nothing already there is ever overwritten.
 */
export function targetProblem(target) {
  let stat
  try {
    stat = fs.statSync(target)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    return `Cannot read ${target}: ${error.message}`
  }
  if (!stat.isDirectory()) return `${target} is a file, not a folder.`
  const entries = fs.readdirSync(target)
  if (entries.length) return `${target} already has content (${entries.slice(0, 3).join(', ')}${entries.length > 3 ? ', …' : ''}); give a new or empty folder.`
  return null
}

/**
 * Copy `files` (relative to `stubDir`) into `target` as they are in the working
 * tree, renamed for `name` in their contents and their paths. Binary files are
 * copied unchanged; file modes are kept, so the runner stays executable; a
 * symlink is made again with its link text renamed. Returns the target paths
 * written, relative to `target`.
 */
export function copyStub(stubDir, files, target, name) {
  const written = []
  for (const rel of files) {
    const from = path.join(stubDir, rel)
    const toRel = renameText(rel, name)
    const to = path.join(target, toRel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    const stat = fs.lstatSync(from)
    if (stat.isSymbolicLink()) {
      fs.symlinkSync(renameText(fs.readlinkSync(from), name), to)
    } else {
      const buffer = fs.readFileSync(from)
      fs.writeFileSync(to, isBinary(buffer) ? buffer : renameText(buffer.toString('utf8'), name), { flag: 'wx' })
      fs.chmodSync(to, stat.mode & 0o7777)
    }
    written.push(toRel)
  }
  return written
}

/** Write `portBase` into the app's committed JSON file, keeping its other keys. */
export function writeAppFile(target, name, portBase) {
  const file = path.join(target, APP_FILE)
  const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  fs.writeFileSync(file, `${JSON.stringify({ ...current, name, portBase }, null, 2)}\n`)
}

/** The base in a codebase's committed JSON file, or null when it has none or it doesn't start a block. */
export function readBase(root) {
  try {
    const { portBase } = JSON.parse(fs.readFileSync(path.join(root, APP_FILE), 'utf8'))
    return baseProblem(portBase) ? null : portBase
  } catch {
    return null
  }
}

/** A key the wizard generates a value for: a password or a secret. */
const SECRET_KEY = /(?:PASSWORD|SECRET)$/
const ENV_LINE = /^(\s*(?:export\s+)?)([A-Z_][A-Z0-9_]*)=(.*)$/

/**
 * `.env` text from `.env.example` text: every `*_PASSWORD` or `*_SECRET` key
 * left empty there gets a fresh random value; every other line is kept. The
 * values the app derives from app.json are its own runner's to write
 * (`./<app> env`), and it keeps these. Returns the text and the keys filled.
 */
export function envWithSecrets(exampleText, secret = () => randomBytes(24).toString('hex')) {
  const filled = []
  const lines = exampleText.split('\n').map((line) => {
    const m = line.match(ENV_LINE)
    if (!m || !SECRET_KEY.test(m[2]) || m[3].trim() !== '') return line
    filled.push(m[2])
    return `${m[1]}${m[2]}=${secret()}`
  })
  return { text: lines.join('\n'), filled }
}

/** Create the app's `.env` from its `.env.example` with generated secrets; refuse to overwrite one. */
export function writeEnv(target) {
  const example = path.join(target, '.env.example')
  const { text, filled } = envWithSecrets(fs.existsSync(example) ? fs.readFileSync(example, 'utf8') : '')
  fs.writeFileSync(path.join(target, '.env'), text, { flag: 'wx', mode: 0o600 })
  return filled
}

/** A fresh git repo in `target`, on `main`. Nothing is committed. */
export function gitInit(target) {
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', target], { stdio: ['ignore', 'ignore', 'pipe'] })
}

/** Every block base, lowest first. */
export function blockBases() {
  const bases = []
  for (let base = BASE_MIN; base <= BASE_MAX; base += BLOCK_SIZE) bases.push(base)
  return bases
}

/** The ports of the block from `base`. */
export function blockPorts(base) {
  return Array.from({ length: BLOCK_SIZE }, (_, i) => base + i)
}

/**
 * The first free block: the lowest base that no registered codebase's committed
 * file holds (`taken`) and on whose ports nothing listens. `listening(base)`
 * answers whether anything listens on that block, and is asked only of the
 * bases `taken` lets through, lowest first. Null when every block is taken.
 */
export async function chooseBase({ taken = new Set(), listening }) {
  for (const base of blockBases()) {
    if (taken.has(base)) continue
    if (!(await listening(base))) return base
  }
  return null
}

/** Whether anything accepts a TCP connection on `port` at `host`. */
export function portListening(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host })
    const done = (answer) => {
      socket.destroy()
      resolve(answer)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Whether anything listens on any port of the block from `base`, on IPv4 or IPv6 loopback. */
export async function blockListening(base) {
  const answers = await Promise.all(
    blockPorts(base).flatMap((port) => [portListening(port, '127.0.0.1'), portListening(port, '::1')]),
  )
  return answers.some(Boolean)
}

/**
 * The bases held by the codebases jTicket has registered, read from each one's
 * committed JSON file; `null` when jTicket does not answer. Never writes.
 */
export async function registeredBases(jticketUrl, timeoutMs = 3000) {
  let body
  try {
    const res = await fetch(`${jticketUrl.replace(/\/$/, '')}/api/repos`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    body = await res.json()
  } catch {
    return null
  }
  const taken = new Map()
  for (const repo of Array.isArray(body?.repos) ? body.repos : []) {
    if (typeof repo?.path !== 'string') continue
    const base = readBase(repo.path)
    if (base !== null && !taken.has(base)) taken.set(base, repo.path)
  }
  return taken
}

// ── The start step (TICK-1652) ──────────────────────────────────────────────
// After the copy, `new` starts the app it made, through the app's own runner:
// the frozen install, `env` (the values app.json decides, over the secrets
// already in .env), `up`, and `db-seed`, which migrates and seeds.

/** The app service's place in its environment's ten ports (stub/bin/lib/app.ts's SERVICES). */
export const APP_PORT_OFFSET = 0

/** The start step's commands, in order, each with the name a failure reports. Run from the app's folder. */
export function startSteps(name) {
  const runner = `./${name}`
  return [
    { step: 'install', cmd: 'pnpm', args: ['install', '--frozen-lockfile'] },
    { step: 'env', cmd: runner, args: ['env'] },
    { step: 'up', cmd: runner, args: ['up'] },
    { step: 'migrate and seed', cmd: runner, args: ['db-seed'] },
  ]
}

/**
 * Runs the steps one after another in `cwd`, their output on this terminal,
 * and stops at the first that fails: `{ step, status, command }` for it, or
 * null when every one passed. Nothing is undone.
 */
export function runSteps(steps, cwd, spawn = spawnSync, log = (line) => process.stdout.write(`${line}\n`)) {
  for (const { step, cmd, args } of steps) {
    const command = [cmd, ...args].join(' ')
    log(`\n→ ${step}: ${command}`)
    const res = spawn(cmd, args, { cwd, stdio: 'inherit' })
    if (res.error || res.status !== 0) return { step, status: res.status ?? null, command, error: res.error?.message }
  }
  return null
}

/** The one line a failed step ends the run with. */
export function stepFailure(failed, target) {
  const how = failed.error ? `could not run (${failed.error})` : failed.status === null ? 'was killed' : `exited ${failed.status}`
  return `the ${failed.step} step failed: \`${failed.command}\` ${how}. Nothing was deleted; the app is in ${target}.`
}

/** Where a started app answers: its `.local` address and its `localhost` port (environment 0). */
export function appAddresses(name, base) {
  return { local: `https://${name}.local`, localhost: `http://localhost:${base + APP_PORT_OFFSET}` }
}

/**
 * Why the app cannot start here, in one line, or null when Docker is
 * OrbStack — the rule of stub/bin/lib/stack.ts's `orbstackProblem`, which
 * `up` applies, asked before the copy so nothing is made that cannot start.
 */
export function orbstackProblem(run = runDocker) {
  const result = run(['info', '--format', '{{.OperatingSystem}}'])
  if (result.status !== 0) {
    const why = (result.stderr || result.stdout || result.error || '').toString().trim().split('\n').find(Boolean)
    return `Docker is not answering${why ? ` (${why})` : ''}. The app needs OrbStack: start it, then run this again, or pass --no-start to make it without starting.`
  }
  const os = result.stdout.trim()
  if (os !== 'OrbStack')
    return `Docker here is ${os ? `"${os}"` : 'not named'}, not OrbStack. The app needs OrbStack, its .local names come from OrbStack's labels; pass --no-start to make it without starting.`
  return null
}

/** One captured `docker <args>` call. */
export function runDocker(args) {
  const res = spawnSync('docker', args, { encoding: 'utf8' })
  return { status: res.error ? null : res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', error: res.error?.message }
}
