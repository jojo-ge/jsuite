#!/usr/bin/env node
// jsuite verify — jSuite's one gate (TICK-1856). `./jsuite verify …` hands its
// arguments to the copy in the checkout it is called from, and that checkout
// is what gets checked.
//
//   jsuite verify                    every check; what says a tip is green
//   jsuite verify --light [spec…]    the named specs, the companion specs of the
//                                    branch's changed files, the typecheck
//   jsuite verify --only <step,…>    the named steps of the full form (as its RED
//                                    line names them) and the typecheck: what the
//                                    merge of a red tip's fixes runs
//   --dry-run                        print what would run and why, run nothing
//   --base <ref>                     what the branch's changes are counted from
//                                    (default: master; a ticket's own checks
//                                    name the integration branch it was cut from)
//
// Every step runs, also after a red one, so one run names all that is red.
// Exit codes: 0 green, 1 a red step, 2 nothing was checked (a refusal).
//
// It writes nothing in the main checkout: it refuses to run there (`nuxt
// build` would replace the .nuxt the live server runs from), and in a worktree
// whose node_modules or .nuxt is a link out of it. The steps get a throwaway
// data root, never a checkout's .data.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { companionsOf } from './lib/companion-specs.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP = 'apps/jticket'
const RELAY = 'packages/relay'
const OWNERSHIP = 'server/utils/ownership.test.ts' // a node:test file, which vitest leaves out
const USAGE = 'usage: jsuite verify [--light [spec…] | --only <step,…>] [--base <ref>] [--dry-run]'

/** The changes that call for the stub test: CLAUDE.md, "The stub test is not part of `pnpm test`". */
const STUB_TEST_PATHS = [
  'stub/',
  'bin/stub.mjs',
  'bin/lib/stub.',
  'bin/stub-nuxt-ui/',
  `${APP}/tests/stub/`,
  `${APP}/vitest.stub.config.ts`,
  `${APP}/app/utils/fleet.ts`,
  `${APP}/app/utils/fleetLocks.ts`,
  `${APP}/app/utils/fleetSlots.ts`,
  `${APP}/server/utils/fleet.ts`,
  `${APP}/server/utils/worktrees.ts`,
]

/** The servers the e2e steps start must reach neither the live herdr sessions nor the person's notifications. */
const CUT_OFF = { JTICKET_HERDR_BRIDGE: 'off', JTICKET_NOTIFY: 'off' }

class Refusal extends Error {}

function parseArgs(argv) {
  const opts = { light: false, only: [], dryRun: false, base: '', specs: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--light') opts.light = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--base') {
      opts.base = argv[++i] ?? ''
      if (!opts.base || opts.base.startsWith('-')) throw new Refusal(`--base needs a branch or commit. ${USAGE}`)
    } else if (arg === '--only') {
      const value = argv[++i] ?? ''
      const names = value.startsWith('-') ? [] : value.split(',').map((name) => name.trim()).filter(Boolean)
      if (!names.length) throw new Refusal(`--only needs the steps to run, comma-separated. ${USAGE}`)
      opts.only.push(...names)
    } else if (arg.startsWith('-')) throw new Refusal(`unknown flag ${arg}. ${USAGE}`)
    else opts.specs.push(arg)
  }
  if (opts.only.length && opts.light) throw new Refusal(`--only and --light are two forms: use one. ${USAGE}`)
  if (opts.specs.length && opts.only.length) throw new Refusal(`--only takes steps, not spec files, with commas and no spaces between them: ${opts.specs[0]} stands apart. ${USAGE}`)
  if (opts.specs.length && !opts.light) throw new Refusal(`naming specs needs --light: the full form runs them all. ${USAGE}`)
  return opts
}

function git(...args) {
  const res = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return res.status === 0 ? res.stdout : null
}

/** Every path that differs from where the branch left its base: committed, uncommitted and new files, both names of a rename. */
function branchChanges(asked) {
  const base = asked || ['master', 'origin/master'].find((ref) => git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`))
  const from = base && git('merge-base', base, 'HEAD')?.trim()
  if (!from) throw new Refusal(`can't tell what the branch changed: no common commit with ${base || 'master'}. Name its base with --base <ref>.`)
  const tracked = git('diff', '--name-only', '--no-renames', '-z', from)
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z')
  if (tracked === null || untracked === null) throw new Refusal(`can't tell what the branch changed: git failed in ${ROOT}.`)
  return { base, from, files: `${tracked}${untracked}`.split('\0').filter(Boolean) }
}

// A step's name is its one id: the RED line prints it and --only takes it, so no spaces or commas.
const step = (name, dir, commands, more = {}) => ({ name, dir, commands, env: {}, notes: [], ...more })
// `nuxt prepare` first: a .nuxt made before the branch's last auto-imported file would judge the branch by old types.
const typecheck = () =>
  step('typecheck', APP, [['pnpm', 'exec', 'nuxt', 'prepare'], ['pnpm', 'typecheck']], { notes: ['the types of the app, the server and the specs: running the specs checks none of them'] })
const stubTestFile = (files) =>
  existsSync(path.join(ROOT, 'stub')) ? files.find((f) => STUB_TEST_PATHS.some((p) => f.startsWith(p))) : undefined

/** Every step the gate has, the stub test too, which the full form runs only when `calledBy` names a change that calls for it. */
function allSteps(files, calledBy) {
  return [
    step('unit', APP, [['pnpm', 'test']], {
      notes: ['every unit spec of jTicket and the suite', ...companionsOf(files).map((c) => `takes in ${c.spec} — ${c.file} changed: ${c.why}`)],
    }),
    typecheck(),
    step('relay', RELAY, [['pnpm', 'test']], { notes: ["a package of its own, which jTicket's suite leaves out"] }),
    step('ownership', APP, [['node', '--test', OWNERSHIP]], { notes: ["a node:test file, which jTicket's suite leaves out"] }),
    step('e2e', APP, [['pnpm', 'test:e2e']], { env: CUT_OFF, notes: ['real servers, from a fresh build'] }),
    step('e2e-bundle-media', APP, [['pnpm', 'test:e2e:bundle-media']], { env: CUT_OFF, notes: ["a project's media through export and import, on real servers"] }),
    step('stub-test', '.', [['./jsuite', 'stub', 'test']], { notes: [`${calledBy ? `${calledBy} changed` : 'named'}: a made app must still pass its own gate`] }),
  ]
}

function fullPlan({ base, files }) {
  const calledBy = stubTestFile(files)
  const steps = allSteps(files, calledBy).filter((s) => s.name !== 'stub-test' || calledBy)
  const hints = files.length ? [] : [`nothing changed since ${base}, so the stub test is left out: name an earlier --base when it is owed.`]
  return { steps, hints }
}

/** The named steps and the typecheck, which the sweep's hand-off calls `check` (tipVerifyInstruction, server/utils/autoLoop.ts). */
function onlyPlan({ files }, named) {
  const steps = allSteps(files, stubTestFile(files))
  const wanted = new Set(['typecheck', ...named.map((name) => (name === 'check' ? 'typecheck' : name))])
  for (const name of wanted) {
    if (steps.some((s) => s.name === name)) continue
    if (SPEC_RUNNERS.some((r) => r.name === name)) throw new Refusal(`${name} is a step of the light form, which runs named spec files: rerun the red ones with --light <spec…>.`)
    throw new Refusal(`no step named ${name}. The steps are ${steps.map((s) => s.name).join(', ')}; \`check\` is the typecheck.`)
  }
  return { steps: steps.filter((s) => wanted.has(s.name)), hints: ['a narrowed run, never the full gate: that is `./jsuite verify` alone.'] }
}

/**
 * Who runs a single spec, by its path from the root. A spec none of these
 * takes is refused: vitest says nothing about a named file its config leaves out.
 */
const SPEC_RUNNERS = [
  { name: 'ownership', dir: APP, takes: (f) => f === OWNERSHIP, command: ['node', '--test'] },
  { name: 'e2e-specs', dir: APP, takes: (f) => /^test\/.*\.e2e\.test\.ts$/.test(f), command: ['pnpm', 'exec', 'vitest', 'run', '-c', 'vitest.e2e.config.ts'], env: CUT_OFF },
  { name: 'specs', dir: APP, takes: (f) => /^(tests|test|server)\/.*(?<!\.stub)\.test\.ts$/.test(f), command: ['pnpm', 'exec', 'vitest', 'run'] },
  { name: 'relay-specs', dir: RELAY, takes: (f) => /^test\/.*\.test\.mjs$/.test(f), command: ['pnpm', 'exec', 'vitest', 'run'] },
]
const runnerOf = (file) => SPEC_RUNNERS.find(({ dir, takes }) => file.startsWith(`${dir}/`) && takes(path.relative(dir, file)))

/** A named spec's path from the root: written from the caller's folder, the root or apps/jticket. */
function locateSpec(spec) {
  const at = [process.cwd(), ROOT, path.join(ROOT, APP)].map((dir) => path.resolve(dir, spec)).find((p) => existsSync(p) && statSync(p).isFile())
  if (!at) throw new Refusal(`no spec file at ${spec}.`)
  const file = path.relative(ROOT, at)
  if (!runnerOf(file)) throw new Refusal(`${spec} is no spec this gate runs: it takes the *.test.ts files of ${APP} and the *.test.mjs files of ${RELAY}/test (the stub's are \`jsuite stub test\`'s).`)
  return file
}

function lightPlan({ files }, named) {
  const specs = new Map(named.map((spec) => [locateSpec(spec), 'named']))
  for (const c of companionsOf(files)) {
    const file = `${APP}/${c.spec}`
    // vitest runs the others and says nothing of a file that isn't there.
    if (!existsSync(path.join(ROOT, file))) throw new Refusal(`the companion spec ${file} is gone: point its rows in bin/lib/companion-specs.mjs at the spec that took its place.`)
    if (!specs.has(file)) specs.set(file, `${c.file} changed: ${c.why}`)
  }
  const steps = SPEC_RUNNERS.flatMap((runner) => {
    const mine = [...specs].filter(([file]) => runnerOf(file) === runner).map(([file, why]) => ({ spec: path.relative(runner.dir, file), why }))
    if (!mine.length) return []
    return [step(runner.name, runner.dir, [[...runner.command, ...mine.map((s) => s.spec)]], { env: runner.env ?? {}, notes: mine.map((s) => `${s.spec} — ${s.why}`) })]
  })
  const calledBy = stubTestFile(files)
  const hints = calledBy
    ? [`${calledBy} changed, and the light form leaves the stub test out. It is still owed: \`./jsuite stub test --only check,unit\` for a light merge, or --only the suites a ticket touches.`]
    : []
  return { steps: [...steps, typecheck()], hints }
}

/** Refuses a checkout where a step would write in the main one, or run on other dependencies than the branch's. */
function assertOwnCheckout() {
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir')?.trim()
  if (!common) throw new Refusal(`${ROOT} is no git checkout.`)
  if (path.dirname(realpathSync(common)) === realpathSync(ROOT)) {
    throw new Refusal(`${ROOT} is the main checkout, which the live suite runs from: run this in a worktree of the branch (--dry-run works here).`)
  }
  for (const dir of ['node_modules', `${APP}/node_modules`, `${RELAY}/node_modules`, `${APP}/.nuxt`, `${APP}/.output`]) {
    const at = path.join(ROOT, dir)
    if (!existsSync(at)) {
      if (dir.endsWith('node_modules')) throw new Refusal(`${dir} is missing: run \`pnpm install --frozen-lockfile\` in ${ROOT} first.`)
      continue
    }
    if (realpathSync(at) !== path.join(realpathSync(ROOT), dir)) {
      throw new Refusal(`${dir} is a link out of this checkout, so a step would write there: remove it and run \`pnpm install --frozen-lockfile\` here.`)
    }
  }
  // pnpm keeps a copy of the lockfile it installed from: after a merge that moved the lockfile, the two differ.
  const installed = path.join(ROOT, 'node_modules/.pnpm/lock.yaml')
  if (!existsSync(installed) || !readFileSync(installed).equals(readFileSync(path.join(ROOT, 'pnpm-lock.yaml')))) {
    throw new Refusal(`node_modules was not installed from this branch's pnpm-lock.yaml: run \`pnpm install --frozen-lockfile\` in ${ROOT} first.`)
  }
}

const seconds = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${String(Math.round(ms / 1000) % 60).padStart(2, '0')}s`)
const commandLine = (s) => `${s.commands.map((c) => c.join(' ')).join(' && ')}  (in ${s.dir})`

/** Runs one step to its end; '' when green, else what went wrong. */
function run(s, dataRoot) {
  const env = { ...process.env, JSUITE_DATA_DIR: dataRoot, ...s.env }
  delete env.JTICKET_E2E_SKIP_BUILD // the gate never passes on an older build
  for (const [cmd, ...args] of s.commands) {
    const res = spawnSync(cmd, args, { cwd: path.join(ROOT, s.dir), stdio: 'inherit', env })
    if (res.error) return `${cmd} did not start: ${res.error.message}`
    if (res.status !== 0) return res.signal ? `stopped by ${res.signal}` : `exit ${res.status}`
  }
  return ''
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const changes = branchChanges(opts.base)
  const { base, from, files } = changes
  const { steps, hints } = opts.light ? lightPlan(changes, opts.specs) : opts.only.length ? onlyPlan(changes, opts.only) : fullPlan(changes)
  const what = `jsuite verify${opts.light ? ' --light' : opts.only.length ? ` --only ${opts.only.join(',')}` : ''}`
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')?.trim() ?? '?'
  console.log(`${what}: ${ROOT}\n  ${branch} at ${git('rev-parse', '--short', 'HEAD')?.trim()}, ${files.length} changed file${files.length === 1 ? '' : 's'} since ${base} (${from.slice(0, 8)})`)

  if (opts.dryRun) {
    console.log('Would run:')
    for (const s of steps) {
      console.log(`  ${s.name}: ${commandLine(s)}`)
      for (const note of s.notes) console.log(`    ${note}`)
    }
    for (const hint of hints) console.log(`Note: ${hint}`)
    return 0
  }

  assertOwnCheckout()
  const dataRoot = mkdtempSync(path.join(os.tmpdir(), 'jsuite-verify-'))
  const results = []
  try {
    for (const s of steps) {
      console.log(`\n── ${s.name}: ${commandLine(s)}`)
      for (const note of s.notes) console.log(`   ${note}`)
      const started = Date.now()
      const problem = run(s, dataRoot)
      results.push({ name: s.name, problem, took: seconds(Date.now() - started) })
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true })
  }

  const red = results.filter((r) => r.problem)
  const width = Math.max(...results.map((r) => r.name.length))
  console.log(`\n── ${what}: summary`)
  for (const r of results) console.log(`  ${r.problem ? 'RED  ' : 'green'}  ${r.name.padEnd(width)}  ${r.took}${r.problem ? `  ${r.problem}` : ''}`)
  for (const hint of hints) console.log(`Note: ${hint}`)
  console.log(red.length ? `RED: ${red.map((r) => r.name).join(', ')}` : `GREEN: ${results.length} of ${results.length} steps`)
  return red.length ? 1 : 0
}

try {
  process.exitCode = main()
} catch (error) {
  process.stderr.write(`jsuite verify: ${error instanceof Refusal ? error.message : error.stack || error}\n`)
  process.exitCode = 2
}
