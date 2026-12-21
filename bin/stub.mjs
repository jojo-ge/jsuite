#!/usr/bin/env node
// jsuite stub — make an app from jStub (stub/ in this repo). `./jsuite stub …`
// hands its arguments here.
//
//   jsuite stub                                   lists the commands
//   jsuite stub new <name> --dir <folder> [--base <n>]
//
// `new` copies the files git knows under stub/ into the folder, renames the
// placeholder `stubapp` (and `STUBAPP`, `Stubapp`) to the name in file contents
// and file names, writes the port base into the app's app.json, creates `.env`
// with generated secrets, and makes a fresh git repo on `main`. Every check runs
// before the first write; nothing is ever deleted. With no --base it takes the
// first free block: one no codebase registered in jTicket holds, with nothing
// listening on its ports.
//
// Plain node, no dependencies, no import from jTicket (DOC-305). The decisions
// are in bin/lib/stub.mjs.
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  BLOCK_SIZE,
  baseProblem,
  blockListening,
  chooseBase,
  copyStub,
  gitInit,
  nameProblem,
  registeredBases,
  stubFiles,
  targetProblem,
  writeAppFile,
  writeEnv,
} from './lib/stub.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STUB = path.join(ROOT, 'stub')
const JTICKET_URL = process.env.JTICKET_URL || 'http://localhost:43000'

const COMMANDS = [
  ['new <name> --dir <folder> [--base <n>]', 'make an app from stub/ in a new or empty folder'],
]

class Refusal extends Error {}

/** @param {NodeJS.WritableStream} out */
function usage(out = process.stdout) {
  out.write('Usage: jsuite stub <command>\n\nCommands:\n')
  for (const [cmd, what] of COMMANDS) out.write(`  ${cmd.padEnd(42)} ${what}\n`)
}

/** `new`'s arguments: the name, and the flags. Anything else is refused. */
function parseNew(args) {
  const opts = { name: undefined, dir: undefined, base: undefined }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const flag = arg.match(/^--(dir|base)(?:=(.*))?$/)
    if (flag) {
      const value = flag[2] ?? args[++i]
      if (value === undefined || value === '') throw new Refusal(`--${flag[1]} needs a value.`)
      opts[flag[1]] = value
    } else if (arg.startsWith('-')) {
      throw new Refusal(`unknown flag ${arg}. Usage: jsuite stub new <name> --dir <folder> [--base <n>]`)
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
    '',
    `Next: pnpm install --frozen-lockfile, then ./${name} env to fill in the rest of .env.`,
  ]
  process.stdout.write(`${out.join('\n')}\n`)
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
