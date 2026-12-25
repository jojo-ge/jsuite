#!/usr/bin/env node
// jsuite stub — make an app from jStub (stub/ in this repo). `./jsuite stub …`
// hands its arguments here.
//
//   jsuite stub                                   lists the commands
//   jsuite stub new <name> --dir <folder> [--base <n>] [--no-start]
//   jsuite stub test [--keep] [--only <suites>]
//
// `new` copies the files git knows under stub/ into the folder, renames the
// placeholder `stubapp` (and `STUBAPP`, `Stubapp`) to the name in file contents
// and file names, writes the port base into the app's app.json, creates `.env`
// with generated secrets, and makes a fresh git repo on `main`. Every check runs
// before the first write; nothing is ever deleted. Then it starts the app it
// made through the app's own runner — the frozen install, `env`, `up`, and
// `db-seed` (migrate and seed) — and ends with the app's `.local` address and
// its `localhost` port. A failed step stops it with one line naming the step.
// It refuses before the copy when Docker is not OrbStack; --no-start stops
// after the copy, and skips that check. With no --base it takes the
// first free block: one no codebase registered in jTicket holds, with nothing
// listening on its ports.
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
// Plain node, no dependencies, no import from jTicket (DOC-305). The decisions
// are in bin/lib/stub.mjs.
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BLOCK_SIZE,
  appAddresses,
  baseProblem,
  blockListening,
  chooseBase,
  copyStub,
  gitInit,
  nameProblem,
  orbstackProblem,
  registeredBases,
  runSteps,
  startSteps,
  stepFailure,
  stubFiles,
  targetProblem,
  writeAppFile,
  writeEnv,
} from './lib/stub.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STUB = path.join(ROOT, 'stub')
const JTICKET_URL = process.env.JTICKET_URL || 'http://localhost:43000'

const COMMANDS = [
  ['new <name> --dir <folder> [--base <n>] [--no-start]', 'make an app from stub/ in a new or empty folder, and start it'],
  ['test [--keep] [--only <suites>]', 'make a throwaway app in ~/code/jstub-test, run its verification sweep, its slot and sandbox check, its Fleet contract check and its check of what jTicket reads of it (--only: those suites and checks), and remove it'],
]

class Refusal extends Error {}

/** @param {NodeJS.WritableStream} out */
function usage(out = process.stdout) {
  out.write('Usage: jsuite stub <command>\n\nCommands:\n')
  const width = Math.max(...COMMANDS.map(([cmd]) => cmd.length)) + 1
  for (const [cmd, what] of COMMANDS) out.write(`  ${cmd.padEnd(width)} ${what}\n`)
}

/** `new`'s arguments: the name, and the flags. Anything else is refused. */
function parseNew(args) {
  const opts = { name: undefined, dir: undefined, base: undefined, start: true }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--no-start') {
      opts.start = false
      continue
    }
    const flag = arg.match(/^--(dir|base)(?:=(.*))?$/)
    if (flag) {
      const value = flag[2] ?? args[++i]
      if (value === undefined || value === '') throw new Refusal(`--${flag[1]} needs a value.`)
      opts[flag[1]] = value
    } else if (arg.startsWith('-')) {
      throw new Refusal(`unknown flag ${arg}. Usage: jsuite stub new <name> --dir <folder> [--base <n>] [--no-start]`)
    } else if (opts.name === undefined) {
      opts.name = arg
    } else {
      throw new Refusal(`one name only; got "${opts.name}" and "${arg}".`)
    }
  }
  if (opts.name === undefined) throw new Refusal('give the app\'s name: jsuite stub new <name> --dir <folder>')
  if (opts.dir === undefined) throw new Refusal('give the folder with --dir <folder>; the app\'s name is not its folder.')
  return opts
}

async function cmdNew(args) {
  const opts = parseNew(args)

  // Every check, before anything is written.
  const nameIssue = nameProblem(opts.name)
  if (nameIssue) throw new Refusal(nameIssue)
  const name = opts.name

  const target = path.resolve(opts.dir)
  const targetIssue = targetProblem(target)
  if (targetIssue) throw new Refusal(targetIssue)
  if (target === ROOT || target.startsWith(ROOT + path.sep))
    throw new Refusal(`${target} is inside the jSuite checkout, whose pnpm workspace would take it in; give a folder outside ${ROOT}.`)

  const files = stubFiles(STUB)
  if (!files.length) throw new Refusal(`git knows no files under ${STUB}.`)

  const registered = await registeredBases(JTICKET_URL)
  if (registered === null)
    process.stdout.write(`jTicket does not answer at ${JTICKET_URL}: the port blocks of its codebases cannot be skipped, so a block is checked by what listens on it alone.\n`)
  const taken = registered ?? new Map()

  let base
  if (opts.base !== undefined) {
    base = /^\d+$/.test(opts.base) ? Number(opts.base) : opts.base
    const baseIssue = baseProblem(base)
    if (baseIssue) throw new Refusal(baseIssue)
    if (taken.has(base)) throw new Refusal(`The block from ${base} is ${taken.get(base)}'s.`)
    if (await blockListening(base)) throw new Refusal(`Something listens on a port from ${base} to ${base + BLOCK_SIZE - 1}.`)
  } else {
    base = await chooseBase({ taken: new Set(taken.keys()), listening: blockListening })
    if (base === null) throw new Refusal('No port block is free.')
  }

  // Last before the copy: an app that cannot start here is not made, unless
  // the caller asked for no start.
  if (opts.start) {
    const dockerIssue = orbstackProblem()
    if (dockerIssue) throw new Refusal(dockerIssue)
  }

  // The writes. A failure here stops with what was done; nothing is removed.
  const copied = copyStub(STUB, files, target, name)
  writeAppFile(target, name, base)
  const secrets = writeEnv(target)
  gitInit(target)

  const out = [
    `Made ${name} in ${target}`,
    `  ${copied.length} files copied from stub/, renamed for ${name}`,
    `  port block ${base}–${base + BLOCK_SIZE - 1} (app.json)`,
    `  .env with generated ${secrets.length ? secrets.join(', ') : 'secrets: none asked for'}`,
    '  a git repo on main, nothing committed',
  ]
  if (!opts.start) out.push('', `Next: pnpm install --frozen-lockfile, then ./${name} env to fill in the rest of .env, ./${name} up and ./${name} db-seed.`)
  process.stdout.write(`${out.join('\n')}\n`)
  if (!opts.start) return

  // The start step, through the app's own runner. A failed step stops here,
  // with one line naming it; nothing made above is removed.
  const failed = runSteps(startSteps(name), target)
  if (failed) throw new Refusal(stepFailure(failed, target))
  const { local, localhost } = appAddresses(name, base)
  process.stdout.write(`\n${name} is running:\n  ${local}\n  ${localhost}\n`)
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
  process.stderr.write(`jsuite stub: no command "${cmd}".\n`)
  usage(process.stderr)
  return 2
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  process.stderr.write(`jsuite stub: ${error instanceof Refusal ? error.message : error.stack || error}\n`)
  process.exitCode = 1
}
