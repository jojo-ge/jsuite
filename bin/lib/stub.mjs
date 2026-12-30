// The parts of `jsuite stub new` that decide something: the questions and how
// they are answered, the name rule, the rename, which files are copied, the
// target rule, the port block, the generated secrets, and the start step that
// follows the copy (its steps, the OrbStack check before the copy, the
// addresses it ends with), and the Nuxt UI option's shape of the files it
// changes (nuxtUiFiles, over bin/stub-nuxt-ui); and, for `jsuite stub unit`,
// whether the stub's own install is current. Plain node, no
// dependencies and no import from jTicket or from stub/ (DOC-305): stub/ holds
// only what is copied into an app.
//
// bin/stub.mjs is the command, and every check runs before its first write.
// Everything it writes itself goes through the functions named here, in the
// order a run reaches them:
//   - writeNote: the note, written first, right after the checks and before
//     the copy, then again as each step finishes;
//   - the write steps: copyStub, writeAppFile, writeEnv and gitInit, which
//     also puts the note's line in the repo's own exclude file (excludeNote);
//   - stageAll: the index, staged for the smoke test's guards and again for
//     the commit;
//   - firstCommit: the first commit;
//   - removeNote: the note, and its line in the exclude file (unexcludeNote),
//     once the run has finished.
// The start step's writes between those — node_modules, `.env`'s derived
// values, the stack — the smoke test's and the jTicket step's are the app's
// own runner's.
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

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
 * Whether the repo in `target/.git` has a commit on any ref: 'none', 'some',
 * or 'unreadable' when `.git` is not a folder git can read as a repo.
 */
export function repoCommits(target) {
  const gitDir = path.join(target, '.git')
  if (!fs.statSync(gitDir).isDirectory()) return 'unreadable'
  const res = spawnSync('git', ['--git-dir', gitDir, 'rev-list', '-n', '1', '--all'], { encoding: 'utf8' })
  if (res.error || res.status !== 0) return 'unreadable'
  return res.stdout.trim() === '' ? 'none' : 'some'
}

/**
 * What is wrong with `target` as the folder an app is made in, or null: it
 * must not exist yet, be an empty folder, or hold only a `.git` with no
 * commits (DOC-305) — that `.git` is kept, with its branch. A folder holding
 * the wizard's note file is a run to continue (readNote), whatever else it
 * holds. Any other content is refused, so nothing already there is ever
 * overwritten.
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
  if (!entries.length) return null
  if (hasNote(target)) {
    try {
      readNote(target)
      return null
    } catch (error) {
      return `${target} holds the wizard's ${NOTE_FILE}, but ${error.message}; it cannot be continued.`
    }
  }
  let why = `already has content (${entries.slice(0, 3).join(', ')}${entries.length > 3 ? ', …' : ''})`
  if (entries.join() === '.git') {
    const commits = repoCommits(target)
    if (commits === 'none') return null
    why = commits === 'some' ? 'holds a git repo with commits' : 'holds a .git that git cannot read as a repo'
  }
  return `${target} ${why}; give a new or empty folder, or one holding only a .git with no commits.`
}

/** Whether `to` exists and `same(to)` holds; false when nothing is there. */
function alreadyThere(to, same) {
  try {
    fs.lstatSync(to)
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  return same(to)
}

/**
 * Copy `files` (relative to `stubDir`) into `target` as they are in the working
 * tree, renamed for `name` in their contents and their paths. Binary files are
 * copied unchanged; file modes are kept, so the runner stays executable; a
 * symlink is made again with its link text renamed. A path already holding
 * exactly what would be written is left as it is — a copy that stopped part
 * way is continued — and any other file there is never overwritten: the copy
 * fails on it. A file `overrides` holds (keyed by its path under `stubDir`) is
 * written with that body in place of its own, renamed already: the Nuxt UI
 * option's shape of it (nuxtUiFiles). Returns the target paths copied,
 * relative to `target`.
 */
export function copyStub(stubDir, files, target, name, overrides = new Map()) {
  const written = []
  for (const rel of files) {
    const from = path.join(stubDir, rel)
    const toRel = renameText(rel, name)
    const to = path.join(target, toRel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    const stat = fs.lstatSync(from)
    if (stat.isSymbolicLink()) {
      const link = renameText(fs.readlinkSync(from), name)
      if (!alreadyThere(to, (at) => fs.lstatSync(at).isSymbolicLink() && fs.readlinkSync(at) === link)) fs.symlinkSync(link, to)
    } else {
      const buffer = fs.readFileSync(from)
      const body = overrides.get(rel) ?? (isBinary(buffer) ? buffer : Buffer.from(renameText(buffer.toString('utf8'), name)))
      if (!alreadyThere(to, (at) => fs.lstatSync(at).isFile() && fs.readFileSync(at).equals(body))) {
        fs.writeFileSync(to, body, { flag: 'wx' })
        fs.chmodSync(to, stat.mode & 0o7777)
      }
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

/**
 * Create the app's `.env` from its `.env.example` with generated secrets. An
 * `.env` already there — written by a run that stopped before noting it — is
 * kept as it is, never overwritten; the keys filled are then none.
 */
export function writeEnv(target) {
  const file = path.join(target, '.env')
  if (fs.existsSync(file)) return []
  const example = path.join(target, '.env.example')
  const { text, filled } = envWithSecrets(fs.existsSync(example) ? fs.readFileSync(example, 'utf8') : '')
  fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 })
  return filled
}

/**
 * A fresh git repo in `target`, on `main`, unless the target already held one
 * (an empty repo, as targetProblem lets through): that one is kept as it is,
 * on its own branch. Nothing is committed. Either way the repo's own
 * exclude file then ignores the wizard's note (excludeNote). Answers whether
 * a repo was made.
 */
export function gitInit(target) {
  const made = !fs.existsSync(path.join(target, '.git'))
  if (made) execFileSync('git', ['init', '--quiet', '--initial-branch=main', target], { stdio: ['ignore', 'ignore', 'pipe'] })
  excludeNote(target)
  return made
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

/** The name in a codebase's committed JSON file, or null when it has none. */
export function readName(root) {
  try {
    const { name } = JSON.parse(fs.readFileSync(path.join(root, APP_FILE), 'utf8'))
    return typeof name === 'string' && name ? name : null
  } catch {
    return null
  }
}

/**
 * What the codebases jTicket has registered hold, read from each one's
 * committed JSON file: `bases` (base → its folder) and `names` (app name → its
 * folder). `null` when jTicket does not answer. Never writes. A folder the
 * wizard is continuing a run in may be among them, holding the app.json the
 * first run wrote: the wizard leaves its own folder out (samePath).
 */
export async function registeredApps(jticketUrl, { timeoutMs = 3000 } = {}) {
  let body
  try {
    const res = await fetch(`${jticketUrl.replace(/\/$/, '')}/api/repos`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    body = await res.json()
  } catch {
    return null
  }
  const bases = new Map()
  const names = new Map()
  for (const repo of Array.isArray(body?.repos) ? body.repos : []) {
    if (typeof repo?.path !== 'string') continue
    const base = readBase(repo.path)
    if (base !== null && !bases.has(base)) bases.set(base, repo.path)
    const name = readName(repo.path)
    if (name !== null && !names.has(name)) names.set(name, repo.path)
  }
  return { bases, names }
}

// ── The questions (TICK-1683) ───────────────────────────────────────────────
// The wizard asks four things, in this order — the name, the folder, "Add
// Nuxt UI?" and the port block — and each has a flag; a run with every flag
// asks nothing and never reads stdin. A question asked of a stdin that ends
// before it is answered is refused, naming the flag that answers it, so an
// unattended run that left one out stops before it writes.

/** The wizard's questions, in the order it asks them, each with the flag that answers it. */
export const QUESTIONS = [
  { key: 'name', prompt: 'App name: ', flag: '--name <name>, or the name after `new`' },
  { key: 'dir', prompt: 'Folder for the app: ', flag: '--dir <folder>' },
  { key: 'nuxtUi', prompt: 'Add Nuxt UI? [y/N] ', flag: '--nuxt-ui or --no-nuxt-ui' },
  { key: 'base', prompt: (proposed) => `Port block base [${proposed}]: `, flag: '--base <n>, or --base first for the block proposed' },
]

/** The question asked when jTicket does not answer, before the four; no is the default. */
export const WITHOUT_JTICKET = { key: 'withoutJticket', prompt: 'Go on without those checks? [y/N] ', flag: '--without-jticket' }

/** What the wizard says, once, when jTicket does not answer. */
export function jticketDownNotice(jticketUrl) {
  return `jTicket does not answer at ${jticketUrl}, so two things cannot be checked: the port blocks of apps that are stopped, and whether another codebase already uses the name. Going on takes the port block from what listens on it alone.`
}

/** A yes-or-no answer: true, false, or null when it is neither. An empty answer is the default. */
export function yesNo(answer, byDefault = false) {
  const a = answer.trim().toLowerCase()
  if (a === '') return byDefault
  if (a === 'y' || a === 'yes') return true
  if (a === 'n' || a === 'no') return false
  return null
}

/** A typed folder, with a leading `~` taken as the home folder. */
export function expandHome(dir, home = process.env.HOME || '') {
  if (dir === '~') return home
  if (dir.startsWith('~/')) return path.join(home, dir.slice(2))
  return dir
}

/**
 * A line reader over `input` that asks on `output`: `ask(prompt)` writes the
 * prompt and answers the next line, or null once `input` has ended. stdin is
 * read only from the first question on, so a run that asks nothing never
 * touches it. `close()` lets the process exit.
 */
export function lineAsker(input = process.stdin, output = process.stdout) {
  let rl = null
  const lines = []
  const waiting = []
  let ended = false
  const open = () => {
    if (rl) return
    rl = createInterface({ input, terminal: false })
    rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)))
    rl.on('close', () => {
      ended = true
      for (const resolve of waiting.splice(0)) resolve(null)
    })
  }
  // A terminal echoes what is typed; a pipe does not, so the line is ended here.
  const endLine = (line) => {
    if (!input.isTTY) output.write('\n')
    return line
  }
  return {
    async ask(prompt) {
      output.write(prompt)
      open()
      if (lines.length) return endLine(lines.shift())
      if (ended) return endLine(null)
      return new Promise((resolve) => waiting.push(resolve)).then(endLine)
    },
    close() {
      rl?.close()
    },
  }
}

/** The text a question is asked with; the port block's names the block proposed. */
export function promptText(question, proposed = '…') {
  return typeof question.prompt === 'function' ? question.prompt(proposed) : question.prompt
}

/** The one line a question nobody answered is refused with. */
export function unanswered(question) {
  return `no answer to "${promptText(question).trim()}"; give ${question.flag} to run without asking.`
}

/** A question's answer refused, in one line: what the person did not answer, or answered wrong. */
export class AnswerRefused extends Error {}

/**
 * The answer to `question`: `given` — the flag's value — when it is not
 * undefined, else what is typed at `asker`, trimmed. Refused when the input
 * ends before an answer.
 */
export async function answer(asker, question, given, proposed) {
  if (given !== undefined) return given
  const typed = await asker.ask(promptText(question, proposed))
  if (typed === null) throw new AnswerRefused(unanswered(question))
  return typed.trim()
}

/** A yes-or-no question's answer, no by default: `given` when it is not undefined, else what is typed. */
export async function answerYesNo(asker, question, given) {
  if (given !== undefined) return given
  const yes = yesNo(await answer(asker, question))
  if (yes === null) throw new AnswerRefused(`answer y or n to "${promptText(question).trim()}".`)
  return yes
}

// ── The start step (TICK-1652) ──────────────────────────────────────────────
// After the copy, `new` starts the app it made, through the app's own runner:
// the frozen install, `env` (the values app.json decides, over the secrets
// already in .env), `up`, and `db-seed`, which migrates and seeds.

/** The app service's place in its environment's ten ports (stub/bin/lib/app.ts's SERVICES). */
export const APP_PORT_OFFSET = 0

/**
 * The writes, in order, each with the name the note and a failure use: the
 * copy (with the Nuxt UI option's files in it when `overrides` holds them,
 * so they are in before the install), app.json, .env and the git repo. What
 * they made is put on `made`
 * (`copied`, `secrets`, `madeRepo`) as each runs.
 */
export function writeSteps({ stubDir, files, target, name, base, overrides }, made = {}) {
  return [
    { step: 'copy', run: () => (made.copied = copyStub(stubDir, files, target, name, overrides)) },
    { step: 'app.json', run: () => writeAppFile(target, name, base) },
    { step: '.env', run: () => (made.secrets = writeEnv(target)) },
    { step: 'git repo', run: () => (made.madeRepo = gitInit(target)) },
  ]
}

/**
 * The start step's commands, in order, each with the name a failure reports.
 * Run from the app's folder, and every one after the install is the app's own
 * runner's: the wizard holds no compose service name or flag of the stub's
 * (TICK-1923). With `appOnly`, the `app` container is started alone after the
 * install and `env` — the runner's `up --app-only`, so no database, no Caddy
 * and no seed — for a smoke test of suites that only exec into it (jStub's
 * own test, at its light level). Its step has a name of its own, so a run
 * continued without it still starts the whole stack.
 */
export function startSteps(name, { appOnly = false } = {}) {
  const runner = `./${name}`
  return [
    { step: 'install', cmd: 'pnpm', args: ['install', '--frozen-lockfile'] },
    { step: 'env', cmd: runner, args: ['env'] },
    ...(appOnly
      ? [{ step: 'app container', cmd: runner, args: ['up', '--app-only'] }]
      : [
          { step: 'up', cmd: runner, args: ['up'] },
          { step: 'migrate and seed', cmd: runner, args: ['db-seed'] },
        ]),
  ]
}

/**
 * Runs the steps one after another in `cwd`, and stops at the first that
 * fails. A step is a command — `{ step, cmd, args }`, run in `cwd` with its
 * output on this terminal, under `env` when the step has one, after its
 * `before` (a write the command needs, which throws when it fails) — or a
 * write — `{ step, run }`, a function that throws when it fails. A step whose
 * name is in `done` is passed over, and `onDone(step)` is told of each that
 * finishes, before the next starts — one that throws fails the step. Answers
 * `{ step, status, command, error }` for the step that failed, or null when
 * every one passed. Nothing is undone.
 */
export function runSteps(steps, cwd, { done = [], onDone = () => {}, spawn = spawnSync, log = (line) => process.stdout.write(`${line}\n`) } = {}) {
  for (const { step, cmd, args, run, before, env } of steps) {
    if (done.includes(step)) continue
    if (run) {
      try {
        run()
      } catch (error) {
        return { step, status: null, command: null, error: error.message }
      }
    } else {
      const command = [cmd, ...args].join(' ')
      log(`\n→ ${step}: ${command}`)
      try {
        before?.()
      } catch (error) {
        return { step, status: null, command: null, error: error.message }
      }
      const res = spawn(cmd, args, { cwd, stdio: 'inherit', ...(env ? { env } : {}) })
      if (res.error || res.status !== 0) return { step, status: res.status ?? null, command, error: res.error?.message }
    }
    try {
      onDone(step)
    } catch (error) {
      return { step, status: null, command: null, error: `it finished, but could not be noted (${error.message})` }
    }
  }
  return null
}

/** The one line a failed step ends the run with. */
export function stepFailure(failed, target) {
  return `the ${failed.step} step failed: ${failureWhy(failed)}. Nothing was deleted; the app is in ${target}. Run the same command again to continue from that step.`
}

/** What went wrong with a failed step: a write's error, or how its command ended. */
function failureWhy({ command, status, error }) {
  if (command === null) return error
  if (error) return `\`${command}\` could not run (${error})`
  if (status === null) return `\`${command}\` was killed`
  return `\`${command}\` exited ${status}`
}

// ── Continuing a run (TICK-1684) ────────────────────────────────────────────
// The wizard notes each step it finishes in a file in the target folder that
// git ignores by the wizard's own rule (DOC-305; excludeNote). A folder
// holding that note is a run to continue: the same command again passes over
// the steps the note has and goes on from the first that is not there. There
// is no resume command or flag. The note holds the answers the first run was
// given, so a continued run asks only the name and the folder, and is refused
// when a flag says otherwise. The wizard removes it once it has finished.

/**
 * The note's name in the target folder. Nothing under stub/ names it (DOC-305:
 * nothing there is the wizard's): the wizard ignores it itself, in the repo's
 * own `.git/info/exclude` while the note lives (excludeNote), and leaves it out
 * of every `git add` it runs (stageAll).
 */
export const NOTE_FILE = '.jstub-wizard.json'

/** The exclude file's line for the note: the note at the repo's top, and nothing else. */
const NOTE_EXCLUDE = `/${NOTE_FILE}`

/** The repo's own exclude file in `target`, or null when `target` holds no repo of its own (never a repo it sits inside). */
function excludeFile(target) {
  if (!fs.existsSync(path.join(target, '.git'))) return null
  const res = spawnSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return res.status === 0 ? path.resolve(target, res.stdout.trim()) : null
}

/**
 * Ignore the note in the repo's own exclude file — never committed, never in
 * the app — so `git status`, and the app's own tools that list untracked files
 * (`--exclude-standard`), pass it over while the wizard runs. Kept once.
 */
export function excludeNote(target) {
  const file = excludeFile(target)
  if (!file) return
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (text.split('\n').includes(NOTE_EXCLUDE)) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${NOTE_EXCLUDE}\n`)
}

/** Take the note's line back out of the repo's exclude file, leaving every other line as it was. */
function unexcludeNote(target) {
  const file = excludeFile(target)
  if (!file || !fs.existsSync(file)) return
  const text = fs.readFileSync(file, 'utf8')
  const kept = text.split('\n').filter((line) => line !== NOTE_EXCLUDE).join('\n')
  if (kept !== text) fs.writeFileSync(file, kept)
}

/**
 * A note for a new run: the answers the steps are made with, the smoke test
 * and start it chose (TICK-1685: a continued run may not narrow its gate, so
 * an app red at the smoke test is never committed), the jSuite commit it is
 * made from (read now, at the copy, so the commit names the stub that was
 * copied), and no step done.
 */
export function newNote({ name, base, nuxtUi, smoke = null, appOnly = false, from }) {
  return { name, base, nuxtUi, smoke, appOnly, from, done: [] }
}

/** Whether `dir` holds the wizard's note file, readable or not. */
export function hasNote(dir) {
  return fs.existsSync(path.join(dir, NOTE_FILE))
}

/**
 * The note in `target`, or null when it has none. Throws, with what is wrong
 * in a few words, when the file is there but is not a note the wizard wrote.
 */
export function readNote(target) {
  let text
  try {
    text = fs.readFileSync(path.join(target, NOTE_FILE), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw new Error(`it cannot be read (${error.message})`)
  }
  let note
  try {
    note = JSON.parse(text)
  } catch {
    throw new Error('it is not JSON')
  }
  if (!note || typeof note !== 'object' || nameProblem(note.name) || baseProblem(note.base) || typeof note.nuxtUi !== 'boolean'
    || !Array.isArray(note.done) || !note.done.every((step) => typeof step === 'string'))
    throw new Error('it does not hold a name, a port base, the Nuxt UI answer and the steps done')
  // Every note the wizard writes holds all three (newNote): one without is not the wizard's.
  const { smoke, appOnly, from } = note
  if (!(smoke === null || (Array.isArray(smoke) && smoke.every((s) => SWEEP_SUITES.includes(s))))
    || typeof appOnly !== 'boolean'
    || !(typeof from?.sha === 'string' && typeof from.dirty === 'boolean'))
    throw new Error('its smoke test, start or jSuite commit is not one the wizard writes')
  return { name: note.name, base: note.base, nuxtUi: note.nuxtUi, smoke, appOnly, from, done: [...note.done] }
}

/** Write the note into `target`, making the folder when it is not there yet. */
export function writeNote(target, note) {
  fs.mkdirSync(target, { recursive: true })
  fs.writeFileSync(path.join(target, NOTE_FILE), `${JSON.stringify(note, null, 2)}\n`)
}

/** Remove the note once the wizard has finished, and its line in the repo's exclude file; the one file it ever removes, and only its own. */
export function removeNote(target) {
  fs.rmSync(path.join(target, NOTE_FILE), { force: true })
  unexcludeNote(target)
}

/** Whether `a` and `b` are one folder, links followed (on macOS /tmp is /private/tmp). */
export function samePath(a, b) {
  const real = (p) => {
    try {
      return fs.realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }
  return real(a) === real(b)
}

/**
 * What a continued run's flags say against its note, in one line, or null when
 * they agree: a flag left out takes the note's answer; `--base first` takes the
 * block the first run chose. `--smoke` and `--start-app-only`, given, must be
 * the note's: a run red at its smoke test continues on the same gate.
 */
export function noteDisagrees(note, { nuxtUi, base, smoke = null, appOnly = false }) {
  if (nuxtUi !== undefined && nuxtUi !== note.nuxtUi)
    return `Nuxt UI was answered ${note.nuxtUi ? 'yes' : 'no'} when this run began; continue with ${note.nuxtUi ? '--nuxt-ui' : '--no-nuxt-ui'}, or leave the flag out.`
  if (base !== undefined && base !== 'first' && String(base) !== String(note.base))
    return `this run began on the port block from ${note.base}; continue with --base ${note.base}, or leave the flag out.`
  const smokeOf = (suites) => (suites === null ? 'the whole gate' : suites.length ? `--smoke ${suites.join(',')}` : '--smoke none')
  if (smoke !== null && smokeOf(smoke) !== smokeOf(note.smoke))
    return `this run began with ${smokeOf(note.smoke)} as its smoke test, which a continued run keeps; leave --smoke out to continue.`
  if (appOnly && !note.appOnly)
    return 'this run began on the whole stack, which a continued run keeps; leave --start-app-only out to continue.'
  return null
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

// ── The smoke test, the first commit and the jTicket step (TICK-1685) ──────
// After the start step the wizard runs the app's gate once — the smoke test —
// and makes the first commit only when it is green: a red one stops the
// wizard there, unnoted, so the same command again starts at the smoke test
// (DOC-305). The commit's message names the jSuite commit the app was made
// from and the smoke test that ran before it — the whole gate, the suites
// `--smoke` named, or none — so a commit no gate ran on never reads as one
// that passed it (TICK-1922). The last step is the app's own `./<app>
// jticket-setup`; the wizard holds no jTicket logic of its own. It adds no
// remote and pushes nothing.

/** The app sweep's suites (stub/bin/lib/verification-sweep.ts's `SUITES`; stubNew.test.ts holds them in step). */
export const SWEEP_SUITES = ['unit', 'check', 'be', 'fe', 'e2e']

/**
 * What `--smoke <value>` asks for: `{ suites }`, the sweep's suites to run in
 * the sweep's own order — `[]` for `none`, no sweep at all — or `{ problem }`
 * in one line. Left out, the smoke test is the whole gate.
 */
export function parseSmoke(value) {
  if (value === 'none') return { suites: [] }
  const asked = String(value).split(',').map((s) => s.trim()).filter(Boolean)
  const unknown = asked.filter((s) => !SWEEP_SUITES.includes(s))
  if (!asked.length || unknown.length)
    return { problem: `--smoke takes the app sweep's suites, comma-separated (${SWEEP_SUITES.join(', ')}), or none; got ${JSON.stringify(value)}.` }
  return { suites: SWEEP_SUITES.filter((s) => asked.includes(s)) }
}

/**
 * Stage every file the app holds that git does not ignore: the guards judge
 * `git ls-files`, so the gate needs them in the index before the first commit.
 * The note is still in the folder here (it goes only once the wizard has
 * finished), so it is taken back out of the index by name, whatever the
 * app's ignore rules say.
 */
function stageAll(target) {
  git(target, ['add', '-A'])
  git(target, ['rm', '--cached', '--quiet', '--ignore-unmatch', '--', NOTE_FILE])
}

/** The app sweep's arguments for a smoke test: the whole gate (`suites` null), or only `suites`. */
function sweepArgs(suites) {
  return ['verification-sweep', ...(suites === null ? ['--all'] : ['--only', suites.join(',')])]
}

/**
 * The smoke test: the app's gate, run once through its runner — the whole of
 * it (`verification-sweep --all`), or only `suites` — with every file staged
 * first. Null for `suites` `[]`: no smoke test.
 */
export function smokeStep(target, name, suites = null) {
  if (suites !== null && !suites.length) return null
  return {
    step: 'smoke test',
    cmd: `./${name}`,
    args: sweepArgs(suites),
    before: () => stageAll(target),
  }
}

/**
 * The jSuite commit the app is made from: the checkout's HEAD, and whether
 * `stub/` held changes git has not committed — then the app is not that
 * commit's stub alone.
 */
export function jsuiteCommit(root) {
  return {
    sha: git(root, ['rev-parse', 'HEAD']),
    dirty: git(root, ['status', '--porcelain', '--untracked-files=all', '--', 'stub']) !== '',
  }
}

/**
 * The first commit's message: what it is, the jSuite commit the app was made
 * from, and the smoke test that ran before it (`smoke`, the note's: null for
 * the whole gate, the suites `--smoke` named, `[]` for none). A commit the
 * whole gate did not run on says so, in the command that would run it.
 */
export function commitMessage(name, from, smoke) {
  const sweep = (suites) => `\`./${name} ${sweepArgs(suites).join(' ')}\``
  const gate = `the app's whole gate, ${sweep(null)}`
  const ran = smoke === null
    ? gate
    : `${smoke.length ? `${sweep(smoke)} alone (--smoke ${smoke.join(',')})` : 'none (--smoke none)'}; ${gate}, has not run on it`
  return `Make ${name} from jStub\n\nMade by \`jsuite stub new\` from jSuite commit ${from.sha}${from.dirty ? ', with changes under stub/ that commit does not hold' : ''}.\nSmoke test before this commit: ${ran}.\n`
}

/**
 * The first commit: every file the app holds that git does not ignore, under
 * the person's own git identity, with no hook — the app's pre-commit would
 * lint what the smoke test just passed, and gitleaks may not be installed.
 * A commit already there with this message is this one, made by a run that
 * stopped before noting it (the target rule lets in no repo with commits),
 * and it is kept; any other commit there fails the step. Answers the commit
 * and the branch it is on.
 */
export function firstCommit(target, message) {
  if (!hasCommit(target)) {
    stageAll(target)
    git(target, ['commit', '--no-verify', '--quiet', '--file', '-'], message)
  } else if (git(target, ['log', '-1', '--format=%B']) !== message.trim()) {
    throw new Error(`the repo has a commit the wizard did not make (${git(target, ['log', '-1', '--format=%h %s'])}); the app's first commit is the wizard's, so take that commit off the branch and run the same command again`)
  }
  return headCommit(target)
}

/** The repo's HEAD commit and the branch it is on ('' on a detached HEAD). */
export function headCommit(target) {
  const branch = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: target, encoding: 'utf8' })
  return { sha: git(target, ['rev-parse', 'HEAD']), branch: branch.status === 0 ? branch.stdout.trim() : '' }
}

/** Whether the repo in `target` has a HEAD commit. */
function hasCommit(target) {
  return spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: target, stdio: 'ignore' }).status === 0
}

/** The first commit's step, its commit put on `made.commit`; `message()` is asked only when the step runs. */
export function commitStep(target, message, made = {}) {
  return { step: 'commit', run: () => (made.commit = firstCommit(target, message())) }
}

/** The last step: the app's own `./<app> jticket-setup`, against the jTicket the wizard checked. */
export function jticketSetupStep(name, jticketUrl, env = process.env) {
  return { step: 'jticket setup', cmd: `./${name}`, args: ['jticket-setup'], env: { ...env, JTICKET_URL: jticketUrl } }
}

/**
 * The wizard's last line when the jTicket step did not run: it names
 * `./<app> jticket-setup` as the one step left, and why it is left.
 */
export function jticketStepLeft(name, why) {
  return `One step is left: ./${name} jticket-setup, ${why}.`
}

/** `git <args>` in `cwd`, its stdout trimmed; throws with git's own first line when it fails. */
function git(cwd, args, input) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
  if (res.error || res.status !== 0) {
    const why = (res.stderr || res.error?.message || '').trim().split('\n').find(Boolean)
    throw new Error(`\`git ${args.join(' ')}\` ${res.error ? 'could not run' : `exited ${res.status}`}${why ? ` (${why})` : ''}`)
  }
  return res.stdout.trim()
}

// ── The Nuxt UI option (TICK-1686) ──────────────────────────────────────────
// The one switch the stub has (DOC-300): a yes to "Add Nuxt UI?" adds the
// module, its config and its CSS import, and nothing else — the example
// pages, the guards and the tests are the same in both shapes. The option's
// files are kept with the wizard, in bin/stub-nuxt-ui/, not under stub/
// (DOC-305): `option.json` says what changes in which of the stub's files,
// and `pnpm-lock.yaml` is the second committed lockfile, the one the option's
// shape installs from, frozen — no `pnpm add` runs when an app is made. Its
// README says how the option's lines are written, and how to refresh the
// lockfile.

/** The option's folder, beside the wizard: bin/stub-nuxt-ui. */
export const NUXT_UI_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'stub-nuxt-ui')

/** The option's file of changes, and its lockfile, in NUXT_UI_DIR. */
export const NUXT_UI_OPTION = 'option.json'
export const LOCKFILE = 'pnpm-lock.yaml'

/** The stub's file the option adds its dependencies to; its other files take `lines`. */
const PACKAGE_FILE = 'package.json'

/**
 * The option's changes, read from `option.json`: `dependencies`, the packages
 * it adds to the stub's package.json (name → specifier), and `lines`, each a
 * change to one line of one of the stub's files — `{ file, after, add }`
 * puts the `add` lines right after the line `after`, `{ file, drop }` takes
 * the line `drop` out. A line is named whole, its indent included. Throws,
 * saying what is wrong, when the file is not one of these.
 */
export function readNuxtUiOption(dir = NUXT_UI_DIR) {
  let option
  try {
    option = JSON.parse(fs.readFileSync(path.join(dir, NUXT_UI_OPTION), 'utf8'))
  } catch (error) {
    throw new Error(`the Nuxt UI option's ${NUXT_UI_OPTION} in ${dir} cannot be read (${error.message})`)
  }
  const { dependencies, lines } = option ?? {}
  const isText = (v) => typeof v === 'string' && v !== '' && !v.includes('\n')
  if (!dependencies || typeof dependencies !== 'object' || !Object.keys(dependencies).length || !Object.values(dependencies).every(isText)
    || !Array.isArray(lines) || !lines.every((l) => isText(l?.file) && (isText(l.drop) ? l.after === undefined && l.add === undefined
      : isText(l.after) && Array.isArray(l.add) && l.add.length > 0 && l.add.every((a) => typeof a === 'string' && !a.includes('\n')))))
    throw new Error(`the Nuxt UI option's ${NUXT_UI_OPTION} in ${dir} does not hold its dependencies and its lines`)
  return { dependencies, lines }
}

/**
 * The package file's text with `dependencies` added to its `dependencies`,
 * each in its place in the names' order; every other byte as it was. Throws
 * when the text is not the JSON the stub writes (two spaces, a newline at the
 * end), which a rewrite would reformat, or already names one of them.
 */
export function withDependencies(text, dependencies) {
  const pkg = JSON.parse(text)
  if (`${JSON.stringify(pkg, null, 2)}\n` !== text) throw new Error(`the stub's ${PACKAGE_FILE} is not laid out as JSON.stringify lays it out, two spaces, so adding to it would change more than the option's lines`)
  const own = Object.entries(pkg.dependencies ?? {})
  const added = Object.entries(dependencies)
  for (const [dep] of added)
    if (dep in (pkg.dependencies ?? {}) || dep in (pkg.devDependencies ?? {})) throw new Error(`the stub's ${PACKAGE_FILE} names ${dep} already; the Nuxt UI option adds it`)
  // The stub's own names keep their order; each added one goes before the first that sorts after it.
  const merged = []
  for (const entry of own) {
    for (const add of added) if (!merged.includes(add) && add[0] < entry[0]) merged.push(add)
    merged.push(entry)
  }
  for (const add of added) if (!merged.includes(add)) merged.push(add)
  return `${JSON.stringify({ ...pkg, dependencies: Object.fromEntries(merged) }, null, 2)}\n`
}

/**
 * `text` with the option's `lines` for `file` changed in it. Each line a
 * change names must be in the text exactly once, whole: a stub whose file has
 * moved on from the line throws, naming it, so the option never lands
 * somewhere it was not written for.
 */
export function withLines(text, file, lines) {
  let out = text.split('\n')
  for (const change of lines.filter((l) => l.file === file)) {
    const mark = change.drop ?? change.after
    const at = out.flatMap((line, i) => (line === mark ? [i] : []))
    if (at.length !== 1)
      throw new Error(`the Nuxt UI option's line ${JSON.stringify(mark)} is ${at.length ? `in the stub's ${file} ${at.length} times` : `no longer in the stub's ${file}`}; bring bin/stub-nuxt-ui/${NUXT_UI_OPTION} in step with it`)
    out = change.drop !== undefined ? out.toSpliced(at[0], 1) : out.toSpliced(at[0] + 1, 0, ...change.add)
  }
  return out.join('\n')
}

/**
 * The option's shape of the stub's files for the app `name`: the stub's
 * package.json with the option's dependencies added, each file `lines` names
 * with its lines changed, and the option's own lockfile in place of the
 * stub's — each body renamed, keyed by its path under `stubDir`, for
 * copyStub's `overrides`. Every other file of the stub is copied as it is.
 * Throws, in one line, when the option no longer fits the stub.
 */
export function nuxtUiFiles(stubDir, name, dir = NUXT_UI_DIR) {
  const { dependencies, lines } = readNuxtUiOption(dir)
  const stubText = (rel) => {
    try {
      return renameText(fs.readFileSync(path.join(stubDir, rel), 'utf8'), name)
    } catch (error) {
      throw new Error(`the Nuxt UI option changes ${rel}, which the stub has no readable file at (${error.message})`)
    }
  }
  const files = new Map()
  files.set(PACKAGE_FILE, Buffer.from(withDependencies(stubText(PACKAGE_FILE), dependencies)))
  for (const file of [...new Set(lines.map((l) => l.file))]) {
    if (file === PACKAGE_FILE || file === LOCKFILE) throw new Error(`the Nuxt UI option's lines may not change ${file}`)
    files.set(file, Buffer.from(withLines(stubText(file), file, lines)))
  }
  // The option's lockfile replaces the stub's: the stub must have one to replace.
  stubText(LOCKFILE)
  let lockfile
  try {
    lockfile = fs.readFileSync(path.join(dir, LOCKFILE), 'utf8')
  } catch (error) {
    throw new Error(`the Nuxt UI option's ${LOCKFILE} cannot be read (${error.message})`)
  }
  files.set(LOCKFILE, Buffer.from(renameText(lockfile, name)))
  return files
}

// ── The stub's own install (`jsuite stub unit`) ─────────────────────────────

/** Pnpm's copy of the lockfile it last installed from, in the folder it installed in. */
export const INSTALLED_LOCKFILE = 'node_modules/.pnpm/lock.yaml'

/**
 * Whether the install in the stub's folder is the one its lockfile describes:
 * pnpm's copy holds the same bytes as the lockfile, until the lockfile moves.
 * False when nothing is installed; throws when the folder has no lockfile.
 * An app holds its container's install to the same rule, in
 * stub/bin/lib/install-freshness.ts, which this file does not import (above):
 * a change to one is a change to both.
 */
export function installMatchesLockfile(stubDir) {
  const lockfile = fs.readFileSync(path.join(stubDir, LOCKFILE))
  const installed = path.join(stubDir, INSTALLED_LOCKFILE)
  return fs.existsSync(installed) && lockfile.equals(fs.readFileSync(installed))
}
