// The parts of `jsuite stub test` that decide something (TICK-1653, DOC-305):
// where the throwaway apps live, how one is named, the lock that lets one run
// at a time, the record of each app the test made, what removing one deletes,
// and what counts as the placeholder left behind.
//
// Nothing here is imported from the wizard (bin/stub.mjs, bin/lib/stub.mjs):
// the test drives `jsuite stub new` through its flags, as a person would, and
// restates the one rule it needs — the name rule — rather than borrowing it.
//
// What it may delete is held to two places: folders directly under the test's
// root whose name passes the name rule, and the Docker projects named after
// such an app (`<name>`, and `<name>-…` — a name has no hyphen, so that prefix
// matches no other app's projects: its slots' `<name>-slot-<n>` and its
// sandboxes' `<name>-wt-<slug>` among them). A slot goes by the app's own
// `slot destroy` first (`destroySlots`). The one process it stops that it
// did not start itself is a slot's dev server that outlived that, the group
// its pid file in the app's folder names. It writes nothing to jTicket: the calls it makes there
// are GETs. What it takes from jTicket is code — the Fleet contract's two
// check functions (`fleet`, below), and the readers of the guide and the Fleet
// record a made app's `jticket-setup` would send (`jticket`, below), imported,
// never restated.
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { cleanFleetState, parseFleetOutput, type FleetEnvironment } from '../../app/utils/fleet'
import { cleanFleetLocks, type FleetLock } from '../../app/utils/fleetLocks'
import { guideSlotVar, guideVarsSection } from '../../app/utils/fleetSlots'
import { buildFleetRecord } from '../../server/utils/fleet'
import { buildGuide } from '../../server/utils/worktrees'

/** Where every throwaway app is made: the same path from the main checkout and from a worktree. */
export const TEST_ROOT = join(homedir(), 'code', 'jstub-test')

/** The test's own files under the root: the lock and a record per app. Its name can never be an app's. */
export const STATE_DIR = '.jstub-test'

/**
 * The generated app's sweep suites, in its own order, which `--only` picks
 * from (TICK-1666). Restated from the stub's `SUITES` in
 * bin/lib/verification-sweep.ts, not imported; stubTest.test.ts reads that
 * file and holds the two lists in step.
 */
export const SUITES = ['unit', 'check', 'be', 'fe', 'e2e'] as const
export type Suite = (typeof SUITES)[number]

/**
 * The suites that only exec into the app's `app` container and need no
 * database: for them the wizard starts that container alone (`wizardArgs`'s
 * `--start-app-only`).
 * `be` and `e2e` reach the test database (`db-test`; `e2e` from a host dev
 * server Playwright boots), so either one starts the whole stack.
 */
export const APP_ALONE_SUITES: readonly Suite[] = ['unit', 'check', 'fe']

/**
 * The stub test's own checks, beside the app's sweep, which `--only` picks by
 * name as it picks a suite: `slots` makes slot 1 and a sandbox in the app and
 * works them as a person would (`slotSteps`, `sandboxSteps`); `fleet` cuts a
 * sandbox in slot 1 and passes the app's Fleet `state` and `locks` output
 * through jTicket's own `cleanFleetState` and `cleanFleetLocks`
 * (`fleetSteps`, `fleetStateOf`, `fleetLocksOf`); `jticket` reads the
 * calls the app's `jticket-setup` would send, sending none, and passes its
 * guide and Fleet record through jTicket's own readers (`setupCallsOf`,
 * `setupProblems`). The full level runs every one.
 */
export const CHECKS = ['slots', 'fleet', 'jticket'] as const
export type Check = (typeof CHECKS)[number]

/** The name rule of DOC-303: lowercase letters and digits, starting with a letter. */
const APP_NAME = /^[a-z][a-z0-9]*$/

/** Every form of the placeholder, and any other casing of it a rename would miss. */
const PLACEHOLDER = /stubapp/i

const COMPOSE_PROJECT = 'com.docker.compose.project'

export function nameProblem(name: string): string | null {
  if (!APP_NAME.test(name)) return `"${name}" is not an app name: lowercase letters and digits, starting with a letter`
  if (name === 'tnt') return '"tnt" is trythings\''
  if (PLACEHOLDER.test(name)) return `"${name}" holds the placeholder`
  return null
}

/**
 * What a run checks: the full level — `--only` not given — runs the app's
 * whole sweep and every check of the test's own; `--only` runs the suites and
 * the checks it names.
 */
export interface Level {
  full: boolean
  suites: Suite[]
  checks: Check[]
}

/** `--only`'s value: the suites and checks it names, or the full level when it is empty. */
export function parseOnly(value: string | undefined): Level | { problem: string } {
  const asked = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!asked.length) return { full: true, suites: [...SUITES], checks: [...CHECKS] }
  const known: readonly string[] = [...SUITES, ...CHECKS]
  const unknown = asked.filter((s) => !known.includes(s))
  if (unknown.length)
    return { problem: `--only: no suite ${unknown.map((s) => `"${s}"`).join(', ')} in the app's sweep or the test's own checks; the sweep's suites are ${SUITES.join(', ')}, and the test's own ${CHECKS.join(', ')}` }
  return { full: false, suites: SUITES.filter((s) => asked.includes(s)), checks: CHECKS.filter((c) => asked.includes(c)) }
}

/** Whether the level needs the whole stack, migrated and seeded, or only the `app` container. The full level's suites always do; the slots check makes stacks of its own. */
export function wholeStack(level: Level): boolean {
  return level.suites.some((s) => !APP_ALONE_SUITES.includes(s))
}

/** Whether the level runs the app's sweep at all: `--only slots` runs none of it. */
export function sweeps(level: Level): boolean {
  return level.suites.length > 0
}

/** The app's sweep at this level: the whole of it with `--all`, else `--only` those suites. */
export function sweepArgs(level: Level): string[] {
  return ['verification-sweep', ...(level.full ? ['--all'] : ['--only', level.suites.join(',')])]
}

/**
 * One command a run makes in its app: from the app's folder, or from `cwd`
 * under it, with `env` in place of the test's own environment when given.
 */
export interface Step { step: string, cmd: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv }

/**
 * The flags `jsuite stub new` is run with: every question answered — no Nuxt
 * UI (the default shape), the first free block, on without jTicket when it is
 * down — and the jTicket step left out, so the run writes nothing to jTicket
 * (DOC-305). The wizard's own smoke test is the level's sweep: the whole gate
 * at the full level, else `--smoke` with the level's suites (`none` when it
 * names only the test's own checks); and with no suite that needs a database,
 * `--start-app-only` starts the `app` container alone. The wizard then makes
 * the first commit, which the checks after it read: the test commits nothing.
 */
export function wizardArgs(name: string, dir: string, level: Level): string[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  return [
    name, '--dir', dir, '--no-nuxt-ui', '--base', 'first', '--without-jticket', '--no-jticket-setup',
    ...(level.full ? [] : ['--smoke', level.suites.length ? level.suites.join(',') : 'none']),
    ...(wholeStack(level) ? [] : ['--start-app-only']),
  ]
}

// ── The Nuxt UI shape (TICK-1686) ───────────────────────────────────────────
// The stub's one switch (DOC-300): at the full level the test makes a second
// app after the default one, with `--nuxt-ui`, and its smoke test is that
// shape's `check`, `fe` and `e2e` (DOC-305) — the one Playwright spec is the
// check that the page still renders with Nuxt UI's CSS loaded. Its install is
// the wizard's frozen one, from the option's own lockfile, so a lockfile out
// of step with the stub's package.json fails the test there.

/** The Nuxt UI shape's suites, in the sweep's order. */
export const NUXT_UI_SUITES: readonly Suite[] = ['check', 'fe', 'e2e']

/** The option's files in the checkout: kept with the wizard, not under stub/. Read as files, never imported. */
export const NUXT_UI_DIR = join('bin', 'stub-nuxt-ui')

/** The stub's files the option has its own way: its module, its config, its CSS import and its lockfile. */
export const NUXT_UI_FILES = ['layers/ui/app/assets/main.css', 'nuxt.config.ts', 'package.json', 'pnpm-lock.yaml'] as const

/** Whether the level makes the Nuxt UI shape after the default one: the full level only. */
export function makesNuxtUiShape(level: Level): boolean {
  return level.full
}

/**
 * The flags the Nuxt UI shape is made with: those of the default shape at
 * the full level but `--nuxt-ui`, and its smoke test `check`, `fe` and `e2e`
 * on the whole stack (`e2e` reaches the test database).
 */
export function nuxtUiWizardArgs(name: string, dir: string): string[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  return [name, '--dir', dir, '--nuxt-ui', '--base', 'first', '--without-jticket', '--no-jticket-setup', '--smoke', NUXT_UI_SUITES.join(',')]
}

/**
 * The files of the app at `dir` whose bytes are not those of the checkout's
 * stub/ copied for `name` (each one renamed as stubFilesFor renames, in text
 * files — a file with a NUL in its first 8000 bytes or that is not UTF-8 is
 * compared as it is, the wizard's rule restated, not imported). The app's
 * `app.json` is left out: the wizard writes the port base into it in every
 * shape. The Nuxt UI shape's answer is NUXT_UI_FILES, the default shape's
 * none. A file the app lacks counts.
 */
export function filesUnlikeStub(checkout: string, dir: string, name: string): string[] {
  const rename = renamerFor(name)
  const unlike: string[] = []
  for (const rel of stubPaths(checkout)) {
    const from = join(checkout, 'stub', rel)
    if (rel === 'app.json' || lstatSync(from).isSymbolicLink()) continue
    const to = join(dir, rename(rel))
    const body = readFileSync(from)
    const text = body.toString('utf8')
    const expected = body.subarray(0, 8000).includes(0) || !Buffer.from(text, 'utf8').equals(body) ? body : Buffer.from(rename(text))
    if (!existsSync(to) || !readFileSync(to).equals(expected)) unlike.push(rename(rel))
  }
  return unlike.sort()
}

/**
 * The identity the wizard's first commit is made under in the test's app, so
 * the test passes on a machine with no git identity of its own, and unsigned,
 * so a machine that signs commits never waits on a key nobody is there for.
 */
export const COMMIT_IDENTITY: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: 'jstub-test',
  GIT_AUTHOR_EMAIL: 'jstub-test@localhost',
  GIT_COMMITTER_NAME: 'jstub-test',
  GIT_COMMITTER_EMAIL: 'jstub-test@localhost',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'commit.gpgsign',
  GIT_CONFIG_VALUE_0: 'false',
}

/** The app's git history as a person reads it: its commits, newest first, the last one's message, its remotes, and the files its HEAD holds. */
export interface AppHistory { commits: string[], message: string, remotes: string[], files: string[] }

/** Reads the app's history off git, in the app's folder. */
export function appHistory(dir: string): AppHistory {
  const git = (args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).stdout?.trim() ?? ''
  const commits = git(['rev-list', '--all']).split('\n').filter(Boolean)
  return {
    commits,
    message: commits.length ? git(['log', '-1', '--format=%B']) : '',
    remotes: git(['remote']).split('\n').filter(Boolean),
    files: commits.length ? git(['ls-tree', '-r', '--name-only', 'HEAD']).split('\n').filter(Boolean) : [],
  }
}

/**
 * The files a copy of the checkout's stub/ holds for `name`: the files git
 * knows under stub/, tracked or new and not ignored, each path renamed — the
 * placeholder's three forms to the name's (restated, as the name rule is,
 * not borrowed from the wizard). The first commit holds these and no other:
 * nothing the start or the smoke test wrote.
 */
export function stubFilesFor(checkout: string, name: string): string[] {
  return [...new Set(stubPaths(checkout).map(renamerFor(name)))].sort()
}

/** The files git knows under the checkout's stub/, tracked or new and not ignored, that are there: paths under stub/. */
function stubPaths(checkout: string): string[] {
  const res = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], { cwd: join(checkout, 'stub'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return [...new Set(res.stdout.split('\0').filter((f) => f && existsSync(join(checkout, 'stub', f))))]
}

/** Replaces the placeholder's three forms with the name's, in a path or a text. */
function renamerFor(name: string): (text: string) => string {
  const forms: Record<string, string> = { stubapp: name, STUBAPP: name.toUpperCase(), Stubapp: name[0]!.toUpperCase() + name.slice(1) }
  return (text) => text.replace(/stubapp|STUBAPP|Stubapp/g, (form) => forms[form]!)
}

/**
 * What is wrong with the app's first commit, in words: there is exactly one,
 * the wizard's, its message names `jsuiteSha` — the jSuite commit the app was
 * made from — and the app has no remote, so nothing was pushed. Empty when
 * all of that holds.
 */
export function firstCommitProblems(history: AppHistory, jsuiteSha: string): string[] {
  const problems: string[] = []
  if (history.commits.length !== 1) problems.push(`the app has ${history.commits.length} commits, not the wizard's one`)
  if (!history.message.includes(`jSuite commit ${jsuiteSha}`)) problems.push(`the first commit's message does not name jSuite commit ${jsuiteSha}: ${JSON.stringify(history.message)}`)
  if (history.remotes.length) problems.push(`the app has remotes: ${history.remotes.join(', ')}`)
  return problems
}

/** Whether the wizard made the app and its first commit: a slot or a sandbox is a worktree of that commit. */
export function appCommitted(wizardExit: number | null | undefined, history: AppHistory | null): boolean {
  return wizardExit === 0 && history?.commits.length === 1
}

// ── Slots and sandboxes ─────────────────────────────────────────────────────
// The `slots` check (DOC-303's environments, DOC-305's test): slot 1 made
// with the app's own `slot create`, its page read on the slot's `localhost`
// port; then a sandbox, a filtered backend spec run in it with no test
// database URL in the shell, and the sandbox removed with the one teardown
// command its docs name. Slot 1 is left for the run's end, which removes it
// with the app (`removeApp`: the app's own `slot destroy 1`, then whatever
// that left of its dev server and of `<name>-slot-1`).
//
// What the test assumes of the app's layout — a slot's port, its project's
// name, where its dev server's pid is kept — it holds to the app's own
// account, `slot list --json` after `slot create` (`listedSlot`), never to the
// stub's source text.

/** The slot the check makes, and the branch it is made on. */
export const SLOT = 1
export const SLOT_BRANCH = 'jstub-test-slot'
/** The sandbox's branch; already a slug, so its folder and compose project carry it as it is. */
export const SANDBOX_BRANCH = 'jstub-test-sandbox'
/** The backend spec run in the sandbox, filtered to one file. */
export const SANDBOX_SPEC = 'test/server/routes/notes.test.ts'

/** Where environment n's ten ports start, the app's own first (DOC-303: base + 10n + offset, the app at offset 0; the slots check holds it to the port the made app's `slot list --json` reports). */
export function environmentPort(base: number, n: number): number {
  return base + 10 * n
}

/** The compose project of the app's slot n, and of its sandbox on `slug` (`<name>-slot-<n>`, `<name>-wt-<slug>`). */
export function slotProject(name: string, n: number): string {
  return `${name}-slot-${n}`
}
export function sandboxProject(name: string, slug: string): string {
  return `${name}-wt-${slug}`
}

/** The sandbox's folder in the app, cut in the main checkout. */
export const SANDBOX_DIR = join('.worktrees', SANDBOX_BRANCH)

/** `env` with no test database URL: the sandbox's runner must find it in the sandbox's own `.env`. */
export function withoutTestDatabaseUrl(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { DATABASE_URL_TEST: _, ...rest } = env
  return rest
}

/** Making slot 1, as a person would at the app's prompt: it installs, starts, migrates, seeds and serves it. */
export function slotSteps(name: string): Step[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  return [{ step: 'slot create', cmd: `./${name}`, args: ['slot', 'create', String(SLOT), SLOT_BRANCH] }]
}

/**
 * A sandbox's life, as a ticket's session lives it: made in the main
 * checkout, a filtered backend spec run from inside it under `env` with the
 * test database URL taken out, then the one teardown, `slot destroy-sandbox 0`
 * (0: cut in the main checkout), which asks nothing with `--yes --force`.
 */
export function sandboxSteps(name: string, env: NodeJS.ProcessEnv = process.env): Step[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  return [
    { step: 'wt-create', cmd: `./${name}`, args: ['wt-create', SANDBOX_BRANCH] },
    { step: 'test-be in the sandbox', cmd: `./${name}`, args: ['test-be', SANDBOX_SPEC], cwd: SANDBOX_DIR, env: withoutTestDatabaseUrl(env) },
    { step: 'slot destroy-sandbox', cmd: `./${name}`, args: ['slot', 'destroy-sandbox', '0', SANDBOX_BRANCH, '--yes', '--force'] },
  ]
}

// ── The Fleet contract ──────────────────────────────────────────────────────
// The `fleet` check (TICK-1676, DOC-304): a change to jTicket's Fleet contract
// fails jSuite's gate instead of breaking made apps unnoticed. The app's two
// commands a Fleet record names run as jTicket runs them — the argv, from the
// app's root, no shell — and their stdout goes through jTicket's own
// `parseFleetOutput`, then `cleanFleetState` and `cleanFleetLocks`, imported
// from app/utils. Nothing is registered in jTicket: no codebase, no record.

/** The folder of the slot the checks make, under the app (bin/lib/slot.ts's `slotDir`). */
export const SLOT_DIR = join('.worktrees', `slot-${SLOT}`)
/** The sandbox the fleet check cuts inside slot 1, so the state has a child to list. */
export const FLEET_SANDBOX_BRANCH = 'jstub-test-fleet'
/** That sandbox's folder, under the slot's. */
export const FLEET_SANDBOX_DIR = join(SLOT_DIR, '.worktrees', FLEET_SANDBOX_BRANCH)

/**
 * The commands a made app's Fleet record names, run from its root, as the
 * `fleet` check runs them. The `jticket` check holds both to the record the
 * app's own `setupCalls` builds (`setupProblems`): a record whose `state` or
 * `locks` is another command fails it, so the two cannot drift apart.
 */
export const FLEET_STATE_ARGV = ['node_modules/.bin/tsx', 'bin/fleet.ts', 'state'] as const
export const FLEET_LOCKS_ARGV = ['node', 'bin/fleet-locks.mjs'] as const
/**
 * How long jTicket's server waits for each: its own two values, which it and
 * this test both take from the contract modules, never restated. A command
 * slower than this fails on the Fleet page, so it fails here.
 */
export { FLEET_STATE_TIMEOUT_MS } from '../../app/utils/fleet'
export { FLEET_LOCKS_TIMEOUT_MS } from '../../app/utils/fleetLocks'

/** Cutting the sandbox in slot 1, as a ticket's session in the slot would: `wt-create`, run from inside the slot. */
export function fleetSteps(name: string): Step[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  return [{ step: 'wt-create in the slot', cmd: `./${name}`, args: ['wt-create', FLEET_SANDBOX_BRANCH], cwd: SLOT_DIR }]
}

/** One command's run, its stdout apart from its stderr: the contract is read off stdout alone. */
export interface CommandRun extends DockerResult { argv: readonly string[], error?: string }

/** Runs `argv` in `cwd` as jTicket's server does: execFile, no shell, no colour, killed after `timeoutMs`. */
export function runArgv(argv: readonly string[], cwd: string, timeoutMs: number): CommandRun {
  const [cmd, ...args] = argv
  const res = spawnSync(cmd!, args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } })
  const timedOut = (res.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
  const error = timedOut ? `ran past jTicket's ${timeoutMs / 1000}s and was killed` : res.error ? res.error.message : res.signal ? `killed by ${res.signal}` : undefined
  return { argv, status: error ? null : res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', ...(error ? { error } : {}) }
}

type Checked<T> = { ok: true, value: T } | { ok: false, error: string }

/** Why a command named `command` failed, in one message: it could not run, or how it exited and the end of its stderr. */
function failedRun(command: string, run: CommandRun): string {
  return `${command} ${run.error ? `could not run (${run.error})` : `exited ${run.status}`}: ${run.stderr.trim().split('\n').slice(-5).join('\n') || 'no output on stderr'}`
}

/** A run's stdout through jTicket's parse and one of its check functions; why not, in one message, when the command failed, printed no JSON or was refused. */
function throughContract<T>(run: CommandRun, check: string, clean: (input: unknown) => { ok: true } & T | { ok: false, error: string }): Checked<T> {
  const command = run.argv.join(' ')
  if (run.status !== 0) return { ok: false, error: failedRun(`\`${command}\``, run) }
  let parsed: unknown
  try {
    parsed = parseFleetOutput(run.stdout)
  } catch (error) {
    return { ok: false, error: `\`${command}\` printed no JSON jTicket can read: ${error instanceof Error ? error.message : String(error)}` }
  }
  const res = clean(parsed)
  return res.ok ? { ok: true, value: res as T } : { ok: false, error: `jTicket's ${check} refused \`${command}\`'s output: ${res.error}` }
}

/** `fleet state`'s output as jTicket's `cleanFleetState` reads it. */
export function fleetStateOf(run: CommandRun): Checked<FleetEnvironment[]> {
  const res = throughContract<{ environments: FleetEnvironment[] }>(run, 'cleanFleetState', cleanFleetState)
  return res.ok ? { ok: true, value: res.value.environments } : res
}

/** `fleet-locks`'s output as jTicket's `cleanFleetLocks` reads it. */
export function fleetLocksOf(run: CommandRun): Checked<FleetLock[]> {
  const res = throughContract<{ locks: FleetLock[] }>(run, 'cleanFleetLocks', cleanFleetLocks)
  return res.ok ? { ok: true, value: res.value.locks } : res
}

/** Two paths name one folder: equal once each is resolved, when it exists. */
function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }
  return !!a && !!b && real(a) === real(b)
}

/**
 * What the fleet state lacks, in words: the app's main checkout (`kind:
 * main`, at the app's folder), slot `SLOT` on its branch, and inside that
 * slot's environment the sandbox the check cut, as its child on its branch.
 * Each is found by its folder, as a person reads the page. Empty when all
 * three are there.
 */
export function fleetPlacesProblems(environments: FleetEnvironment[], appDir: string): string[] {
  const problems: string[] = []
  const main = environments.find((e) => samePath(e.dir, appDir))
  if (!main) problems.push(`no environment at the main checkout, ${appDir}`)
  else if (main.kind !== 'main' || !main.exists) problems.push(`the main checkout is listed as ${JSON.stringify({ kind: main.kind, exists: main.exists })}, not an existing main`)
  const slotDir = join(appDir, SLOT_DIR)
  const slot = environments.find((e) => samePath(e.dir, slotDir))
  if (!slot) {
    problems.push(`no environment at slot ${SLOT}, ${slotDir}`)
    return problems
  }
  if (slot.kind !== 'slot' || !slot.exists || slot.branch !== SLOT_BRANCH)
    problems.push(`slot ${SLOT} is listed as ${JSON.stringify({ kind: slot.kind, exists: slot.exists, branch: slot.branch })}, not an existing slot on ${SLOT_BRANCH}`)
  const sandboxDir = join(appDir, FLEET_SANDBOX_DIR)
  const child = slot.children.find((c) => samePath(c.dir, sandboxDir))
  if (!child) {
    const elsewhere = environments.find((e) => samePath(e.dir, sandboxDir))
    problems.push(`slot ${SLOT} lists no child at its sandbox, ${sandboxDir}${elsewhere ? ' (it is listed as an environment of its own)' : ''}; its children: ${slot.children.map((c) => c.dir || c.id).join(', ') || 'none'}`)
  } else if (child.kind !== 'sandbox' || child.branch !== FLEET_SANDBOX_BRANCH) {
    problems.push(`slot ${SLOT}'s sandbox is listed as ${JSON.stringify({ kind: child.kind, branch: child.branch })}, not a sandbox on ${FLEET_SANDBOX_BRANCH}`)
  }
  return problems
}

/**
 * The codebases jTicket has registered at the app's folder or inside it —
 * none, after a run that registered nothing — or null when jTicket does not
 * answer. One GET; nothing is written.
 */
export async function registeredUnder(jticketUrl: string, dir: string, get: typeof fetch = fetch): Promise<string[] | null> {
  const paths = await registeredPaths(jticketUrl, get)
  return paths && paths.filter((p) => {
      const rel = relative(dir, p)
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  })
}

// ── What jTicket reads of the app ───────────────────────────────────────────
// The `jticket` check (TICK-1681, DOC-304): a made app's `jticket-setup`
// saves its worktree guide and its Fleet record, and jTicket reads the slot
// variable off the guide's "Project variables" section — the slot gate, Move
// on's slot and a graph run's hand-over all rest on it. A reworded heading or
// a source the app lacks fails nowhere in jTicket: a source that is not there
// hashes as empty and never reads stale. So the check reads the calls the
// app's own `jticket-setup --print` prints — it sends none — and passes the
// guide and the record through jTicket's own `buildGuide`, `buildFleetRecord`,
// `guideSlotVar` and `guideVarsSection`, imported.

/** The slot variable a made app's guide must name (DOC-304). */
export const SLOT_VAR = 'slot_environment'

/**
 * Prints the calls `./<name> jticket-setup` would send, from the app's root:
 * the command itself with `--print`, which prints them as one line of JSON
 * and sends nothing. Called with tsx directly, as the Fleet record's commands
 * are, so the check rests on the app's command and its printed output, never
 * on a module of the app or its source text.
 */
export const SETUP_CALLS_ARGV = ['node_modules/.bin/tsx', 'bin/jticket-setup.ts', '--print'] as const
/** Room for tsx's first compile of the app's lib on a loaded machine; nothing in jTicket runs it, so no timeout of jTicket's applies. */
export const SETUP_CALLS_TIMEOUT_MS = 60_000

/** One call as `jticket-setup --print` prints it; the check reads two, by the steps the command names them: `worktree guide` and `Fleet record`. */
export interface SetupCall { step: string, method: string, path: string, body: Record<string, unknown> }

/** The calls printed by `SETUP_CALLS_ARGV`; why not, in one message, when it failed or printed something else. */
export function setupCallsOf(run: CommandRun): Checked<SetupCall[]> {
  const command = `\`${run.argv.join(' ')}\``
  if (run.status !== 0) return { ok: false, error: failedRun(command, run) }
  let calls: unknown
  try {
    calls = JSON.parse(run.stdout)
  } catch (error) {
    return { ok: false, error: `${command} printed no JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!Array.isArray(calls) || !calls.every((c) => c && typeof c.step === 'string' && c.body && typeof c.body === 'object'))
    return { ok: false, error: `${command} printed no list of calls: ${run.stdout.slice(0, 200)}` }
  return { ok: true, value: calls as SetupCall[] }
}

/**
 * What jTicket would make of the guide and the Fleet record in `calls`, for
 * the app at `appDir`, in words: either refused by jTicket's `buildGuide` or
 * `buildFleetRecord`; the guide's slot variable, as `guideSlotVar` reads it,
 * not `slot_environment`; no "Project variables" heading `guideVarsSection`
 * finds — `guideSlotVar` would read the whole guide instead — or one whose
 * section names another; each source either lists that the app has no
 * file at; and a Fleet record whose `state` or `locks` command is not the one
 * the `fleet` check runs (`FLEET_STATE_ARGV`, `FLEET_LOCKS_ARGV`). Empty when
 * jTicket reads both as the app means them.
 */
export function setupProblems(calls: SetupCall[], appDir: string): string[] {
  const problems: string[] = []
  const at = new Date().toISOString()
  const named = (name: string) => (name ? `\`${name}\`` : 'no slot variable')
  const body = (step: string) => calls.find((c) => c.step === step)?.body
  const missing = (what: string, sources: { path: string, hash: string }[]) =>
    sources.filter((s) => !s.hash).map((s) => `the ${what} lists ${s.path} as a source, and the app has no such file (or cannot read it)`)

  const guideBody = body('worktree guide')
  const guide = guideBody ? buildGuide(appDir, guideBody, at) : null
  if (!guide) problems.push('jticket-setup sends no worktree guide')
  else if (!guide.ok) problems.push(`jTicket's buildGuide refuses the guide: ${guide.error}`)
  else {
    const whole = guideSlotVar(guide.guide.body)
    if (whole !== SLOT_VAR) problems.push(`jTicket's guideSlotVar reads ${named(whole)} off the guide, not \`${SLOT_VAR}\``)
    const section = guideVarsSection(guide.guide.body)
    const inSection = section === null ? null : guideSlotVar(section)
    if (inSection === null) problems.push('the guide has no "Project variables" heading jTicket\'s guideVarsSection finds: jTicket reads the slot variable off the whole guide instead')
    else if (inSection !== SLOT_VAR) problems.push(`the guide's "Project variables" section names ${named(inSection)}, not \`${SLOT_VAR}\``)
    problems.push(...missing('guide', guide.guide.sources))
  }

  const fleetBody = body('Fleet record')
  const fleet = fleetBody ? buildFleetRecord(appDir, fleetBody, at) : null
  if (!fleet) problems.push('jticket-setup sends no Fleet record')
  else if (!fleet.ok) problems.push(`jTicket's buildFleetRecord refuses the Fleet record: ${fleet.error}`)
  else {
    problems.push(...missing('Fleet record', fleet.record.sources))
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((arg, i) => arg === b[i])
    if (!same(fleet.record.state, FLEET_STATE_ARGV)) problems.push(`the Fleet record's state command is \`${fleet.record.state.join(' ')}\`, and the fleet check runs \`${FLEET_STATE_ARGV.join(' ')}\``)
    if (!same(fleet.record.locks, FLEET_LOCKS_ARGV)) problems.push(`the Fleet record's locks command is \`${fleet.record.locks.join(' ')}\`, and the fleet check runs \`${FLEET_LOCKS_ARGV.join(' ')}\``)
  }
  return problems
}

/**
 * Where the stub keeps a slot's dev-server pid file, under the app. The slots
 * check holds the two to the app itself: after `slot create`, the pid
 * `slotServerPids` reads there is the one the app's own `slot list --json`
 * reports (`listedSlot`).
 */
export const SLOT_STATE_DIR = join('.worktrees', '.slots')
export const DEV_PID_FILE = 'dev.pid'

/** The app's own account of its environments, asked for as a person would. */
export function slotListArgv(name: string): string[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  return [`./${name}`, 'slot', 'list', '--json']
}
/** How long `slot list --json` gets: two Docker reads and a few of git's. */
export const SLOT_LIST_TIMEOUT_MS = 60_000

/** What the checks and the cleanup assume of one environment, as the app reports it: its checkout, its compose project, its app's host port, and its dev server's pid (null when none runs). */
export interface ListedSlot { dir: string, project: string, appPort: number | null, devPid: number | null }

/**
 * Environment `n` off a run of `slot list --json`. Why not, in one message,
 * when the command failed, printed something else than a JSON list, or lists
 * no such environment.
 */
export function listedSlot(run: CommandRun, n: number): Checked<ListedSlot> {
  const command = `\`${run.argv.join(' ')}\``
  if (run.status !== 0) return { ok: false, error: failedRun(command, run) }
  let listed: unknown
  try {
    listed = JSON.parse(run.stdout)
  } catch (error) {
    return { ok: false, error: `${command} printed no JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!Array.isArray(listed)) return { ok: false, error: `${command} printed no list of environments: ${run.stdout.slice(0, 200)}` }
  const found = listed.find((e) => e && typeof e === 'object' && e.n === n)
  if (!found) return { ok: false, error: `${command} lists no environment ${n}` }
  const whole = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) ? value : null)
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  return { ok: true, value: { dir: text(found.dir), project: text(found.project), appPort: whole(found.ports?.app), devPid: whole(found.dev?.pid) } }
}

/**
 * Where what the test assumes of slot `SLOT` differs from the app's own
 * account of it, in words: `run` is `slot list --json` after `slot create`
 * in the app at `appDir`, named `name`, on port base `base`. Its folder
 * (`SLOT_DIR`), its compose project (`slotProject`), its app's port
 * (`environmentPort`), and the dev server the cleanup would stop: the pid
 * `slotServerPids` reads off the app's folder, against the one the app
 * reports. Empty when they agree; one message when the app gave no account.
 */
export function slotLayoutProblems(run: CommandRun, appDir: string, name: string, base: number): string[] {
  const listed = listedSlot(run, SLOT)
  if (!listed.ok) return [listed.error]
  const { dir, project, appPort, devPid } = listed.value
  const problems: string[] = []
  if (!samePath(dir, join(appDir, SLOT_DIR))) problems.push(`the app puts slot ${SLOT} at ${dir || 'no folder'}, and the test looks for it at ${join(appDir, SLOT_DIR)}`)
  if (project !== slotProject(name, SLOT)) problems.push(`the app names slot ${SLOT}'s compose project ${project || 'nothing'}, and the test removes ${slotProject(name, SLOT)}`)
  if (appPort !== environmentPort(base, SLOT)) problems.push(`the app serves slot ${SLOT} on port ${appPort ?? 'none'}, and the test reads its page on ${environmentPort(base, SLOT)}`)
  const read = slotServerPids(appDir).map((s) => s.pid)
  if (devPid === null) problems.push(`the app reports no dev server running in slot ${SLOT}`)
  else if (read.length !== 1 || read[0] !== devPid) problems.push(`the app reports slot ${SLOT}'s dev server as pid ${devPid}, and the cleanup reads ${read.length ? read.join(', ') : 'no pid'} off ${join(appDir, SLOT_STATE_DIR)}`)
  return problems
}

/** How long one `slot destroy` gets: it stops a dev server and takes a stack down with its volumes and image. */
export const SLOT_DESTROY_TIMEOUT_MS = 5 * 60_000

/**
 * The app's own teardown of every slot it holds, before anything of it is
 * removed from outside: `./<name> slot destroy <n> --yes --force` for each
 * `.worktrees/slot-<n>` folder, from the app's root, with no terminal, each
 * given `timeoutMs`. So a slot's dev server and stack go as the app's own
 * tooling takes them down, wherever it keeps their state. Nothing runs for an
 * app with no runner or no install yet (a wizard cut short before either):
 * `stopSlotServers` and the projects' removal by label are what is left for
 * that, and for a `slot destroy` that fails or runs out of time. Returns each
 * slot it asked the app to destroy, with the command's exit status (null when
 * it could not run or was stopped).
 */
export function destroySlots(dir: string, name: string, { timeoutMs = SLOT_DESTROY_TIMEOUT_MS }: { timeoutMs?: number } = {}): { slot: number, status: number | null }[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  const worktrees = join(dir, '.worktrees')
  if (!existsSync(join(dir, name)) || !existsSync(join(dir, 'node_modules', '.bin', 'tsx')) || !existsSync(worktrees)) return []
  return readdirSync(worktrees, { withFileTypes: true })
    .flatMap((d) => (d.isDirectory() && /^slot-\d+$/.test(d.name) ? [Number(d.name.slice('slot-'.length))] : []))
    .sort((a, b) => a - b)
    .map((slot) => {
      const res = spawnSync(`./${name}`, ['slot', 'destroy', String(slot), '--yes', '--force'], { cwd: dir, stdio: 'ignore', timeout: timeoutMs })
      return { slot, status: res.error ? null : res.status }
    })
}

/**
 * The app's slot dev servers, read off their pid files,
 * `.worktrees/.slots/slot-<n>/dev.pid`: each `nuxt dev` a slot started on
 * the host, outside Docker, which removing the app's folder and projects
 * would leave running. With each pid, when its file was written.
 */
export function slotServerPids(dir: string): { pid: number, writtenAt: number }[] {
  const state = join(dir, SLOT_STATE_DIR)
  if (!existsSync(state)) return []
  return readdirSync(state)
    .filter((d) => /^slot-\d+$/.test(d))
    .flatMap((d) => {
      const file = join(state, d, DEV_PID_FILE)
      try {
        const pid = Number(readFileSync(file, 'utf8').trim())
        return Number.isInteger(pid) && pid > 1 ? [{ pid, writtenAt: statSync(file).mtimeMs }] : []
      } catch {
        return []
      }
    })
}

/** Process `pid`'s group, or null when there is no such process. */
function groupOf(pid: number): number | null {
  const res = spawnSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' })
  const pgid = Number(res.stdout?.trim())
  return res.status === 0 && Number.isInteger(pgid) && pgid > 0 ? pgid : null
}

/** Whether any process of group `pgid` is left. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return errno(error) === 'EPERM'
  }
}

/** `ps` gives a start to the second, and a pid file is written just after its process starts. */
const START_SLACK_MS = 2_000

/**
 * Whether the group a pid file names is still the one the slot started.
 * Its leader alive: it leads its own group and started before the file was
 * written — a pid handed to a later process is not it. Its leader gone and
 * the group still there (pnpm exited, nuxt or a worker left): the group is
 * the slot's, since no process is given a pid while a group of that id is
 * left.
 */
function slotsGroup({ pid, writtenAt }: { pid: number, writtenAt: number }): boolean {
  const group = groupOf(pid)
  if (group === null) return groupAlive(pid)
  if (group !== pid) return false
  const started = Date.parse(processStart(pid) ?? '')
  return Number.isFinite(started) && started <= writtenAt + START_SLACK_MS
}

/** Blocks for `ms`: removing an app stays one synchronous call, made once the wizard is stopped. */
function pause(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Stops the app's slot dev servers: each `pnpm dev` a slot started leads a
 * process group of its own (pnpm, nuxt, its workers), which is sent SIGTERM,
 * and SIGKILL when it outlives `graceMs`. A pid file whose group is gone, or
 * is no longer the slot's (`slotsGroup`), is passed over: only the group the
 * slot started is signalled. Returns the groups signalled, and any that
 * outlived SIGKILL.
 */
export function stopSlotServers(dir: string, { graceMs = 10_000 }: { graceMs?: number } = {}) {
  const stopped: number[] = []
  const survived: number[] = []
  const goneWithin = (pgid: number, ms: number) => {
    for (const deadline = Date.now() + ms; groupAlive(pgid) && Date.now() < deadline;) pause(50)
    return !groupAlive(pgid)
  }
  for (const server of slotServerPids(dir)) {
    const { pid } = server
    if (!slotsGroup(server)) continue
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      continue
    }
    stopped.push(pid)
    if (goneWithin(pid, graceMs)) continue
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {}
    if (!goneWithin(pid, graceMs)) survived.push(pid)
  }
  return { stopped, survived }
}

/** A fresh candidate name: `jst` and six random letters or digits. */
export function candidateName(random: () => number = Math.random): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let tail = ''
  for (let i = 0; i < 6; i++) tail += chars[Math.floor(random() * chars.length)]
  return `jst${tail}`
}

// ── Docker ──────────────────────────────────────────────────────────────────

export interface DockerResult { status: number | null, stdout: string, stderr: string }
export type Docker = (args: string[]) => DockerResult

export const docker: Docker = (args) => {
  const res = spawnSync('docker', args, { encoding: 'utf8' })
  return { status: res.error ? null : res.status, stdout: res.stdout ?? '', stderr: res.stderr || res.error?.message || '' }
}

function lines(out: string) {
  return out.split('\n').map((l) => l.trim()).filter(Boolean)
}

function must(run: Docker, args: string[]): string {
  const res = run(args)
  if (res.status !== 0) throw new Error(`docker ${args.join(' ')} failed: ${res.stderr.trim() || `exit ${res.status}`}`)
  return res.stdout
}

/** Whether Docker answers at all. */
export function dockerAnswers(run: Docker = docker): boolean {
  return run(['version', '--format', '{{.Server.Version}}']).status === 0
}

/** Every compose project on the machine that still has a container, a volume or a network. */
export function composeProjects(run: Docker = docker): Set<string> {
  const format = `{{.Label "${COMPOSE_PROJECT}"}}`
  return new Set([
    ...lines(must(run, ['ps', '-a', '--format', format])),
    ...lines(must(run, ['volume', 'ls', '--format', format])),
    ...lines(must(run, ['network', 'ls', '--format', format])),
  ])
}

/**
 * Every compose project on the machine that still has an image it built. A
 * slot's image outlives its project: the app's own `slot destroy` removes the
 * slot's containers, volumes and network and keeps the image it built, so
 * `composeProjects` no longer names the slot and only this does.
 */
export function imageProjects(run: Docker = docker): Set<string> {
  const ids = [...new Set(lines(must(run, ['image', 'ls', '-q', '--filter', `label=${COMPOSE_PROJECT}`])))]
  if (!ids.length) return new Set()
  // An image removed since the list fails the inspect, which still prints the rest: what it printed is read.
  return new Set(lines(run(['image', 'inspect', '--format', `{{index .Config.Labels "${COMPOSE_PROJECT}"}}`, ...ids]).stdout))
}

/** The projects named after the app: its main stack `<name>`, and `<name>-…` (its slots and sandboxes). */
export function appProjects(name: string, projects: Iterable<string>): string[] {
  return [...projects].filter((p) => p === name || p.startsWith(`${name}-`)).sort()
}

/** The app's projects with anything of theirs left on the machine: a container, a volume, a network or an image. */
export function appProjectsLeft(name: string, run: Docker = docker): string[] {
  return appProjects(name, new Set([...composeProjects(run), ...imageProjects(run)]))
}

/**
 * Removes one compose project: its containers, the images it built, its
 * volumes and its networks, found by compose's project label — in that order,
 * so the project stays findable by its volumes and networks until its last step.
 */
export function removeProject(project: string, run: Docker = docker) {
  const filter = ['--filter', `label=${COMPOSE_PROJECT}=${project}`]
  const containers = lines(must(run, ['ps', '-aq', ...filter]))
  if (containers.length) must(run, ['rm', '-f', '-v', ...containers])
  const images = [...new Set(lines(must(run, ['image', 'ls', '-q', ...filter])))]
  if (images.length) must(run, ['image', 'rm', '-f', ...images])
  const volumes = lines(must(run, ['volume', 'ls', '-q', ...filter]))
  if (volumes.length) must(run, ['volume', 'rm', '-f', ...volumes])
  const networks = lines(must(run, ['network', 'ls', '-q', ...filter]))
  if (networks.length) must(run, ['network', 'rm', ...networks])
  return { project, containers: containers.length, images: images.length, volumes: volumes.length, networks: networks.length }
}

// ── The lock ────────────────────────────────────────────────────────────────

export interface LockHolder {
  pid: number
  startedAt: string
  /** When the holding process started, as `ps` tells it: a pid reused by another process is not the holder. */
  processStart?: string | null
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** When process `pid` started (`ps -o lstart=`), or null when there is no such process. */
export function processStart(pid: number): string | null {
  const res = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' })
  return res.status === 0 ? res.stdout.trim() || null : null
}

/** Whether the run that wrote the lock is still there: its pid alive, and still the process that took the lock. */
export function holderAlive(holder: LockHolder): boolean {
  if (!holder.pid || !pidAlive(holder.pid)) return false
  return !holder.processStart || processStart(holder.pid) === holder.processStart
}

function stateDir(root: string) {
  return join(root, STATE_DIR)
}

export function lockPath(root: string) {
  return join(stateDir(root), 'lock')
}

function readHolder(file: string): LockHolder | null {
  try {
    const holder = JSON.parse(readFileSync(file, 'utf8'))
    return typeof holder?.pid === 'number' ? holder : null
  } catch {
    return null
  }
}

function errno(error: unknown) {
  return (error as NodeJS.ErrnoException).code
}

/**
 * Takes the machine's one stub-test lock. A lock whose run is gone — its pid
 * dead, or reused by a process that started later — is a crashed run's, and is
 * taken over (`tookOver` names it); one whose run is alive refuses, naming it.
 *
 * The lock appears whole or not at all: it is written to a file of this run's
 * own, then hard-linked into place, which fails when a lock is there. A stale
 * lock is moved aside first, and what was moved is checked to be the stale one
 * read — not a lock another run took in between, which is put back.
 */
export function acquireLock(
  root: string,
  pid = process.pid,
  alive: (holder: LockHolder) => boolean = holderAlive,
): { ok: true, tookOver: LockHolder | null } | { ok: false, holder: LockHolder } {
  mkdirSync(stateDir(root), { recursive: true })
  const file = lockPath(root)
  const own = (what: string) => `${file}.${what}.${pid}.${Math.random().toString(36).slice(2)}`
  const draft = own('new')
  const mine: LockHolder = { pid, startedAt: new Date().toISOString(), processStart: processStart(pid) }
  writeFileSync(draft, `${JSON.stringify(mine)}\n`)
  let tookOver: LockHolder | null = null
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        linkSync(draft, file)
        return { ok: true, tookOver }
      } catch (error) {
        if (errno(error) !== 'EEXIST') throw error
      }
      const holder = readHolder(file)
      if (!holder) return { ok: false, holder: { pid: 0, startedAt: `unreadable: ${file}` } }
      if (alive(holder)) return { ok: false, holder }
      // Its run is gone. Move the lock aside, then check what was moved.
      const aside = own('stale')
      try {
        renameSync(file, aside)
      } catch (error) {
        if (errno(error) === 'ENOENT') continue
        throw error
      }
      const moved = readHolder(aside)
      if (moved && JSON.stringify(moved) !== JSON.stringify(holder)) {
        // Another run took the lock between the read and the move: it is theirs.
        try {
          linkSync(aside, file)
        } catch {}
        rmSync(aside, { force: true })
        return { ok: false, holder: moved }
      }
      rmSync(aside, { force: true })
      tookOver = holder
    }
    return { ok: false, holder: readHolder(file) ?? { pid: 0, startedAt: `unreadable: ${file}` } }
  } finally {
    rmSync(draft, { force: true })
  }
}

/** Lets the lock go, if this process holds it. */
export function releaseLock(root: string, pid = process.pid) {
  const file = lockPath(root)
  try {
    if ((JSON.parse(readFileSync(file, 'utf8')) as LockHolder).pid === pid) unlinkSync(file)
  } catch {}
}

// ── The record of each app ──────────────────────────────────────────────────

export interface AppRecord {
  name: string
  /** When the test chose the name, before the wizard ran. */
  madeAt: string
  /** Set by `--keep`: the app is left alone by every later run. */
  keptAt?: string
}

function recordPath(root: string, name: string) {
  return join(stateDir(root), `${name}.json`)
}

/** Records the app before the wizard runs, so a run that crashes anywhere after leaves its leftover findable. */
export function writeRecord(root: string, record: AppRecord) {
  if (nameProblem(record.name)) throw new Error(`refusing a record for ${record.name}: ${nameProblem(record.name)}`)
  mkdirSync(stateDir(root), { recursive: true })
  writeFileSync(recordPath(root, record.name), `${JSON.stringify(record, null, 2)}\n`)
}

export function readRecords(root: string): AppRecord[] {
  const dir = stateDir(root)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      try {
        const record = JSON.parse(readFileSync(join(dir, f), 'utf8')) as AppRecord
        return record.name === f.slice(0, -'.json'.length) && !nameProblem(record.name) ? [record] : []
      } catch {
        return []
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function markKept(root: string, name: string, at = new Date()) {
  const record = readRecords(root).find((r) => r.name === name)
  if (!record) throw new Error(`no record of ${name}`)
  writeRecord(root, { ...record, keptAt: at.toISOString() })
}

/** The app's folder: directly under the root, and only for a name that passes the rule. */
export function appDir(root: string, name: string) {
  const problem = nameProblem(name)
  if (problem) throw new Error(`refusing ${name}: ${problem}`)
  return join(root, name)
}

/**
 * Removes one app the test made. Its slots first, by the app's own
 * `slot destroy` (`destroySlots`), while Docker answers. Then what that left,
 * or all of it for an app cut short before its install: its slots' dev
 * servers, the processes outside Docker, then its Docker projects — the main
 * stack, `<name>-slot-…` and `<name>-wt-…`, volumes, images and all; a slot
 * the app destroyed itself is one of them, by the image that is all it left
 * (`appProjectsLeft`) — then its
 * folder, then its record — so a run that stops partway leaves the record,
 * and the next run finishes the job. When Docker does not answer, the folder
 * goes, the projects are left and the record is kept (`dockerDown`), for the
 * next run to finish.
 */
export function removeApp(root: string, name: string, run: Docker = docker, { graceMs, destroyMs }: { graceMs?: number, destroyMs?: number } = {}) {
  const dir = appDir(root, name)
  const up = dockerAnswers(run)
  const slots = up ? destroySlots(dir, name, { timeoutMs: destroyMs }) : []
  const servers = stopSlotServers(dir, { graceMs })
  if (!up) {
    rmSync(dir, { recursive: true, force: true })
    return { name, slots, servers, projects: [] as ReturnType<typeof removeProject>[], dockerDown: true }
  }
  const projects = appProjectsLeft(name, run).map((p) => removeProject(p, run))
  rmSync(dir, { recursive: true, force: true })
  rmSync(recordPath(root, name), { force: true })
  return { name, slots, servers, projects, dockerDown: false }
}

/**
 * A removal in one line, for the run's output: each project with what it
 * held, the app's own `slot destroy` of each slot with its exit status, and
 * the slot dev servers that were left to stop.
 */
export function removalLine(removed: ReturnType<typeof removeApp>): string {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
  const projects = removed.projects.map((p) => `${p.project} (${count(p.volumes, 'volume')}, ${count(p.images, 'image')})`)
  return `removed ${removed.name}: its folder${projects.length ? ` and ${projects.join(', ')}` : ''}`
    + `${removed.slots.length ? `, after its own \`slot destroy\` of ${removed.slots.map((s) => `slot ${s.slot} (exit ${s.status ?? 'none'})`).join(', ')}` : ''}`
    + `${removed.servers.stopped.length ? `, after stopping ${removed.servers.stopped.length} slot dev server(s) left` : ''}`
}

/** What is left of an app after it was removed: its folder, and any project named after it, one only an image is left of included. */
export function remainsOf(root: string, name: string, run: Docker = docker) {
  return {
    folder: existsSync(appDir(root, name)),
    projects: dockerAnswers(run) ? appProjectsLeft(name, run) : [],
  }
}

/**
 * At the start of a run, under the lock: every recorded app that was not kept
 * is a crashed run's leftover, and is removed. Kept apps are left alone and
 * returned; a kept app removed by hand — folder and projects — loses its record. Folders under
 * the root with no record were not made by this test and are left alone.
 */
export function sweepLeftovers(root: string, run: Docker = docker) {
  const removed: ReturnType<typeof removeApp>[] = []
  const kept: AppRecord[] = []
  for (const record of readRecords(root)) {
    if (record.keptAt) {
      // Removed by hand: the record goes once nothing of the app is left, so
      // no project of it is ever left without a record that names it.
      const left = remainsOf(root, record.name, run)
      if (!dockerAnswers(run) || left.folder || left.projects.length) kept.push(record)
      else rmSync(recordPath(root, record.name), { force: true })
      continue
    }
    removed.push(removeApp(root, record.name, run))
  }
  const recorded = new Set(readRecords(root).map((r) => r.name))
  const unknown = existsSync(root)
    ? readdirSync(root).filter((f) => f !== STATE_DIR && !recorded.has(f) && statSync(join(root, f)).isDirectory())
    : []
  return { removed, kept, unknown }
}

// ── The wizard ──────────────────────────────────────────────────────────────

export interface WizardResult { exit: number | null, output: string }

/** A `jsuite stub new` the test started: its pid, and its result once it has exited and its output has closed. */
export interface Wizard {
  pid: number
  /** Whether the wizard process itself is still running. What it started is `stopWizard`'s to find. */
  running: () => boolean
  done: Promise<WizardResult>
}

/**
 * Starts the wizard — or any later step of the run, the sweep included — its
 * output into `log` (added to it with `append`) and to `echo` as it comes,
 * under `env` when given, else the test's own environment.
 */
export function startWizard(
  command: string,
  args: string[],
  { cwd, log, echo = () => {}, append = false, env }: { cwd: string, log: string, echo?: (text: string) => void, append?: boolean, env?: NodeJS.ProcessEnv },
): Wizard {
  const file = createWriteStream(log, { flags: append ? 'a' : 'w' })
  let output = ''
  let exited = false
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.on('exit', () => { exited = true })
  const done = new Promise<WizardResult>((resolve) => {
    let settled = false
    const settle = (exit: number | null) => {
      exited = true
      if (settled) return
      settled = true
      file.end(() => resolve({ exit, output }))
    }
    const take = (chunk: Buffer) => {
      const text = chunk.toString()
      output += text
      file.write(text)
      echo(text)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    child.on('error', (error) => {
      output += `\n${error.message}`
      settle(null)
    })
    child.on('close', (exit) => settle(exit))
  })
  return { pid: child.pid ?? 0, running: () => !exited && !!child.pid, done }
}

/** The pids under `root` in a `ps -A -o pid=,ppid=` table: its children, theirs, and so on. */
export function descendants(root: number, table: string): number[] {
  const children = new Map<number, number[]>()
  for (const line of table.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (!pid || ppid === undefined || Number.isNaN(ppid)) continue
    children.set(ppid, [...(children.get(ppid) ?? []), pid])
  }
  const found: number[] = []
  const queue = [root]
  while (queue.length) {
    for (const pid of children.get(queue.shift()!) ?? []) {
      if (pid === root || found.includes(pid)) continue
      found.push(pid)
      queue.push(pid)
    }
  }
  return found
}

function psTable(): string {
  return spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? ''
}

function signal(pids: number[], name: NodeJS.Signals) {
  for (const pid of pids) {
    // Never 0 or a negative: those name a whole process group, this one's included.
    if (pid <= 0) continue
    try {
      process.kill(pid, name)
    } catch {}
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Waits for `promise`, at most `ms`: whether it settled in time. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<false>((r) => { timer = setTimeout(() => r(false), ms) })
  try {
    return await Promise.race([promise.then(() => true), late])
  } finally {
    clearTimeout(timer)
  }
}

/** Which of `pids` are still running: a zombie — exited, not yet reaped — is not. */
function running(pids: number[]): number[] {
  const out = spawnSync('ps', ['-o', 'pid=,stat=', '-p', pids.join(',')], { encoding: 'utf8' }).stdout ?? ''
  const live = new Set(out.split('\n').map((l) => l.trim().split(/\s+/)).filter(([, stat]) => stat && !stat.startsWith('Z')).map(([pid]) => Number(pid)))
  return pids.filter((pid) => live.has(pid))
}

async function goneWithin(pids: number[], ms: number): Promise<number[]> {
  const deadline = Date.now() + ms
  for (;;) {
    const left = running(pids)
    if (!left.length || Date.now() >= deadline) return left
    await sleep(50)
  }
}

/**
 * Stops a wizard that is still running, and the processes under it — the
 * install, `docker compose up` — which a signal to the wizard alone would leave
 * running. The tree is frozen first (SIGSTOP), so nothing in it can start
 * another process while it is read; then each process is sent SIGTERM and let
 * go, and whatever is left after `graceMs` is sent SIGKILL (`killed`), and
 * anything still running after that is named (`survived`). The tree is read by
 * parent pid, so a process that left it before the freeze — reparented to
 * launchd, a daemon — is not in it. Waits for the wizard's output to close,
 * at most `graceMs`; a wizard that has exited is only waited for, as long.
 */
export async function stopWizard(wizard: Wizard, { graceMs = 10_000 }: { graceMs?: number } = {}) {
  if (!wizard.running()) {
    await within(wizard.done, graceMs)
    return { stopped: false, tree: [] as number[], killed: [] as number[], survived: [] as number[] }
  }
  const tree = [wizard.pid]
  signal(tree, 'SIGSTOP')
  for (;;) {
    const more = descendants(wizard.pid, psTable()).filter((pid) => !tree.includes(pid))
    if (!more.length) break
    signal(more, 'SIGSTOP')
    tree.push(...more)
  }
  signal(tree, 'SIGTERM')
  signal(tree, 'SIGCONT')
  const killed = await goneWithin(tree, graceMs)
  signal(killed, 'SIGKILL')
  const survived = killed.length ? await goneWithin(killed, graceMs) : []
  await within(wizard.done, graceMs)
  return { stopped: true, tree, killed, survived }
}

// ── The end of a run ────────────────────────────────────────────────────────

/**
 * What a run has made, kept where `afterAll` can read it however `beforeAll`
 * ended: the name is set before the wizard starts and the wizard as it starts,
 * so a `beforeAll` cut short by its hook timeout still leaves both.
 */
export interface StubRun {
  name: string | null
  /** The process the run has going: the wizard, then each step after it, the sweep last. */
  wizard: Wizard | null
}

/** How many times a cut-short run's app is removed and looked for again before it counts as left behind. */
const REMOVAL_ROUNDS = 3

/**
 * Ends a run, in this order: the wizard is stopped if it is still running
 * (with the processes under it), then the app is removed by its name — its
 * Docker projects, their volumes, its folder, its record — and only then is
 * the lock let go, so no other run can take it while anything of this one is
 * still being made. A wizard cut short may have left Docker creating what its
 * compose asked for: the app is looked for again `settleMs` after each
 * removal, and removed again, up to three rounds. With `keep`, an app whose
 * wizard finished by itself is marked kept instead; one cut short is removed
 * all the same. Throws when the app was not removed whole, or a process of
 * the wizard's outlived SIGKILL — the lock let go regardless. With `release`
 * false the lock is kept, for a run that makes another app next (the Nuxt UI
 * shape, after the default one).
 */
export async function endRun(
  root: string,
  stub: StubRun,
  { keep = false, docker: run = docker, graceMs, settleMs = 3_000, release = true }: { keep?: boolean, docker?: Docker, graceMs?: number, settleMs?: number, release?: boolean } = {},
) {
  try {
    const wizard = stub.wizard ? await stopWizard(stub.wizard, { graceMs }) : null
    const cutShort = !!wizard?.stopped
    const name = stub.name
    const end = { name, cutShort, wizard, kept: false, removed: null as ReturnType<typeof removeApp> | null }
    if (!name) return end
    if (keep && wizard && !cutShort && readRecords(root).some((r) => r.name === name)) {
      markKept(root, name)
      return { ...end, kept: true }
    }
    let removed = removeApp(root, name, run)
    let left = remainsOf(root, name, run)
    for (let round = 1; cutShort && !removed.dockerDown && round < REMOVAL_ROUNDS; round++) {
      await sleep(settleMs)
      left = remainsOf(root, name, run)
      if (!left.folder && !left.projects.length) break
      const again = removeApp(root, name, run)
      removed = {
        ...again,
        slots: [...removed.slots, ...again.slots],
        servers: { stopped: [...removed.servers.stopped, ...again.servers.stopped], survived: again.servers.survived },
        projects: [...removed.projects, ...again.projects],
      }
      left = remainsOf(root, name, run)
    }
    const serversLeft = removed.servers.survived
    if (left.folder || left.projects.length || removed.dockerDown || wizard?.survived.length || serversLeft.length)
      throw new Error(`${name} was not removed whole: ${JSON.stringify({ ...left, dockerDown: removed.dockerDown, survived: wizard?.survived ?? [], serversLeft })}`)
    return { ...end, removed }
  } finally {
    if (release) releaseLock(root)
  }
}

// ── The name ────────────────────────────────────────────────────────────────

/**
 * The app names of the codebases jTicket has registered (each one's `app.json`
 * name), or null when jTicket does not answer. One GET; nothing is written.
 */
export async function registeredAppNames(jticketUrl: string, get: typeof fetch = fetch): Promise<Set<string> | null> {
  const paths = await registeredPaths(jticketUrl, get)
  if (!paths) return null
  const names = new Set<string>()
  for (const path of paths) {
    try {
      const { name } = JSON.parse(readFileSync(join(path, 'app.json'), 'utf8'))
      if (typeof name === 'string') names.add(name)
    } catch {}
  }
  return names
}

/** The folders of the codebases jTicket has registered, or null when it does not answer. One GET; nothing is written. */
export async function registeredPaths(jticketUrl: string, get: typeof fetch = fetch): Promise<string[] | null> {
  let body: { repos?: { path?: unknown }[] }
  try {
    const res = await get(`${jticketUrl.replace(/\/$/, '')}/api/repos`, { method: 'GET', signal: AbortSignal.timeout(3000) })
    if (!res.ok) return null
    body = await res.json()
  } catch {
    return null
  }
  return (body.repos ?? []).map((r) => r.path).filter((p): p is string => typeof p === 'string')
}

/** Why `name` is not unique on the machine, or null: a folder or record under the root, a Docker project, a registered app. */
export function nameTaken(name: string, seen: { root: string, projects: Iterable<string>, registered: Iterable<string> }): string | null {
  if (existsSync(join(seen.root, name)) || existsSync(recordPath(seen.root, name))) return `${join(seen.root, name)} is there`
  const projects = appProjects(name, seen.projects)
  if (projects.length) return `Docker has ${projects.join(', ')}`
  if ([...seen.registered].includes(name)) return 'a codebase jTicket knows is named so'
  return null
}

/** A name that passes the rule and is unique on the machine. */
export function pickName(seen: Parameters<typeof nameTaken>[1], next: () => string = candidateName): string {
  for (let i = 0; i < 50; i++) {
    const name = next()
    if (!nameProblem(name) && !nameTaken(name, seen)) return name
  }
  throw new Error('no free app name after 50 tries')
}

// ── The placeholder ─────────────────────────────────────────────────────────

/** What a scan skips, anywhere: the repo and the dependencies. */
const NOT_THE_APP = new Set(['.git', 'node_modules'])
/** And at the app's root: what pnpm and the app make at run time, none of it the wizard wrote. */
const BUILT_AT_ROOT = new Set(['.pnpm-store', '.nuxt', '.output', '.nitro', '.cache', '.data'])

/**
 * Every place any form of the placeholder is left in the app at `dir`: a path
 * whose name holds it, and `path:line` for a file whose contents do.
 */
export function placeholderHits(dir: string): string[] {
  const hits: string[] = []
  const walk = (rel: string) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      if (NOT_THE_APP.has(entry.name) || (!rel && BUILT_AT_ROOT.has(entry.name))) continue
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (PLACEHOLDER.test(entry.name)) hits.push(`${path} (its name)`)
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(join(dir, path))
        if (PLACEHOLDER.test(target)) hits.push(`${path} -> ${target} (its link)`)
      } else if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        readFileSync(join(dir, path), 'latin1').split('\n').forEach((line, i) => {
          if (PLACEHOLDER.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 120)}`)
        })
      }
    }
  }
  walk('')
  return hits
}
