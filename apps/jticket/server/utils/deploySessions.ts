// The two sessions a deploy that went out starts, in herdr, and the answer
// that starts them: its **inspection** (one Opus 5.5 session checks what
// production runs and works the post-deploy tickets due for it, reading only)
// and its **release notes** (one Opus 5.5 session writes everything the
// window shipped, as a doc on the Post-deploy project). The records and
// their rules are deploys.ts and app/utils/deploys.ts; this file only
// dispatches, marks and cancels.
//
// Both go into the codebase's own herdr workspace (the monitors' and the
// worktree kickoff's), one tab each:   DEP-4 · inspect      DEP-4 · release notes
import type { Deploy, DeploySession, DeployView, TicketLine } from '../../app/utils/deploys'
import { deployView, ensureStanding, findDeploy, markDeploy } from './deploys'
import type { Store } from './store'

const inspectTab = (deploy: Pick<Deploy, 'key'>) => `${deploy.key} · inspect`
const notesTab = (deploy: Pick<Deploy, 'key'>) => `${deploy.key} · release notes`

/** The deploy `ref` names (DEP-n or its id), or a 404. */
export function deployByRef(store: Store, ref: unknown): Deploy {
  const deploy = findDeploy(store, ref)
  if (!deploy) throw createError({ statusCode: 404, statusMessage: `deploy ${String(ref ?? '')} not found` })
  return deploy
}

/** Is the session a mark names still in herdr? Unknown (herdr down) counts as live. */
async function sessionLive(running: DeploySession): Promise<boolean> {
  const agents = await herdrAgents()
  return agents?.has(running.agent) ?? true
}

function codebaseOf(store: Store, repoPath: string): { path: string; slug?: string } {
  return findKnownRepo(store, repoPath) ?? { path: repoPath }
}

export interface DeployStart {
  agent: string
  paneId: string
  sessionId: string
  workspace: string
}

/**
 * POST /api/deploys/:key/inspection — dispatch (or re-run) the inspection.
 * 409 for a deploy that hasn't gone out, and while an inspection herdr still
 * lists is out; one whose session is gone is replaced. What an earlier
 * inspection reported stays on show until the new one reports.
 */
export async function startDeployInspection(ref: unknown): Promise<DeployStart> {
  let store = loadStore()
  let deploy = deployByRef(store, ref)
  if (deploy.status !== 'deployed') throw createError({ statusCode: 409, statusMessage: `${deploy.key} has not gone out — mark it deployed first (POST /api/deploys/${deploy.key}/mark {deployed: true})` })
  const out = deploy.inspection?.running
  if (out && (await sessionLive(out))) {
    throw createError({ statusCode: 409, statusMessage: `an inspection of ${deploy.key} is already running (since ${out.startedAt}) — cancel it first to start over` })
  }
  const { postdeploy } = ensureStanding(store, deploy.repo)
  const prompt = deployPrompt(store, 'deploy:inspect', deploy.repo, { deploy, project: postdeploy })
  const res = await dispatchCodebaseSession(codebaseOf(store, deploy.repo), inspectTab(deploy), prompt, {
    agent: `deploy-inspect-${deploy.key}`,
    role: 'deploy-inspect',
    model: DEPLOY_INSPECT_MODEL,
    effort: DEPLOY_INSPECT_EFFORT,
    project: postdeploy,
  })
  // Re-read: the dispatch took seconds and the store may have moved on.
  store = loadStore()
  deploy = deployByRef(store, deploy.id)
  const was = deploy.inspection
  deploy.inspection = {
    running: { agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, startedAt: now() },
    reportedAt: was?.reportedAt ?? null,
    sessionId: was?.sessionId ?? '',
    status: was?.status ?? '',
    live: was?.live ?? '',
    summary: was?.summary ?? '',
    checks: was?.checks ?? [],
  }
  deploy.updatedAt = now()
  saveStore(store)
  return { agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, workspace: res.workspace }
}

/** DELETE /api/deploys/:key/inspection — close the session's tab and take the mark off. What an earlier one reported stays. */
export async function cancelDeployInspection(ref: unknown): Promise<boolean> {
  const store = loadStore()
  const deploy = deployByRef(store, ref)
  if (!deploy.inspection?.running) return false
  deploy.inspection = deploy.inspection.reportedAt ? { ...deploy.inspection, running: null } : null
  deploy.updatedAt = now()
  saveStore(store)
  await closeCodebaseTabs(new Set([inspectTab(deploy)]), { evenIfBusy: true })
  return true
}

/**
 * POST /api/deploys/:key/release-notes — dispatch (or re-run) the session
 * that writes the release notes. 409 for a deploy that hasn't gone out, and
 * while one herdr still lists is out. The doc an earlier session wrote stays
 * linked until the new one reports its own.
 */
export async function startDeployNotes(ref: unknown): Promise<DeployStart> {
  let store = loadStore()
  let deploy = deployByRef(store, ref)
  if (deploy.status !== 'deployed') throw createError({ statusCode: 409, statusMessage: `${deploy.key} has not gone out — release notes are written for a deploy that did` })
  const out = deploy.notes?.running
  if (out && (await sessionLive(out))) {
    throw createError({ statusCode: 409, statusMessage: `a session is already writing ${deploy.key}'s release notes (since ${out.startedAt}) — cancel it first to start over` })
  }
  const { postdeploy } = ensureStanding(store, deploy.repo)
  const prompt = deployPrompt(store, 'deploy:notes', deploy.repo, { deploy, project: postdeploy })
  const res = await dispatchCodebaseSession(codebaseOf(store, deploy.repo), notesTab(deploy), prompt, {
    agent: `deploy-notes-${deploy.key}`,
    role: 'deploy-notes',
    model: DEPLOY_NOTES_MODEL,
    effort: DEPLOY_NOTES_EFFORT,
    project: postdeploy,
  })
  store = loadStore()
  deploy = deployByRef(store, deploy.id)
  const was = deploy.notes
  deploy.notes = {
    running: { agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, startedAt: now() },
    reportedAt: was?.reportedAt ?? null,
    sessionId: was?.sessionId ?? '',
    summary: was?.summary ?? '',
    docId: was?.docId ?? '',
    docKey: was?.docKey ?? '',
    documentKey: was?.documentKey ?? '',
  }
  deploy.updatedAt = now()
  saveStore(store)
  return { agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, workspace: res.workspace }
}

/** DELETE /api/deploys/:key/release-notes — close the session's tab and take the mark off. Notes already written stay linked. */
export async function cancelDeployNotes(ref: unknown): Promise<boolean> {
  const store = loadStore()
  const deploy = deployByRef(store, ref)
  if (!deploy.notes?.running) return false
  deploy.notes = deploy.notes.reportedAt ? { ...deploy.notes, running: null } : null
  deploy.updatedAt = now()
  saveStore(store)
  await closeCodebaseTabs(new Set([notesTab(deploy)]), { evenIfBusy: true })
  return true
}

/** How one of the two sessions' dispatch went. The answer stands either way. */
export interface DeployStarted {
  started: boolean
  /** Why it did not start ('' when it did). */
  why: string
  agent: string
  paneId: string
}

async function tryStart(start: () => Promise<DeployStart>, asked: boolean): Promise<DeployStarted> {
  if (!asked) return { started: false, why: 'not asked for', agent: '', paneId: '' }
  try {
    const res = await start()
    return { started: true, why: '', agent: res.agent, paneId: res.paneId }
  } catch (err: any) {
    return { started: false, why: String(err?.statusMessage ?? err?.message ?? err), agent: '', paneId: '' }
  }
}

export interface DeployAnswer {
  deploy: DeployView
  /** The post-deploy tickets this deploy made due — [] when it did not ship. */
  due: TicketLine[]
  /** What was still open in Pre-deploy when it was answered: it went out over these. */
  openPredeploy: TicketLine[]
  inspection: DeployStarted
  releaseNotes: DeployStarted
}

/**
 * POST /api/deploys/:key/mark {deployed, head?, note?, inspect?, notes?} —
 * record the answer, then, for a deploy that went out, start its inspection
 * and its release notes (unless `inspect: false` / `notes: false`). The
 * answer never waits on the sessions: when one can't start (herdr down, a
 * sandbox) the deploy is marked all the same and its `why` says so — the
 * Deploys page's buttons start it later.
 */
export async function answerDeploy(ref: unknown, body: { deployed?: unknown; head?: unknown; note?: unknown; inspect?: unknown; notes?: unknown }): Promise<DeployAnswer> {
  const store = loadStore()
  const deploy = deployByRef(store, ref)
  const marked = markDeploy(store, deploy, body, now())
  if (!marked.ok) throw createError({ statusCode: marked.status, statusMessage: marked.error, data: marked.data })
  saveStore(store)
  const wentOut = deploy.status === 'deployed'
  if (!wentOut) {
    // An answer changed to "did not ship" leaves nothing for its sessions to do.
    await cancelDeployInspection(deploy.id).catch(() => false)
    await cancelDeployNotes(deploy.id).catch(() => false)
  }
  const inspection = wentOut ? await tryStart(() => startDeployInspection(deploy.id), body.inspect !== false) : { started: false, why: 'it did not ship', agent: '', paneId: '' }
  const releaseNotes = wentOut ? await tryStart(() => startDeployNotes(deploy.id), body.notes !== false) : { started: false, why: 'it did not ship', agent: '', paneId: '' }
  const after = loadStore()
  return { deploy: deployView(after, deployByRef(after, deploy.id)), due: marked.due, openPredeploy: marked.openPredeploy, inspection, releaseNotes }
}
