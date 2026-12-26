import fs from 'node:fs'
import path from 'node:path'
import { readAppFile } from './app.js'
import { importClosure, readSourceTree } from './import-graph.js'
import { Refusal } from './stack-commands.js'
import { GUIDE_FILE, guideSources } from './worktree-guide.js'

/**
 * `./<app> jticket-setup`: everything jTicket needs to run the app, written
 * from what the app's own repo holds. Its six steps are five calls, in order:
 *
 * 1. register the codebase, by the main checkout's path;
 * 2. save the worktree guide, `docs/worktree-guide.md`, with the sources its
 *    `## Sources` section lists and the modules those import
 *    (`guideSourceFiles`), as verified;
 * 3. save the Fleet record: `state`, `run` and `locks`, which call `tsx` and
 *    `node` directly, with the files they rest on as sources;
 * 4. and 5. read the codebase's verification rules and register the four
 *    built from the app's name in place of their earlier copies (a GET, then
 *    one PATCH);
 * 6. get-or-create the codebase's TODO project.
 *
 * Each call replaces what it owns, or finds what is there, so a second run
 * leaves one codebase, one TODO project and the guide, record and rules the
 * repo holds now. It owns only what the repo defines. Of the verification
 * rules, those are the ones whose id starts `<app>-`: a rule under that prefix
 * that the repo no longer defines is removed, so an operator names a rule of
 * their own any other way (Codebase settings names one `codebase-<n>`), and it
 * is kept. The verify ceiling — the operator's, in Codebase settings — is
 * never sent, so it stays what they set (the full gate until they set one).
 * It never reads or writes the decision register.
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
 * The four rules for the app named `app`. Each matches
 * `./<app> <command>` and `<app> <command>` after a path, and only this app's
 * name: `./<app>y check` and `./my<app> check` are another app's. The `bin/…`
 * forms need none: jTicket's built-in rules already match them.
 *
 * The sweep is `guards`, as `check` is, and as jTicket's built-in rule for
 * another codebase's `verification-sweep` is: it is the gate, over whatever
 * suites it selects, not one test suite. Under `test` its time would be
 * counted with the unit suites' here and with the guards' there, so
 * Analytics could not compare the two codebases.
 */
export function verificationRules(app: string): VerificationRule[] {
  // Written into the regex as is: app.json's name is lowercase letters and digits (`nameProblem`).
  const runner = `(^|[\\s/])${app}\\s+`
  return [
    { id: `${app}-verification-sweep`, category: 'guards', pattern: `${runner}verification-sweep\\b` },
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

/** Where the app's own modules are, from its root. */
const LIB_FOLDER = 'bin/lib/'

/**
 * The files the guide rests on, as jTicket is told them: the ones its
 * `## Sources` section lists (`listed`), in its order, then every file of the
 * app that the listed `bin/lib/` modules import, followed to the end, sorted.
 * The section is written by hand and names the modules the guide describes;
 * what a module does also lives in the modules it imports, which nobody
 * lists by hand: the host mirror's install rule the guide describes is in
 * install-freshness.ts and host-install.ts, which e2e-sandbox.ts imports. A
 * change to one of those marks the guide stale in jTicket, as a change to a
 * listed file does.
 *
 * A listed script (`bin/<command>.ts`) is there for the command's own
 * arguments, and its imports are not followed: every command's whole graph is
 * more files than the 50 jTicket takes as one guide's sources. So a module
 * the guide describes that no listed module imports is listed by hand.
 */
export function guideSourceFiles(root: string, listed: readonly string[]): string[] {
  const { reached } = importClosure(readSourceTree(root), listed.filter(source => source.startsWith(LIB_FOLDER)))
  return [...new Set([...listed, ...[...reached.keys()].sort()])]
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
  /**
   * Read the codebase `repo` first (`GET /api/repos`), and send the body with
   * its `verificationRules` laid over the ones jTicket holds there
   * (`mergeVerificationRules`, for the app named `app`), so a rule the
   * operator added stays.
   */
  mergeRules?: { repo: string, app: string }
}

/**
 * The codebase's rules as setup leaves them for the app named `app`. Setup
 * owns every rule whose id starts `<app>-`: the ids are built from the app's
 * name, which has no hyphen, so no other app's rule and no rule Codebase
 * settings names (`codebase-<n>`) starts so. Each of `owned` takes the place
 * of the one of its id, the owned ones the codebase lacks go after the rest,
 * and a rule under the prefix that is not in `owned` — one setup defined
 * before and no longer does — is dropped. Every other rule is the operator's
 * and stays where it is.
 */
export function mergeVerificationRules(current: readonly VerificationRule[], owned: readonly VerificationRule[], app: string): VerificationRule[] {
  const ours = new Map(owned.map(rule => [rule.id, rule]))
  const kept = current.filter(rule => ours.has(rule.id) || !rule.id.startsWith(`${app}-`))
  const held = new Set(kept.map(rule => rule.id))
  return [...kept.map(rule => ours.get(rule.id) ?? rule), ...owned.filter(rule => !held.has(rule.id))]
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
      body: { body: guide, sources: [GUIDE_FILE, ...guideSourceFiles(root, sources)], verified: true, author },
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
      body: { verificationRules: verificationRules(name) },
      mergeRules: { repo: root, app: name },
    },
    { step: 'TODO project', method: 'POST', path: '/api/projects/todo', body: { repo: root } },
  ]
}

/** `fetch`'s shape, as far as `runSetup` uses it, so a spec can answer for jTicket. */
export type Fetch = (url: string, init: { method: string, headers: Record<string, string>, body?: string }) => Promise<{ ok: boolean, status: number, text: () => Promise<string> }>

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
 * by its step (`null` for an empty one). A call with `mergeRules` is preceded
 * by a `GET /api/repos`, whose answer goes into its body and is not returned;
 * a codebase that read does not list counts as one with no rules. Stops at the
 * first that fails:
 * jTicket not answering is one line that says so; a refusal names the step
 * and what jTicket said.
 */
export async function runSetup(base: string, calls: SetupCall[], fetchFn: Fetch = fetch as unknown as Fetch): Promise<Partial<Record<SetupStep, unknown>>> {
  const answers: Partial<Record<SetupStep, unknown>> = {}
  let sent = 0
  /** One request; its parsed answer, `null` for an empty one. */
  async function send(step: SetupStep, method: string, path: string, body?: Record<string, unknown>): Promise<unknown> {
    let response: Awaited<ReturnType<Fetch>>
    try {
      response = await fetchFn(`${base.replace(/\/+$/, '')}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    }
    catch {
      throw new Refusal(sent === 0
        ? `jTicket is not running at ${base}: start it (or set JTICKET_URL to the one to use) and run this again`
        : `jTicket at ${base} stopped answering at the ${step}: run this again once it is up`)
    }
    sent++
    const text = await response.text()
    if (!response.ok)
      throw new Refusal(`jTicket refused the ${step}: ${errorText(response.status, text)}`)
    return text ? JSON.parse(text) : null
  }
  for (const call of calls) {
    let body = call.body
    if (call.mergeRules) {
      const { repos } = (await send(call.step, 'GET', '/api/repos') ?? {}) as { repos?: { path?: string, verificationRules?: VerificationRule[] }[] }
      const { repo, app } = call.mergeRules
      const known = (repos ?? []).find(row => row.path === repo)
      body = { ...body, verificationRules: mergeVerificationRules(known?.verificationRules ?? [], body.verificationRules as VerificationRule[], app) }
    }
    answers[call.step] = await send(call.step, call.method, call.path, body)
  }
  return answers
}
