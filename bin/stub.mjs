#!/usr/bin/env node
// jsuite stub — make an app from jStub (stub/ in this repo). `./jsuite stub …`
// hands its arguments here.
//
//   jsuite stub                                   lists the commands
//   jsuite stub new [<name>] [--dir <folder>] [--nuxt-ui | --no-nuxt-ui]
//                   [--base <n> | --base first] [--without-jticket] [--no-start]
//                   [--no-jticket-setup] [--smoke <suites> | --smoke none] [--start-app-only]
//   jsuite stub test [--keep] [--only <suites>]
//   jsuite stub unit <spec…> [<vitest args>]
//
// `new` asks four things, in order — the app's name, the folder, "Add Nuxt
// UI?" (no by default) and the port block, proposing the first free one for
// the person to confirm or type another base over — and each has a flag: a
// run with every flag asks nothing. OrbStack is checked first (unless
// --no-start), then jTicket is looked for; when it does not answer, the wizard says once what it then cannot check (stopped apps'
// blocks, duplicate names) and goes on only on a yes (--without-jticket). The
// name rule, OrbStack, the folder and the block are all checked before the
// first write, and a name another registered codebase's app.json holds is
// refused. The folder may be new, empty, or hold only a .git with no commits,
// which is kept with its branch — or hold the wizard's note file (below).
//
// Then it copies the files git knows under stub/ into the folder, renames the
// placeholder `stubapp` (and `STUBAPP`, `Stubapp`) to the name in file contents
// and file names — with Nuxt UI, the files the option changes written in its
// shape (bin/stub-nuxt-ui: the module, its config, its CSS import and the
// option's own lockfile, which the frozen install then reads; no `pnpm add`)
// — writes the port base into the app's app.json, creates `.env` with
// generated secrets, and makes a fresh git repo on `main` when the folder
// had none. Nothing is ever deleted. Then it starts the app it made through
// the app's own runner — the frozen install, `env`, `up`, and
// `db-seed` (migrate and seed). Then the smoke test: the app's gate, once
// (`verification-sweep --all`, every file staged first, as the guards read
// `git ls-files`); a red one stops the wizard before the commit. Then the
// first commit, whose message names the jSuite commit the app was made from
// and the smoke test that ran before it, with no remote added and nothing
// pushed. Last, the app's own `./<app>
// jticket-setup` — skipped with --no-jticket-setup, and when jTicket did not
// answer at the start: the last line then names it as the one step left. It
// ends with the app's `.local` address and its `localhost` port. A failed
// step stops it with one line naming the step.
//
// Each step it finishes — the copy, app.json, .env, the git repo, then each
// start step — is noted in .jstub-wizard.json in the folder (ignored by the
// wizard itself, in the repo's .git/info/exclude, and left out of every git
// add it runs; nothing under stub/ names it). Running the same command again
// on a folder holding that note continues from the first step it does not
// have, on the answers it holds; there is no resume command or flag. A folder
// with content and no note is refused, as above. The note is removed when the
// wizard finishes.
// A red smoke test is not noted, so the next run starts again at it.
//
// For jStub's own test, which reads the wizard's commit rather than making
// one: --smoke <suites> runs only those suites of the app's sweep as the smoke
// test (none: no sweep), and --start-app-only starts the `app` container alone
// in place of the whole stack (the runner's `up --app-only`), for a smoke test
// of suites that need no database. Usage lists the two under a heading of their own, and the commit's
// message says which smoke test ran: a person's app takes the whole gate.
// It refuses before the copy when Docker is not OrbStack; --no-start stops
// after the copy, and skips that check. The first free block is one no
// codebase registered in jTicket holds, with nothing listening on its ports.
//
// `test` runs jStub's own test, a vitest suite in apps/jticket under a config
// of its own (vitest.stub.config.ts, `pnpm test:stub`): it makes a throwaway
// app in ~/code/jstub-test through `new`'s flags, checks it, commits it, runs
// the app's own `verification-sweep --all`, and removes it. --keep leaves the
// app, marked kept; --only <suites> (comma-separated: unit, check, be, fe, e2e,
// and the test's own `slots`, `fleet` and `jticket`) runs those suites of the app's sweep
// and those checks instead, `--only check,unit` being the light level. Both reach the
// suite through the environment.
//
// `unit` runs the named specs of the stub's own unit suite where they are, in
// stub/, on this machine: no app is made, and no container is used. A spec is a
// path from stub/ or from this repo's root; what follows goes to vitest (`-t`).
// It uses the stub's unit config (stub/vitest.unit.config.ts), and first
// installs the stub's dependencies when stub/node_modules is not the install
// its lockfile describes. Git ignores all that installs.
//
// Plain node, no dependencies, no import from jTicket (DOC-305). The decisions
// are in bin/lib/stub.mjs.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BLOCK_SIZE,
  AnswerRefused,
  QUESTIONS,
  WITHOUT_JTICKET,
  answer,
  answerYesNo,
  appAddresses,
  baseProblem,
  blockListening,
  chooseBase,
  expandHome,
  headCommit,
  hasNote,
  commitMessage,
  commitStep,
  jsuiteCommit,
  jticketDownNotice,
  jticketSetupStep,
  jticketStepLeft,
  lineAsker,
  nameProblem,
  newNote,
  noteDisagrees,
  NUXT_UI_DIR,
  nuxtUiFiles,
  orbstackProblem,
  parseSmoke,
  readNote,
  registeredApps,
  removeNote,
  runSteps,
  samePath,
  smokeStep,
  startSteps,
  stepFailure,
  stubFiles,
  targetProblem,
  writeNote,
  writeSteps,
} from './lib/stub.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STUB = path.join(ROOT, 'stub')
const JTICKET_URL = process.env.JTICKET_URL || 'http://localhost:43000'

const COMMANDS = [
  ['new [<name>] [<flags>]', 'ask for the name, the folder, Nuxt UI and the port block, check them all, then make the app from stub/, start it, run its gate once, make its first commit and run its jticket-setup'],
  ['test [--keep] [--only <suites>]', 'make a throwaway app in ~/code/jstub-test, run its verification sweep, its slot and sandbox check, its Fleet contract check and its check of what jTicket reads of it (--only: those suites and checks), and remove it'],
  ['unit <spec…> [<vitest args>]', 'run the named specs of the stub\'s own unit suite in stub/, making no app; installs the stub\'s dependencies when they are not its lockfile\'s'],
]

class Refusal extends Error {}

/** @param {NodeJS.WritableStream} out */
function usage(out = process.stdout) {
  out.write('Usage: jsuite stub <command>\n\nCommands:\n')
  const width = Math.max(...COMMANDS.map(([cmd]) => cmd.length)) + 1
  for (const [cmd, what] of COMMANDS) out.write(`  ${cmd.padEnd(width)} ${what}\n`)
  const flagWidth = Math.max(...[...ANSWER_FLAGS, ...RUN_FLAGS, ...TEST_FLAGS].map(([flag]) => flag.length)) + 1
  out.write('\nFlags of new that answer its questions — a run with all of them asks nothing:\n')
  for (const [flag, what] of ANSWER_FLAGS) out.write(`  ${flag.padEnd(flagWidth)} ${what}\n`)
  out.write('\nFlags of new that shape the run:\n')
  for (const [flag, what] of RUN_FLAGS) out.write(`  ${flag.padEnd(flagWidth)} ${what}\n`)
  out.write('\nFlags of new for jStub\'s own test — leave them out of an app you mean to keep: its first commit then follows the whole gate:\n')
  for (const [flag, what] of TEST_FLAGS) out.write(`  ${flag.padEnd(flagWidth)} ${what}\n`)
}

const ANSWER_FLAGS = [
  ['--name <name>', 'the app\'s name (or give it after `new`): lowercase letters and digits'],
  ['--dir <folder>', 'the folder: new, empty, holding only a .git with no commits, or a run of this wizard to continue'],
  ['--nuxt-ui, --no-nuxt-ui', 'whether to add Nuxt UI (no by default)'],
  ['--base <n>, --base first', 'the port block\'s base, or the first free block'],
  ['--without-jticket', 'go on when jTicket does not answer'],
]

const RUN_FLAGS = [
  ['--no-start', 'stop after the copy: no install, no stack, no smoke test or commit, and OrbStack not asked'],
  ['--no-jticket-setup', 'leave out the last step, ./<app> jticket-setup'],
]

/** The flags `jsuite stub test` passes for its lighter levels. The first commit's message names the smoke test they left. */
const TEST_FLAGS = [
  ['--smoke <suites>, --smoke none', 'run only these suites of the app\'s sweep as the smoke test (comma-separated), or none; the first commit says so'],
  ['--start-app-only', 'start the app container alone: no database, no Caddy, no seed (with --smoke)'],
]

/** `new`'s arguments: the name, and the flags. Anything else is refused. Every answer left out is asked. */
function parseNew(args) {
  // undefined: not given, so asked. --without-jticket answers yes; nothing answers no but the person.
  const opts = { name: undefined, dir: undefined, base: undefined, nuxtUi: undefined, withoutJticket: undefined, start: true, jticketSetup: true, smoke: null, appOnly: false }
  const setName = (value) => {
    if (opts.name !== undefined && opts.name !== value) throw new Refusal(`one name only; got "${opts.name}" and "${value}".`)
    opts.name = value
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--no-start') opts.start = false
    else if (arg === '--nuxt-ui') opts.nuxtUi = true
    else if (arg === '--no-nuxt-ui') opts.nuxtUi = false
    else if (arg === '--without-jticket') opts.withoutJticket = true
    else if (arg === '--no-jticket-setup') opts.jticketSetup = false
    else if (arg === '--start-app-only') opts.appOnly = true
    else {
      const flag = arg.match(/^--(name|dir|base|smoke)(?:=(.*))?$/)
      if (flag) {
        const value = flag[2] ?? args[++i]
        if (value === undefined || value === '' || (flag[2] === undefined && value.startsWith('-'))) throw new Refusal(`--${flag[1]} needs a value.`)
        if (flag[1] === 'name') setName(value)
        else if (flag[1] === 'smoke') {
          const smoke = parseSmoke(value)
          if (smoke.problem) throw new Refusal(smoke.problem)
          opts.smoke = smoke.suites
        } else opts[flag[1]] = value
      } else if (arg.startsWith('-')) {
        throw new Refusal(`unknown flag ${arg}. Usage: jsuite stub new ${NEW_USAGE}`)
      } else {
        setName(arg)
      }
    }
  }
  if (!opts.start && (opts.smoke !== null || opts.appOnly))
    throw new Refusal(`--no-start runs no smoke test; leave out ${opts.appOnly ? '--start-app-only' : '--smoke'}.`)
  if (opts.appOnly && opts.smoke === null)
    throw new Refusal('--start-app-only starts no database, which the whole gate needs; name the smoke test\'s suites with --smoke.')
  return opts
}

const NEW_USAGE = '[<name>] [--dir <folder>] [--nuxt-ui | --no-nuxt-ui] [--base <n> | --base first] [--without-jticket] [--no-start] [--no-jticket-setup] [--smoke <suites> | --smoke none] [--start-app-only]'

async function cmdNew(args) {
  const opts = parseNew(args)
  const asker = lineAsker()
  try {
    await newApp(opts, asker)
  } finally {
    asker.close()
  }
}

async function newApp(opts, asker) {
  const [nameQ, dirQ, nuxtQ, baseQ] = QUESTIONS

  // Every check, before anything is written: OrbStack, jTicket, then each
  // answer as it is given — the name, the folder, Nuxt UI, the port block.
  const files = stubFiles(STUB)
  if (!files.length) throw new Refusal(`git knows no files under ${STUB}.`)

  // An app that cannot start here is not made, unless the caller asked for no start.
  if (opts.start) {
    const dockerIssue = orbstackProblem()
    if (dockerIssue) throw new Refusal(dockerIssue)
  }

  // jTicket next: with it down, say once what cannot be checked, and go on
  // only on a yes.
  const registered = await registeredApps(JTICKET_URL)
  if (registered === null) {
    process.stdout.write(`${jticketDownNotice(JTICKET_URL)}\n`)
    if (!(await answerYesNo(asker, WITHOUT_JTICKET, opts.withoutJticket)))
      throw new Refusal('stopped before making anything: start jTicket, or pass --without-jticket to go on without those checks.')
  }

  const name = await answer(asker, nameQ, opts.name)
  const nameIssue = nameProblem(name)
  if (nameIssue) throw new Refusal(nameIssue)
  // A codebase holding the name is refused here, before the folder — unless it
  // holds the wizard's note: that may be this run's own folder, being continued.
  const nameHolder = registered?.names.get(name)
  const nameTaken = () => new Refusal(`The name "${name}" is taken: the codebase at ${nameHolder} is that app. Give another name.`)
  if (nameHolder && !hasNote(nameHolder)) throw nameTaken()

  const dir = await answer(asker, dirQ, opts.dir)
  if (!dir) throw new Refusal('give the folder the app goes in; the app\'s name is not its folder.')
  const target = path.resolve(expandHome(dir))
  const targetIssue = targetProblem(target)
  if (targetIssue) throw new Refusal(targetIssue)
  if (target === ROOT || target.startsWith(ROOT + path.sep))
    throw new Refusal(`${target} is inside the jSuite checkout, whose pnpm workspace would take it in; give a folder outside ${ROOT}.`)
  if (nameHolder && !samePath(nameHolder, target)) throw nameTaken()

  // A folder holding the note is a run to continue: its answers are the note's.
  const taken = registered?.bases ?? new Map()
  let note = readNote(target)
  // The Nuxt UI option's files, made once: on a new run at its answer, on a continued one from the note.
  let overrides
  if (note) {
    if (note.name !== name)
      throw new Refusal(`${target} holds a run of the wizard for "${note.name}" that has not finished; run it again with that name to continue it.`)
    const disagrees = noteDisagrees(note, opts)
    if (disagrees) throw new Refusal(disagrees)
    const holder = taken.get(note.base)
    if (holder && !samePath(holder, target)) throw new Refusal(`The block from ${note.base} is ${holder}'s now.`)
  } else {
    const nuxtUi = await answerYesNo(asker, nuxtQ, opts.nuxtUi)
    // A yes is checked here, with the rest: the option must still fit the stub.
    if (nuxtUi) overrides = nuxtUiShape(name)

    const proposed = await chooseBase({ taken: new Set(taken.keys()), listening: blockListening })
    if (proposed === null) throw new Refusal('No port block is free.')
    const typed = opts.base === 'first' ? '' : await answer(asker, baseQ, opts.base, proposed)
    let base = proposed
    if (typed !== '') {
      base = /^\d+$/.test(typed) ? Number(typed) : typed
      const baseIssue = baseProblem(base)
      if (baseIssue) throw new Refusal(baseIssue)
      if (taken.has(base)) throw new Refusal(`The block from ${base} is ${taken.get(base)}'s.`)
      if (base !== proposed && (await blockListening(base))) throw new Refusal(`Something listens on a port from ${base} to ${base + BLOCK_SIZE - 1}.`)
    }
    // The jSuite commit is read now, beside the copy, so the first commit names the stub copied.
    let from
    try {
      from = jsuiteCommit(ROOT)
    } catch (error) {
      throw new Refusal(`cannot read which jSuite commit ${ROOT} is at: ${error.message}`)
    }
    note = newNote({ name, base, nuxtUi, smoke: opts.smoke, appOnly: opts.appOnly, from })
  }
  // A continued run keeps the smoke test and start it began with (noteDisagrees refused any other).
  const { base, smoke, appOnly } = note
  // With Nuxt UI, the copy writes the option's shape of the files it changes, before the install.
  if (note.nuxtUi) overrides ??= nuxtUiShape(name)

  // The writes, then the start step through the app's own runner — each noted
  // as it finishes, and passed over when the note has it. A failed step stops
  // here with one line naming it; nothing is removed, and the same command
  // again goes on from it.
  const made = {}
  const steps = writeSteps({ stubDir: STUB, files, target, name, base, overrides }, made)
  // After the start, the smoke test, the commit and the jTicket step: a red
  // smoke test fails its step, unnoted, so nothing is committed and the same
  // command again starts at it. The jTicket step needs jTicket answering now.
  // Why the jTicket step is left out, or null when it runs.
  const jticketLeft = !opts.jticketSetup ? 'which --no-jticket-setup left out' : registered === null ? `once jTicket answers at ${JTICKET_URL}` : null
  const startList = opts.start
    ? [
        ...startSteps(name, { appOnly }),
        ...[smokeStep(target, name, smoke)].filter(Boolean),
        commitStep(target, () => commitMessage(name, note.from, smoke), made),
        ...(jticketLeft === null ? [jticketSetupStep(name, JTICKET_URL)] : []),
      ]
    : []
  const next = [...steps, ...startList].find(({ step }) => !note.done.includes(step))
  if (note.done.length)
    process.stdout.write(`Continuing ${name} in ${target}: ${note.done.join(', ')} finished before; ${next ? `going on from the ${next.step} step` : 'nothing is left to run'}.\n`)
  try {
    writeNote(target, note)
  } catch (error) {
    throw new Refusal(`cannot write the wizard's note in ${target}: ${error.message}`)
  }
  const run = (list) => {
    const failed = runSteps(list, target, {
      done: note.done,
      onDone: (step) => {
        note.done.push(step)
        writeNote(target, note)
      },
    })
    if (failed) throw new Refusal(stepFailure(failed, target))
  }

  run(steps)
  if (made.copied) {
    const out = [
      `Made ${name} in ${target}`,
      `  ${made.copied.length} files copied from stub/, renamed for ${name}`,
      ...(overrides ? [`  Nuxt UI added: the module, its config and its CSS import, installed from the option's own lockfile (${path.relative(ROOT, NUXT_UI_DIR)})`] : []),
      `  port block ${base}–${base + BLOCK_SIZE - 1} (app.json)`,
      `  .env with generated ${made.secrets?.length ? made.secrets.join(', ') : 'secrets: none asked for'}`,
      made.madeRepo ? '  a git repo on main, nothing committed' : '  the git repo already there kept, on its own branch, nothing committed',
    ]
    process.stdout.write(`${out.join('\n')}\n`)
  }
  if (!opts.start) {
    removeNote(target)
    process.stdout.write(`\nNext: pnpm install --frozen-lockfile, then ./${name} env to fill in the rest of .env, ./${name} up and ./${name} db-seed, ./${name} verification-sweep --all, the first commit, and ./${name} jticket-setup.\n`)
    return
  }

  run(startList)
  removeNote(target)
  const { local, localhost } = appAddresses(name, base)
  // A continued run whose commit an earlier run made reads that one back.
  const { sha, branch } = made.commit ?? headCommit(target)
  const out = [
    '',
    appOnly ? `${name}'s app container is running alone: no database, no Caddy, no seed.` : `${name} is running:\n  ${local}\n  ${localhost}`,
    `  committed as ${sha.slice(0, 9)} on ${branch || 'a detached HEAD'}; no remote`,
    jticketLeft === null ? `${name} is registered with jTicket at ${JTICKET_URL}.` : jticketStepLeft(name, jticketLeft),
  ]
  process.stdout.write(`${out.join('\n')}\n`)
}

/**
 * The Nuxt UI option's shape of the stub's files for `name` (nuxtUiFiles), or
 * a refusal, in one line, when the option no longer fits the stub: a line it
 * changes has moved, or its files cannot be read.
 */
function nuxtUiShape(name) {
  try {
    return nuxtUiFiles(STUB, name)
  } catch (error) {
    throw new Refusal(`Nuxt UI cannot be added: ${error.message}.`)
  }
}

/** `test`'s flags: --keep, and --only <suites>. Anything else is refused. */
function parseTest(args) {
  const opts = { keep: false, only: '' }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--keep') {
      opts.keep = true
      continue
    }
    const only = arg.match(/^--only(?:=(.*))?$/)
    if (only) {
      const value = only[1] ?? args[++i]
      if (value === undefined || value === '' || value.startsWith('-')) throw new Refusal('--only needs the suites to run, comma-separated: the app sweep\'s unit, check, be, fe, e2e, and the test\'s own slots, fleet and jticket.')
      opts.only = value
      continue
    }
    throw new Refusal(`${arg.startsWith('-') ? 'unknown flag' : 'unexpected argument'} ${arg}. Usage: jsuite stub test [--keep] [--only <suites>]`)
  }
  return opts
}

/** Runs the stub test's vitest suite in apps/jticket; its exit code is the command's. */
function cmdTest(args) {
  const opts = parseTest(args)
  const res = spawnSync('pnpm', ['--dir', path.join(ROOT, 'apps', 'jticket'), 'run', 'test:stub'], {
    stdio: 'inherit',
    env: { ...process.env, JSTUB_TEST_KEEP: opts.keep ? '1' : '', JSTUB_TEST_ONLY: opts.only },
  })
  if (res.error) throw new Refusal(`could not run the stub test: ${res.error.message}`)
  return res.status ?? 1
}

/** The file's bytes, or null when there is no such file. */
function readOrNull(file) {
  try {
    return readFileSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

/** Runs the named unit specs of the stub in stub/; vitest's exit code is the command's. */
function cmdUnit(args) {
  // `stub/…`, as a path from the repo's root gives it, is the same spec. From the first flag on, all is vitest's.
  const flag = args.findIndex((arg) => arg.startsWith('-'))
  const given = args.map((arg, i) => (flag === -1 || i < flag ? arg.replace(/^(?:\.\/)?stub\//, '') : arg))
  if (!given.length || given[0].startsWith('-')) throw new Refusal('name the unit specs to run, first: jsuite stub unit <spec…> [<vitest args>].')
  const run = (command, commandArgs) => {
    const res = spawnSync(command, commandArgs, { cwd: STUB, stdio: 'inherit' })
    if (res.error) throw new Refusal(`could not run ${path.basename(command)}: ${res.error.message}`)
    return res.status ?? 1
  }
  // pnpm keeps a copy of the lockfile it installed from: the same bytes, until the lockfile moves.
  const installed = readOrNull(path.join(STUB, 'node_modules', '.pnpm', 'lock.yaml'))
  if (!installed?.equals(readFileSync(path.join(STUB, 'pnpm-lock.yaml')))) {
    process.stdout.write('Installing the stub\'s dependencies in stub/, from its lockfile.\n')
    const status = run('pnpm', ['install', '--frozen-lockfile', '--config.confirm-modules-purge=false'])
    if (status !== 0) throw new Refusal(`the stub's install failed: pnpm exited ${status}.`)
  }
  return run(path.join(STUB, 'node_modules', '.bin', 'vitest'), ['run', '--config', 'vitest.unit.config.ts', ...given])
}

async function main(argv) {
  const [cmd, ...rest] = argv
  if (cmd === undefined || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    usage()
    return 0
  }
  if (cmd === 'new') {
    await cmdNew(rest)
    return 0
  }
  if (cmd === 'test') return cmdTest(rest)
  if (cmd === 'unit') return cmdUnit(rest)
  process.stderr.write(`jsuite stub: no command "${cmd}".\n`)
  usage(process.stderr)
  return 2
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  process.stderr.write(`jsuite stub: ${error instanceof Refusal || error instanceof AnswerRefused ? error.message : error.stack || error}\n`)
  process.exitCode = 1
}
