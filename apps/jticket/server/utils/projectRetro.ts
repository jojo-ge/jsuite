// A project's Done mark and its retro, on the server: mark done / reopen, and
// the retro session's dispatch, report-back and cancel. The rules and the
// stored shape are app/utils/projectDone.ts.
//
// The dispatch follows the ticket plan's button (ticketPlan.ts): one session
// (`retro`, prompt layers applied — the global /retro skill), `retro.running`
// marks it out, POST …/retro/findings takes its report and clears the mark,
// DELETE …/retro cancels it and closes the pane. Findings from an earlier
// retro stay on show until a new report replaces them.
import type { Project } from './store'
import { findByRef } from './ids'
import { RETRO_SUMMARY_CAP, cleanRetroFindings, doneBlocker, openAtDone, retroBlocker, type OpenAtDone, type ProjectRetro, type RetroSession } from '../../app/utils/projectDone'
import { recordSightings, unknownRetroOwner, type RecordedSightings, type SessionStart } from './retroBacklog'
import { loadSessions } from './sessions'
import { readSessionDigest } from './harnessCapture'

export interface RetroStart {
  started: boolean
  /** Why it did not start ('' when it did). The Done mark stands either way. */
  why: string
  agent: string
  paneId: string
}

const emptyRetro = (): ProjectRetro => ({ running: null, reportedAt: null, sessionId: '', summary: '', findings: [] })

/** Is the session a retro mark names still in herdr? Unknown (herdr down) counts as live. */
async function retroSessionLive(running: RetroSession): Promise<boolean> {
  const agents = await herdrAgents()
  return agents?.has(running.agent) ?? true
}

/**
 * POST /api/projects/:id/retro — dispatch the retro session. Refused (409)
 * for a project with no repo, and while a retro herdr still lists is out; one
 * whose session is gone (pane closed by hand, herdr restarted) is replaced.
 */
export async function startProjectRetro(projectId: string): Promise<{ agent: string; paneId: string; sessionId: string }> {
  let store = loadStore()
  let project = store.projects.find((p) => p.id === projectId)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const blocked = retroBlocker(project)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
  const out = project.retro?.running
  if (out && (await retroSessionLive(out))) {
    throw createError({ statusCode: 409, statusMessage: `a retro of ${project.key} is already running (since ${out.startedAt}) — cancel it first to start over` })
  }
  // The retro reads the harness capture: freeze what has finished since the
  // last pass so the digests it lists are current. Best-effort — a session
  // with no digest still has its transcript.
  await captureHarness(store).catch((err: any) => console.error(`[jticket] harness capture before ${project!.key}'s retro failed:`, err?.message ?? err))
  const prompt = retroPrompt(store, project)
  const { agent, paneId, sessionId } = await dispatchProjectSession(project, 'retro', prompt, { model: RETRO_MODEL, effort: RETRO_EFFORT, session: { role: 'retro' } })
  // Re-read: the dispatch took seconds and the store may have moved on.
  store = loadStore()
  project = store.projects.find((p) => p.id === projectId)
  if (project) {
    project.retro = { ...(project.retro ?? emptyRetro()), running: { agent, paneId, sessionId, startedAt: now() } }
    project.updatedAt = now()
    saveStore(store)
  }
  return { agent, paneId, sessionId }
}

/**
 * POST /api/projects/:id/done {retro?} — stamp the Done mark (kept when it is
 * already there) and, unless `retro: false`, launch the retro. The mark never
 * waits on the retro: when the session can't start (no repo, herdr down, one
 * already out) the project is done all the same and `retro.why` says so.
 * Nor does it wait on the project's tickets: `open` lists the ones it was
 * closed over (openAtDone), so whoever marked it sees what is left behind.
 */
export async function markProjectDone(projectRef: string, opts: { retro?: boolean } = {}): Promise<{ project: Project; already: boolean; retro: RetroStart; open: OpenAtDone[] }> {
  const store = loadStore()
  const project = findByRef(store.projects, projectRef)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const blocked = doneBlocker(project)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
  const already = !!project.doneAt
  if (!already) {
    project.doneAt = now()
    project.updatedAt = now()
    saveStore(store)
  }
  const retro: RetroStart = { started: false, why: '', agent: '', paneId: '' }
  if (opts.retro === false) {
    retro.why = 'not asked for'
  } else {
    try {
      const res = await startProjectRetro(project.id)
      Object.assign(retro, { started: true, agent: res.agent, paneId: res.paneId })
    } catch (err: any) {
      retro.why = String(err?.statusMessage ?? err?.message ?? err)
    }
  }
  const after = loadStore()
  const fresh = after.projects.find((p) => p.id === project.id) ?? project
  return { project: fresh, already, retro, open: openAtDone(after.tickets.filter((t) => t.projectId === project.id), project.mode) }
}

/** DELETE /api/projects/:id/done — take the mark off. The retro and its findings stay. */
export function reopenProject(projectRef: string): { project: Project; wasDone: boolean } {
  const store = loadStore()
  const project = findByRef(store.projects, projectRef)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const wasDone = !!project.doneAt
  if (wasDone) {
    project.doneAt = null
    project.updatedAt = now()
    saveStore(store)
  }
  return { project, wasDone }
}

/**
 * When the sessions in the ledger started, read once and only when asked. A
 * hand-started session tracked into a project is ledgered as it is tracked,
 * so its start is read off its digest, and unknown without one.
 */
function sessionStarts(): SessionStart {
  let rows: Map<string, ReturnType<typeof loadSessions>[number]> | null = null
  return (id) => {
    rows ??= new Map(loadSessions().map((s) => [s.id, s]))
    const row = rows.get(id)
    if (!row) return null
    return row.source === 'adopted' ? (readSessionDigest(id)?.transcript.startedAt ?? '') : row.dispatchedAt
  }
}

/**
 * The retro session's report: `{summary?, findings: [...]}` replaces what the
 * project held and clears the running mark. Taken with no retro out too (a
 * cancelled session that finished anyway, a `/retro` run by hand). Each
 * finding is matched into the retro backlog of the codebase that owns its fix
 * — another sighting of one an earlier retro reported, or a new entry
 * (server/utils/retroBacklog.ts) — on `store`, which holds `project`; a fixed
 * entry opens again when the finding names a ledgered session that started
 * after its ticket finished. 400,
 * with nothing changed, when `findings` isn't a list or one names an owner
 * jTicket doesn't know. Mutates `project` and `store`; the caller saves.
 */
export function recordRetroFindings(
  project: Project,
  body: { summary?: unknown; findings?: unknown },
  store: Parameters<typeof recordSightings>[0],
): { wasRunning: boolean; dropped: number; retro: ProjectRetro; backlog: RecordedSightings } {
  if (!Array.isArray(body.findings)) {
    throw createError({ statusCode: 400, statusMessage: 'findings must be a list — [] when the retro found nothing worth changing' })
  }
  const was = project.retro?.running ?? null
  const { findings, dropped } = cleanRetroFindings(body.findings, () => newId('finding'))
  const unknown = unknownRetroOwner(store, project, findings)
  if (unknown !== null) {
    throw createError({ statusCode: 400, statusMessage: `owner "${unknown.slice(0, 300)}" is not a codebase jTicket knows — name one by its path or slug (codebases in GET /api/retros?project=${project.key}), or leave it out for the project's own` })
  }
  const at = now()
  const backlog = recordSightings(store, project, findings, at, sessionStarts())
  const retro: ProjectRetro = {
    running: null,
    reportedAt: at,
    sessionId: was?.sessionId ?? '',
    summary: typeof body.summary === 'string' ? body.summary.trim().slice(0, RETRO_SUMMARY_CAP) : '',
    findings,
  }
  project.retro = retro
  project.updatedAt = at
  return { wasRunning: !!was, dropped, retro, backlog }
}

/** DELETE /api/projects/:id/retro — close the session's pane (best-effort) and clear the running mark. Earlier findings stay. */
export async function cancelProjectRetro(projectRef: string): Promise<boolean> {
  const store = loadStore()
  const project = findByRef(store.projects, projectRef)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const was = project.retro?.running ?? null
  if (!was) return false
  // Nothing reported yet and nothing running = nothing to keep.
  project.retro = project.retro!.reportedAt ? { ...project.retro!, running: null } : null
  project.updatedAt = now()
  saveStore(store)
  if (was.paneId) {
    try {
      await herdrJson(['pane', 'close', was.paneId])
      invalidateHerdrState()
    } catch {
      /* already gone, or herdr down — the mark is off either way */
    }
  }
  return true
}
