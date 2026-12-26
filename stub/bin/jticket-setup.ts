#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp jticket-setup`: registers the app with jTicket in one command —
 * the codebase, the worktree guide, the Fleet record, the app's verification
 * rules and the TODO project — all read from the app's own repo
 * (bin/lib/jticket-setup.ts). Run it after a clone on a new machine, and again
 * after the guide or the Fleet adapter changes: a second run changes nothing
 * but what the repo changed. An operator's own verification rules and their
 * verify ceiling are theirs: it keeps the one and never sends the other.
 *
 * It works on the main checkout whichever checkout it is run from. jTicket is
 * `JTICKET_URL`, else http://localhost:43000; with none answering there it
 * says so in one line and exits 1.
 *
 * `--print` sends nothing: it prints the calls a run would send, as one line
 * of JSON, and reaches no jTicket. The line is a list, in the order sent, of
 * `{ step, method, path, body }`; the steps are `codebase`, `worktree guide`
 * (its body holds the guide's `body` and `sources`), `Fleet record` (the
 * record's `state`, `run`, `locks` and `sources`), `verification rules` and
 * `TODO project`. It is how a check reads what jTicket would be sent, without
 * a jTicket to send it to; called without the runner it is
 *
 *   node_modules/.bin/tsx bin/jticket-setup.ts --print
 */
import fs from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { JTICKET_URL_DEFAULT, runSetup, setupCalls } from './lib/jticket-setup.js'
import { checkoutEnvironment } from './lib/slot.js'
import { Refusal, runCommand } from './lib/stack-commands.js'
import { success } from './lib/ui.js'

/** The parts of jTicket's answers the command prints, by step. */
interface Answers {
  'codebase': { path: string }
  'worktree guide': { guide: { sources: unknown[] }, state: string }
  'Fleet record': { environments: number, locks: number }
  'verification rules': { verificationRules: unknown[], verifyCeiling: string }
  'TODO project': { key: string, created: boolean }
}

/** A pipe's stdout is asynchronous on macOS, and runCommand exits: wait for the write to land. */
function write(text: string): Promise<void> {
  return new Promise<void>((resolve, reject) => process.stdout.write(text, error => (error ? reject(error) : resolve())))
}

await runCommand('jticket-setup', async () => {
  const args = process.argv.slice(2)
  const print = args.length === 1 && args[0] === '--print'
  if (args.length && !print)
    throw new Refusal('usage: jticket-setup [--print] (--print prints the calls as JSON and sends none; JTICKET_URL names the jTicket to use)', 2)
  const base = process.env.JTICKET_URL || JTICKET_URL_DEFAULT
  const { mainRoot } = checkoutEnvironment(fileURLToPath(new URL('..', import.meta.url)))
  const root = fs.realpathSync(mainRoot)
  if (print)
    return write(`${JSON.stringify(setupCalls(root))}\n`)
  const {
    'codebase': codebase,
    'worktree guide': guide,
    'Fleet record': fleet,
    'verification rules': rules,
    'TODO project': todo,
  } = await runSetup(base, setupCalls(root)) as Answers
  success(`Codebase ${codebase.path} is registered with jTicket at ${base}.`)
  success(`Worktree guide saved, verified, with ${guide.guide.sources.length} sources (${guide.state}).`)
  success(`Fleet record saved: ${fleet.environments} environments, ${fleet.locks} locks.`)
  success(`${rules.verificationRules.length} verification rules registered; verification is the ${rules.verifyCeiling} gate (Codebase settings sets it).`)
  success(`TODO project ${todo.key} ${todo.created ? 'created' : 'already there'}.`)
})
