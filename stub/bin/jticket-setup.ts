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

await runCommand('jticket-setup', async () => {
  if (process.argv.length > 2)
    throw new Refusal('usage: jticket-setup (it takes no arguments; JTICKET_URL names the jTicket to use)', 2)
  const base = process.env.JTICKET_URL || JTICKET_URL_DEFAULT
  const { mainRoot } = checkoutEnvironment(fileURLToPath(new URL('..', import.meta.url)))
  const root = fs.realpathSync(mainRoot)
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
