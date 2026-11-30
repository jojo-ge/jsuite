// A research project's Produce outcome, on the server: what the confirmation
// shows, the session's dispatch on confirm, its report back and its cancel.
// The rules and the stored shape are app/utils/researchOutcome.ts.
//
// The dispatch follows the retro's (projectRetro.ts): one session (prompt
// kind `research:outcome`, layers applied; Opus 5.5 high; ledgered as
// `research-outcome`), `researchOutcomes.running` marks it out, POST
// …/outcome/report appends its record and clears the mark, DELETE …/outcome
// cancels it and closes the pane. Nothing here starts a session but
// startResearchOutcome, and only POST …/outcome {confirm: true} calls it.
import { readDoc } from '@jsuite/documents/store'
import type { Project, Store } from './store'
import { findByRef } from './ids'
import { JTICKET_PUBLIC } from './sandbox'
import {
  outcomeConfirmation,
  outcomeReportInput,
  researchTicketsOf,
  startedProjectProblem,
  withOutcomeRecord,
  withoutOutcomeSession,
  type OutcomeConfirmation,
  type OutcomeProduct,
  type OutcomeRecord,
  type OutcomeSession,
} from '../../app/utils/researchOutcome'
import { findingsUrl } from '../../app/utils/researchTickets'
import { linkOutcomeProjects } from './graphs'
import type { OutcomeLink } from '../../app/utils/graphs'

const base = () => JTICKET_PUBLIC.replace(/\/+$/, '')

function projectOf(store: Store, ref: string | undefined): Project {
  const project = findByRef(store.projects, ref)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return project
}

/** Is the session an outcome mark names still in herdr? Unknown (herdr down) counts as live. */
async function sessionLive(running: OutcomeSession): Promise<boolean> {
  const agents = await herdrAgents()
  return agents?.has(running.agent) ?? true
}

/**
 * The confirmation for `project`, its running mark read against herdr: a
 * session herdr no longer lists does not block (the next confirm replaces it).
 */
async function liveConfirmation(store: Store, project: Project): Promise<{ view: OutcomeConfirmation; running: OutcomeSession | null }> {
  const out = project.researchOutcomes?.running ?? null
  const running = out && (await sessionLive(out)) ? out : null
  const view = researchOutcomeConfirmation(store, running ? project : { ...project, researchOutcomes: withoutOutcomeSession(project.researchOutcomes) })
  return { view, running }
}

/** The confirmation for `project` as the store holds it. */
export function researchOutcomeConfirmation(store: Store, project: Project): OutcomeConfirmation {
  return outcomeConfirmation(
    project,
    researchTicketsOf(store.tickets, project),
    store.docs,
    { model: RESEARCH_OUTCOME_MODEL, effort: RESEARCH_OUTCOME_EFFORT },
  )
}

/**
 * GET /api/projects/:id/outcome — what Produce outcome would do right now:
 * the instruction, the findings documents it reads, the tickets it is
 * missing, the model, why it can't start (null when it can), and the
 * outcomes reported so far. A mark whose session herdr no longer lists does
 * not block (the next confirm replaces it).
 */
export async function readResearchOutcome(ref: string | undefined): Promise<OutcomeConfirmation & { running: OutcomeSession | null; records: OutcomeRecord[] }> {
  const store = loadStore()
  const project = projectOf(store, ref)
  const { view, running } = await liveConfirmation(store, project)
  return { ...view, running, records: project.researchOutcomes?.records ?? [] }
}

/**
 * POST /api/projects/:id/outcome {confirm: true} — dispatch the outcome
 * session. 400 without `confirm: true` (nothing starts by itself); 409 for
 * every refusal outcomeBlocker names. One whose session is gone (pane closed
 * by hand, herdr restarted) is replaced.
 */
export async function startResearchOutcome(ref: string | undefined, body: unknown): Promise<{ agent: string; paneId: string; sessionId: string }> {
  if (!body || typeof body !== 'object' || (body as { confirm?: unknown }).confirm !== true) {
    throw createError({ statusCode: 400, statusMessage: 'Produce outcome runs only on confirmation — read GET …/outcome, then send {"confirm": true}' })
  }
  let store = loadStore()
  const project = projectOf(store, ref)
  const { view } = await liveConfirmation(store, project)
  if (view.blocker) throw createError({ statusCode: 409, statusMessage: view.blocker })
  const prompt = researchOutcomePrompt(store, project)
  const { agent, paneId, sessionId } = await dispatchProjectSession(project, 'outcome', prompt, {
    model: RESEARCH_OUTCOME_MODEL,
    effort: RESEARCH_OUTCOME_EFFORT,
    session: { role: 'research-outcome' },
  })
  // Re-read: the dispatch took seconds and the store may have moved on.
  store = loadStore()
  const fresh = store.projects.find((p) => p.id === project.id)
  if (fresh) {
    fresh.researchOutcomes = { records: fresh.researchOutcomes?.records ?? [], running: { agent, paneId, sessionId, startedAt: now() } }
    fresh.updatedAt = now()
    saveStore(store)
  }
  return { agent, paneId, sessionId }
}

/** A document ref (DOC-n / id, or a pool document's key) as a product — null when unknown. */
async function documentProduct(store: Store, ref: string): Promise<OutcomeProduct | null> {
  const doc = findByRef(store.docs, ref)
  if (doc) return { kind: 'document', key: doc.key, title: doc.title || doc.key, url: doc.documentKey ? findingsUrl(doc.documentKey, base()) : '' }
  const pooled = await readDoc(ref).catch(() => null)
  if (!pooled) return null
  const key = pooled.key || ref
  // A pool document a tracker doc wraps is named by that doc.
  const wrapped = store.docs.find((d) => d.documentKey === key)
  return { kind: 'document', key: wrapped?.key ?? key, title: wrapped?.title || pooled.title || key, url: findingsUrl(key, base()) }
}

/**
 * POST /api/projects/:id/outcome/report {summary?, documents?, projects?} —
 * the session reporting what it made. The record is appended (a second
 * outcome keeps the first's) and the running mark comes off. Taken with no
 * session out too (a cancelled session that finished anyway). 400 for a
 * malformed body or a ref that names nothing; 409 when a project it made has
 * work started on it — auto mode on, an integration branch cut, or a ticket
 * in progress or picked up. When the research is in a graph, each plan or build project
 * it made joins that graph directly after it (`linked`) — made since its
 * session started; with no session out (a cancelled one reporting anyway)
 * there is no start to tell by, and every one named is taken as made.
 */
export async function recordResearchOutcome(
  ref: string | undefined,
  body: unknown,
): Promise<{ wasRunning: boolean; record: OutcomeRecord; linked: OutcomeLink[] }> {
  const input = outcomeReportInput(body)
  if (!input.ok) throw createError({ statusCode: 400, statusMessage: input.why })
  const store = loadStore()
  const project = projectOf(store, ref)
  if (project.mode !== 'research') throw createError({ statusCode: 409, statusMessage: `${project.key} is not a research project — only a research project has an outcome` })
  const was = project.researchOutcomes?.running ?? null

  const unknown: string[] = []
  const products: OutcomeProduct[] = []
  for (const r of input.documents) {
    const p = await documentProduct(store, r)
    if (p) products.push(p)
    else unknown.push(r)
  }
  const made: Project[] = []
  for (const r of input.projects) {
    const p = findByRef(store.projects, r)
    if (!p) {
      unknown.push(r)
      continue
    }
    made.push(p)
    products.push({ kind: 'project', key: p.key, title: p.title, url: `${base()}/projects/${p.key}` })
  }
  if (unknown.length) throw createError({ statusCode: 400, statusMessage: `unknown ${unknown.length === 1 ? 'ref' : 'refs'}: ${unknown.join(', ')} — send the DOC key (or pool document key) of every document and the PROJ key of every project you made` })
  const started = startedProjectProblem(made, was?.startedAt ?? '', store.tickets)
  if (started) throw createError({ statusCode: 409, statusMessage: started })

  const record: OutcomeRecord = {
    id: newId('outcome'),
    reportedAt: now(),
    startedAt: was?.startedAt ?? '',
    sessionId: was?.sessionId ?? '',
    summary: input.summary,
    products,
  }
  project.researchOutcomes = withOutcomeRecord(project.researchOutcomes, record)
  project.updatedAt = now()
  const since = was?.startedAt ?? ''
  const linked = linkOutcomeProjects(store, project, made.filter((p) => !since || p.createdAt >= since))
  saveStore(store)
  return { wasRunning: !!was, record, linked }
}

/** DELETE /api/projects/:id/outcome — clear the running mark and close the session's pane (best-effort). Reports stay. */
export async function cancelResearchOutcome(ref: string | undefined): Promise<boolean> {
  const store = loadStore()
  const project = projectOf(store, ref)
  const was = project.researchOutcomes?.running ?? null
  if (!was) return false
  project.researchOutcomes = withoutOutcomeSession(project.researchOutcomes)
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
