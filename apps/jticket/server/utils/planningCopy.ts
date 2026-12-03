// Copy up, on the store: a build's open planning tickets — research, decision
// and Figure-out work — copied into a NEW plan or research project in the
// build's codebase. The rules — what counts as planning, the threshold, what
// a copy carries — are app/utils/planningWork.ts; this file looks things up,
// mints and reports.
//
// It never moves and never holds anything: the originals stay on the build,
// marked `planning:copied-up`, and every run, dispatch and merge goes on as
// before.
//
// Explicit imports, no Nitro globals: tests/planningWork.test.ts runs these
// over a plain Store object. Errors come back as values so the handler owns
// the status code.
import {
  COPIED_UP_LABEL,
  isPlanningTarget,
  planningCopyDescription,
  planningCopyDraft,
  planningCopyTitle,
  planningWarning,
  type PlanningCopyResult,
} from '../../app/utils/planningWork'
import { researchInput } from '../../app/utils/research'
import { mintTicket } from './reviewTickets'
import { findByRef } from './ids'
import { newPlainProject } from './graphs'
import { createResearchProject } from './research'
import { cleanLabels, type Project, type Store } from './store'

const TITLE_CAP = 200

/** Why a project's planning tickets can't be copied up — null when they can. */
export function copyBlocker(project: Project): string | null {
  if (project.mode !== 'standard') return `${project.key} is not a build — only a build's planning tickets are copied up`
  if (project.share) return `${project.key} is shared — copy its planning tickets up on the side that owns it`
  if (!project.repo) return `${project.key} has no codebase, so there is nowhere to make the new project`
  return null
}

/**
 * POST /api/projects/:id/planning/copy {to: 'plan'|'research', ticketKeys?,
 * title?, outcome?} on a store the caller loaded (and saves when something
 * was sent): a new project of that type is made in the build's codebase, and
 * every open planning ticket not yet copied up — or the named ones among
 * them — is copied onto it; each original is labelled `planning:copied-up`.
 * With nothing to copy, no project is made. Starts nothing.
 */
export function copyPlanningUp(
  store: Store,
  build: Project,
  body: { to?: unknown; ticketKeys?: unknown; title?: unknown; outcome?: unknown },
  ts: string,
  base: string,
): { ok: true; result: PlanningCopyResult } | { ok: false; status: number; error: string } {
  const blocked = copyBlocker(build)
  if (blocked) return { ok: false, status: 409, error: blocked }
  if (!isPlanningTarget(body.to)) return { ok: false, status: 400, error: 'to is plan or research — the type of the new project the tickets are copied into' }
  if (body.title !== undefined && typeof body.title !== 'string') return { ok: false, status: 400, error: "title must be text — the new project's title" }
  if (body.outcome !== undefined && typeof body.outcome !== 'string') return { ok: false, status: 400, error: "outcome must be text — the research project's outcome instruction" }
  // The research creator's own check, up front: a refusal makes no project and copies nothing.
  const research = body.to === 'research' ? researchInput({ outcome: body.outcome }) : null
  if (research && !research.ok) return { ok: false, status: 400, error: research.why }
  if (body.ticketKeys !== undefined && !Array.isArray(body.ticketKeys)) return { ok: false, status: 400, error: 'ticketKeys is a list of the build\'s ticket keys' }
  const to = body.to

  const tickets = store.tickets.filter((t) => t.projectId === build.id && !t.plannedFor)
  const warning = planningWarning(tickets)
  const planning = new Set(warning.planning)
  const copyable = new Set(warning.copyable)
  const named = Array.isArray(body.ticketKeys) ? body.ticketKeys.map(String) : null
  const already: string[] = []
  const refused: PlanningCopyResult['refused'] = []
  let pick: string[]
  if (named) {
    pick = []
    for (const ref of named) {
      // A ticket's id or key — resolved among the build's own tickets.
      const key = findByRef(tickets, ref)?.key
      if (!key) refused.push({ key: ref, why: `not a ticket of ${build.key}` })
      else if (copyable.has(key)) pick.push(key)
      else if (planning.has(key)) already.push(key)
      else refused.push({ key, why: 'not open planning work on this build' })
    }
  } else {
    pick = warning.copyable
  }
  if (!pick.length) return { ok: true, result: { project: null, sent: [], already, refused } }

  const title = (typeof body.title === 'string' ? body.title.trim().slice(0, TITLE_CAP) : '') || planningCopyTitle(build, to)
  const description = planningCopyDescription(build, to, pick.length, base)
  // Made by the creators project create and Move on use, so a copied-up
  // project gets every check and field theirs do (the codebase remembered too).
  let project: Project
  try {
    project =
      to === 'research'
        ? createResearchProject(store, { title, description, repo: build.repo, research: { outcome: body.outcome } })
        : newPlainProject(store, { title, description, mode: to, repo: build.repo })
  } catch (e) {
    const err = e as { statusCode?: number; statusMessage?: string; message?: string }
    return { ok: false, status: err.statusCode ?? 500, error: err.statusMessage || err.message || 'the new project could not be made' }
  }

  const byKey = new Map(tickets.map((t) => [t.key, t]))
  const sent: PlanningCopyResult['sent'] = []
  for (const key of pick) {
    const source = byKey.get(key)!
    const draft = planningCopyDraft(source, { to, build, base })
    const copy = mintTicket(store, project, { ...draft, labels: cleanLabels(draft.labels) }, ts)
    source.labels = cleanLabels([...source.labels, COPIED_UP_LABEL])
    source.updatedAt = ts
    sent.push({ key, ticketKey: copy.key })
  }
  return {
    ok: true,
    result: { project: { id: project.id, key: project.key, title: project.title, mode: to, url: `/projects/${project.key}` }, sent, already, refused },
  }
}
