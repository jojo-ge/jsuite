// Driving Herdr (the terminal workspace manager) from jTicket.
//
// The adapter itself lives in @jsuite/herdr: binary
// resolution, JSON exec, state cache, workspace/tab/pane topology, agent
// start with its retry dance. Re-exported here so Nitro auto-imports keep
// working for the herdr routes. jTicket's own topology choices: one workspace
// per project (label = project title, cwd = the repo), ticket work as panes
// packed up to four per 'PROJ-n' tab, merge jobs as their own single-pane tab
// ('PROJ-2 · merge'). Everything created --no-focus; focus moves only through
// the explicit focus endpoint.
//
// Everything degrades: no herdr binary or no running server ⇒ state reports
// { available: false } and the UI hides the buttons.
//
// The calls that create panes or talk to claude are wrapped here for
// sandbox mode (server/utils/sandbox.ts): a sandbox makes panes only in its
// writable repos, and every prompt it sends — and every session it starts —
// is pointed back at the sandbox's own jTicket. Outside a sandbox the
// wrappers pass straight through.
import * as herdr from '@jsuite/herdr'
import { assertDispatchAllowed, sessionClaudeArgs, sessionPrompt } from './sandbox'
import { linkedWorkspace, linkWorkspace, noteDispatch } from './herdrBridge'
import { typedHandoff } from './handoffs'

export {
  HerdrError,
  herdrJson,
  herdrState,
  invalidateHerdrState,
  renamePane,
  focusHerdrWindow,
  withHerdrLock,
} from '@jsuite/herdr'
export type { HerdrTab, HerdrWorkspace, HerdrState } from '@jsuite/herdr'

export function ensureHerdrWorkspace(label: string, cwd: string) {
  assertDispatchAllowed(cwd)
  return herdr.ensureHerdrWorkspace(label, cwd)
}

export function createJobTab(workspaceId: string, baseLabel: string, cwd: string) {
  assertDispatchAllowed(cwd)
  return herdr.createJobTab(workspaceId, baseLabel, cwd)
}

/**
 * A project's workspace (DOC-92): the one it is linked to (recorded id, or
 * jTicket's `project` token on it), else found or made by title as before —
 * and linked from then on, so renaming either side never orphans it.
 */
export async function ensureProjectWorkspace(project: { key: string; title: string }, cwd: string) {
  assertDispatchAllowed(cwd)
  return herdr.withHerdrLock(async () => {
    const linked = await linkedWorkspace(project)
    if (linked) return { workspaceId: linked, freshTab: null }
    const made = await herdr.ensureHerdrWorkspace(project.title, cwd)
    try {
      linkWorkspace(project.key, herdr.herdrSessionName(), made.workspaceId, project.title, !!made.freshTab)
    } catch (err) {
      console.error(`[jticket] could not link ${project.key} to its herdr workspace:`, (err as Error)?.message ?? err)
    }
    return made
  })
}

/** The `--session-id` a dispatch hands claude ('' when none). */
function sessionIdOf(args: string[] | undefined): string {
  const i = (args ?? []).indexOf('--session-id')
  return i >= 0 ? String(args![i + 1] ?? '') : ''
}

export async function startClaudeIn(paneId: string, name: string, prompt: string, opts: { args?: string[]; cwd?: string } = {}) {
  // A hand-off that opens with a command and is too long to run as one is typed
  // in part, the rest kept for the session to fetch (handoffs.ts) — here, the
  // one door every dispatch goes through, so no caller can type a long one whole.
  // It also names the file of the skill the hand-off asks for; `cwd` finds one the codebase carries.
  const { args = [], cwd } = opts
  const typed = typedHandoff(sessionPrompt(prompt), sessionIdOf(args), cwd)
  const agent = await herdr.startClaudeIn(paneId, name, typed, { args: [...args, ...sessionClaudeArgs()] })
  // The join key (DOC-92): which pane this session lives in, before any token lands.
  noteDispatch(sessionIdOf(args), paneId)
  return agent
}

export function submitPrompt(agentName: string, prompt: string) {
  return herdr.submitPrompt(agentName, sessionPrompt(prompt))
}

/**
 * A shell pane for a ticket: the first ticket tab (label = project key, then
 * 'KEY · 2', …) with room, split 2×2-wise; a fresh tab when they're all full.
 * Merge tabs ('KEY · merge…') are never packed with ticket panes — the packed
 * tab regex only matches 'KEY' / 'KEY · <number>'.
 */
export function acquireTicketPane(workspaceId: string, baseLabel: string, cwd: string, freshTab: { tabId: string; paneId: string } | null) {
  return acquirePackedPane(workspaceId, baseLabel, cwd, freshTab)
}

/** A pane packed 2×2-wise into the first `baseLabel` tab with room — the review engine's reviewer tabs ('review K'). */
export function acquirePackedPane(workspaceId: string, baseLabel: string, cwd: string, freshTab: { tabId: string; paneId: string } | null) {
  assertDispatchAllowed(cwd)
  return herdr.acquirePackedPane(workspaceId, baseLabel, cwd, freshTab)
}
