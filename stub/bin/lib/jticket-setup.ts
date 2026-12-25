import fs from 'node:fs'
import path from 'node:path'
import { readAppFile } from './app.js'
import { importClosure, readSourceTree } from './import-graph.js'
import { Refusal } from './stack-commands.js'
import { GUIDE_FILE, guideSources } from './worktree-guide.js'

/**
 * `./<app> jticket-setup`: everything jTicket needs to run the app, written
 * from what the app's own repo holds (DOC-304, "The worktree guide and the
 * setup command"). Its six steps are five calls, in order:
 *
 * 1. register the codebase, by the main checkout's path;
 * 2. save the worktree guide, `docs/worktree-guide.md`, with the sources its
 *    `## Sources` section lists, as verified;
 * 3. save the Fleet record: `state`, `run` and `locks`, which call `tsx` and
 *    `node` directly, with the files they rest on as sources;
 * 4. and 5. register the four verification rules built from the app's name,
 *    and set verification to the full gate (one PATCH);
 * 6. get-or-create the codebase's TODO project.
 *
 * Each call replaces what it writes, or finds what is there, so a second run
 * leaves one codebase, one TODO project and the guide, record and rules the
 * repo holds now. It never reads or writes the decision register.
 *
 * `setupCalls` reads the repo and builds the calls; `runSetup` sends them.
 * Neither knows where jTicket is: the command passes `JTICKET_URL`, else
 * `http://localhost:43000`.
 */

export const JTICKET_URL_DEFAULT = 'http://localhost:43000'

/** jTicket's verification categories that the app's runners fall in. */
type RuleCategory = 'test' | 'e2e' | 'guards'

/** One of a codebase's verification rules, as `PATCH /api/repos` takes it: a regex source matched case-insensitively against one command. */
export interface VerificationRule {
  id: string
  category: RuleCategory
  pattern: string
}

/**
 * The four rules for the app named `app` (DOC-304's table). Each matches
 * `./<app> <command>` and `<app> <command>` after a path, and only this app's
 * name: `./<app>y check` and `./my<app> check` are another app's. The `bin/…`
 * forms need none: jTicket's built-in rules already match them.
 */
export function verificationRules(app: string): VerificationRule[] {
  // Written into the regex as is: app.json's name is lowercase letters and digits (`nameProblem`).
  const runner = `(^|[\\s/])${app}\\s+`
  return [
    { id: `${app}-verification-sweep`, category: 'test', pattern: `${runner}verification-sweep\\b` },
    { id: `${app}-test`, category: 'test', pattern: `${runner}test-(unit|be|fe)\\b` },
    { id: `${app}-test-e2e`, category: 'e2e', pattern: `${runner}test-e2e\\b` },
    { id: `${app}-check`, category: 'guards', pattern: `${runner}check\\b` },
  ]
}

/** The Fleet adapter's two scripts, from the app's root. */
const FLEET_SCRIPT = 'bin/fleet.ts'
const FLEET_LOCKS_SCRIPT = 'bin/fleet-locks.mjs'

/** The Fleet record's commands. jTicket polls `state` and `locks` every few seconds, so they call tsx and node directly, never the `./<app>` runner. */
export const FLEET_COMMANDS = {
  state: ['node_modules/.bin/tsx', FLEET_SCRIPT, 'state'],
  run: ['node_modules/.bin/tsx', FLEET_SCRIPT, 'run', '{env}', '{action}', '{params}'],
  locks: ['node', FLEET_LOCKS_SCRIPT],
} as const

/**
 * The files the Fleet record rests on, sorted: `bin/fleet.ts` and every
 * module of the app it imports, `bin/fleet-locks.mjs` (which imports none),
 * and `app.json`, where the names and ports come from. A change to one of
 * them marks the record stale in jTicket.
 */
export function fleetSources(root: string): string[] {
  const { reached } = importClosure(readSourceTree(root), [FLEET_SCRIPT])
  return [...new Set([...reached.keys(), FLEET_LOCKS_SCRIPT, 'app.json'])].sort()
}

/** The calls, by what each sets up; a refusal names it, and `runSetup` keys its answers by it. */
export type SetupStep = 'codebase' | 'worktree guide' | 'Fleet record' | 'verification rules' | 'TODO project'

/** One call to jTicket's API. */
export interface SetupCall {
  step: SetupStep
  method: 'POST' | 'PUT' | 'PATCH'
  /** From jTicket's root, with its query. */
  path: string
  body: Record<string, unknown>
}

/**
 * The five calls for the app whose main checkout is `root`, in order. Reads
 * `app.json`, the guide and the Fleet adapter's import graph; refuses in one
 * line when the guide is missing or lists no sources.
 */
export function setupCalls(root: string): SetupCall[] {
  const { name } = readAppFile(root)
  const repo = encodeURIComponent(root)
  const author = `${name} jticket-setup`

  const guideFile = path.join(root, GUIDE_FILE)
  if (!fs.existsSync(guideFile))
    throw new Refusal(`no worktree guide at ${GUIDE_FILE}`)
  const guide = fs.readFileSync(guideFile, 'utf8')
  const sources = guideSources(guide)
  if (!sources.length)
    throw new Refusal(`${GUIDE_FILE} has no ## Sources section listing the files it rests on`)

  return [
    { step: 'codebase', method: 'POST', path: '/api/repos', body: { path: root } },
    {
      step: 'worktree guide',
      method: 'PUT',
      path: `/api/repos/worktree?repo=${repo}`,
      // The guide file is a source too: an edit to it, unsaved, reads as stale.
      // No `root`: a sandbox goes under the `.worktrees/` of the checkout it is cut in, the guide says which.
      body: { body: guide, sources: [GUIDE_FILE, ...sources], verified: true, author },
    },
    {
      step: 'Fleet record',
      method: 'PUT',
      path: `/api/fleet/record?repo=${repo}`,
      body: {
        state: [...FLEET_COMMANDS.state],
        run: [...FLEET_COMMANDS.run],
        locks: [...FLEET_COMMANDS.locks],
        notes: `Written by \`./${name} jticket-setup\` from the app's ${FLEET_SCRIPT} and ${FLEET_LOCKS_SCRIPT}; run it again after either changes.`,
        sources: fleetSources(root),
        verified: true,
        author,
      },
    },
    {
      step: 'verification rules',
      method: 'PATCH',
      path: `/api/repos?path=${repo}`,
      body: { verificationRules: verificationRules(name), verifyCeiling: 'full' },
    },
    { step: 'TODO project', method: 'POST', path: '/api/projects/todo', body: { repo: root } },
  ]
}

/** `fetch`'s shape, as far as `runSetup` uses it, so a spec can answer for jTicket. */
export type Fetch = (url: string, init: { method: string, headers: Record<string, string>, body: string }) => Promise<{ ok: boolean, status: number, text: () => Promise<string> }>

/** What jTicket's error body says, in one line: its `statusMessage`, else its `message`, else the body itself. */
function errorText(status: number, body: string): string {
  let message = body
  try {
    const parsed = JSON.parse(body) as { statusMessage?: unknown, message?: unknown }
    message = String(parsed.statusMessage || parsed.message || body)
  }
  catch {}
  return `${status}${message.trim() ? ` ${message.trim().split('\n')[0]}` : ''}`
}

/**
 * Sends `calls` to the jTicket at `base`, in order, and returns each answer
 * by its step (`null` for an empty one). Stops at the first that fails:
 * jTicket not answering is one line that says so; a refusal names the step
 * and what jTicket said.
 */
export async function runSetup(base: string, calls: SetupCall[], fetchFn: Fetch = fetch as unknown as Fetch): Promise<Partial<Record<SetupStep, unknown>>> {
  const answers: Partial<Record<SetupStep, unknown>> = {}
  for (const [i, call] of calls.entries()) {
    let response: Awaited<ReturnType<Fetch>>
    try {
      response = await fetchFn(`${base.replace(/\/+$/, '')}${call.path}`, {
        method: call.method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(call.body),
      })
    }
    catch {
      throw new Refusal(i === 0
        ? `jTicket is not running at ${base}: start it (or set JTICKET_URL to the one to use) and run this again`
        : `jTicket at ${base} stopped answering at the ${call.step}: run this again once it is up`)
    }
    const text = await response.text()
    if (!response.ok)
      throw new Refusal(`jTicket refused the ${call.step}: ${errorText(response.status, text)}`)
    answers[call.step] = text ? JSON.parse(text) : null
  }
  return answers
}
