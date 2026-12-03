// Copy up, on the store: picked build tickets copied into a new or existing
// plan (as Figure-out tickets) or research project (as research questions)
// in the build's codebase. The rules — what counts as planning, the
// threshold, what a copy carries, which projects can take copies — are
// app/utils/planningWork.ts; this file looks things up, mints and reports.
//
// Copying never moves and never writes the build: each copy records the build
// ticket it came from (`copiedFrom`), the original's `copies` are derived on
// read, and every run, dispatch and merge goes on as before. Later, once the
// planning decided something, amendCopySource writes a comment (and, where the
// work changed, the description) back onto the build ticket a copy came from —
// the plan's last step calls it (server/utils/planReady.ts).
//
// Explicit imports, no Nitro globals: tests/planningWork.test.ts runs these
// over a plain Store object. Errors come back as values so the handler owns
// the status code.
import {
  AMEND_COMMENT_MAX,
  AMEND_DESCRIPTION_MAX,
  copyTargetProblem,
  isCopiedUp,
  isPlanningTarget,
  planningCopyDescription,
  planningCopyDraft,
  planningCopyTitle,
  planningWarning,
  ticketCopyIndex,
  type PlanningCopyResult,
  type PlanningTarget,
} from '../../app/utils/planningWork'
import { researchInput } from '../../app/utils/research'
import { mintTicket } from './reviewTickets'
import { findByRef } from './ids'
import { newPlainProject } from './graphs'
import { createResearchProject } from './research'
import { entityOwnership, isPeerOwned } from './ownership'
import { cleanLabels, isFinishedStatus, newId, shareForTicket, type Project, type Store, type Ticket } from './store'

const TITLE_CAP = 200

/** Why a project's tickets can't be copied up — null when they can. */
export function copyBlocker(project: Project): string | null {
  if (project.mode !== 'standard') return `${project.key} is not a build — only a build's tickets are copied up`
  if (project.share) return `${project.key} is shared — copy its tickets up on the side that owns it`
  if (!project.repo) return `${project.key} has no codebase, so there is nowhere to copy its tickets`
  return null
}

type CopyBody = { to?: unknown; project?: unknown; ticketKeys?: unknown; title?: unknown; outcome?: unknown }
type Refusal = { ok: false; status: number; error: string }

/**
 * POST /api/projects/:id/planning/copy {to?, project?, ticketKeys?, title?,
 * outcome?} on a store the caller loaded (and saves when something was sent).
 *
 * - `project` names an existing plan or research project in the build's
 *   codebase to copy into (`to`, when given too, must be its type);
 *   without it `to` says which type of NEW project to make (`title`,
 *   `outcome` are for that one).
 * - `ticketKeys` names the build tickets to copy — any open ticket of the
 *   build; left out, every open planning ticket not copied up yet.
 *
 * A ticket with a copy already is never copied again (`already`). With
 * nothing to copy, no project is made. Nothing on the build is written, and
 * nothing is started.
 */
export function copyPlanningUp(
  store: Store,
  build: Project,
  body: CopyBody,
  ts: string,
  base: string,
): { ok: true; result: PlanningCopyResult } | Refusal {
  const blocked = copyBlocker(build)
  if (blocked) return { ok: false, status: 409, error: blocked }
  if (body.ticketKeys !== undefined && !Array.isArray(body.ticketKeys)) return { ok: false, status: 400, error: "ticketKeys is a list of the build's ticket keys" }

  // Where to: an existing project, or a new one of type `to`.
  let existing: Project | null = null
  let to: PlanningTarget
  if (body.project !== undefined && body.project !== null && body.project !== '') {
    if (typeof body.project !== 'string') return { ok: false, status: 400, error: 'project is the key of the plan or research project to copy into' }
    existing = findByRef(store.projects, body.project) ?? null
    if (!existing) return { ok: false, status: 404, error: `${body.project} is not a project` }
    const why = copyTargetProblem(existing, build)
    const mode = existing.mode
    if (why || !isPlanningTarget(mode)) return { ok: false, status: 409, error: why ?? `${existing.key} can't take copies` }
    if (body.to !== undefined && body.to !== mode) return { ok: false, status: 400, error: `${existing.key} is a ${mode} project, not ${String(body.to)}` }
    if (body.title !== undefined || body.outcome !== undefined) return { ok: false, status: 400, error: `title and outcome are for a new project — ${existing.key} keeps its own` }
    to = mode
  } else {
    if (!isPlanningTarget(body.to)) return { ok: false, status: 400, error: 'to is plan or research — the type of the new project the tickets are copied into (or name an existing one as project)' }
    if (body.title !== undefined && typeof body.title !== 'string') return { ok: false, status: 400, error: "title must be text — the new project's title" }
    if (body.outcome !== undefined && typeof body.outcome !== 'string') return { ok: false, status: 400, error: "outcome must be text — the research project's outcome instruction" }
    to = body.to
  }
  // The research creator's own check, up front: a refusal makes no project and copies nothing.
  const research = !existing && to === 'research' ? researchInput({ outcome: body.outcome }) : null
  if (research && !research.ok) return { ok: false, status: 400, error: research.why }

  const copies = ticketCopyIndex(store.tickets, store.projects)
  const tickets = store.tickets
    .filter((t) => t.projectId === build.id && !t.plannedFor)
    .map((t) => ({ ...t, copies: copies.get(t.id) }))
  const named = Array.isArray(body.ticketKeys) ? body.ticketKeys.map(String) : null
  const already: string[] = []
  const refused: PlanningCopyResult['refused'] = []
  let pick: string[]
  if (named) {
    pick = []
    for (const ref of named) {
      // A ticket's id or key — resolved among the build's own tickets.
      const t = findByRef(tickets, ref)
      if (!t) refused.push({ key: ref, why: `not a ticket of ${build.key}` })
      else if (isFinishedStatus(t.status)) refused.push({ key: t.key, why: 'finished — only open work is copied up' })
      else if (isCopiedUp(t)) already.push(t.key)
      else if (!pick.includes(t.key)) pick.push(t.key)
    }
  } else {
    pick = planningWarning(tickets).copyable
  }
  if (!pick.length) return { ok: true, result: { project: null, sent: [], already, refused } }

  let project: Project
  if (existing) project = existing
  else {
    const title = (typeof body.title === 'string' ? body.title.trim().slice(0, TITLE_CAP) : '') || planningCopyTitle(build, to)
    const description = planningCopyDescription(build, to, pick.length, base)
    // Made by the creators project create and Move on use, so a copied-up
    // project gets every check and field theirs do (the codebase remembered too).
    try {
      project =
        to === 'research'
          ? createResearchProject(store, { title, description, repo: build.repo, research: { outcome: body.outcome } })
          : newPlainProject(store, { title, description, mode: to, repo: build.repo })
    } catch (e) {
      const err = e as { statusCode?: number; statusMessage?: string; message?: string }
      return { ok: false, status: err.statusCode ?? 500, error: err.statusMessage || err.message || 'the new project could not be made' }
    }
  }

  const byKey = new Map(tickets.map((t) => [t.key, t]))
  const sent: PlanningCopyResult['sent'] = []
  for (const key of pick) {
    const source = byKey.get(key)!
    const draft = planningCopyDraft(source, { to, build, base })
    const copy = mintTicket(store, project, { ...draft, labels: cleanLabels(draft.labels) }, ts)
    copy.copiedFrom = { ticketId: source.id, ticketKey: source.key, projectId: build.id, projectKey: build.key, at: ts }
    sent.push({ key, ticketKey: copy.key })
  }
  if (existing) existing.updatedAt = ts
  return {
    ok: true,
    result: { project: { id: project.id, key: project.key, title: project.title, mode: to, url: `/projects/${project.key}`, created: !existing }, sent, already, refused },
  }
}

// ── Amend a source ──────────────────────────────────────────────────────────

export type AmendBody = { comment?: unknown; description?: unknown; acceptanceCriteria?: unknown }

/**
 * Amend one build ticket a plan or research project was copied up from, on a
 * store the caller loaded and saves: a
 * comment — the body's, then `note.footer` saying where the amendment came
 * from — and, sent only where the work changed, `description` and
 * `acceptanceCriteria`, each replacing the ticket's whole. Its status,
 * labels, blockers and assignee are never touched; nothing is saved here.
 *
 * Which tickets are amendable is the caller's to decide (the plan's readying
 * takes only the sources it listed). This refuses what no caller may amend:
 * 409 for a finished ticket, the other side's, or one being handed over;
 * 400 for a bad body. The comment is authored `note.author`.
 */
export function amendCopySource(
  store: Store,
  ticket: Ticket,
  body: AmendBody,
  note: { footer: string; author: string },
  ts: string,
): { ok: true; described: boolean } | Refusal {
  if (isFinishedStatus(ticket.status)) return { ok: false, status: 409, error: `${ticket.key} is ${ticket.status} — only a source still open is amended` }
  const share = shareForTicket(store, ticket)
  if (isPeerOwned(ticket, share)) return { ok: false, status: 409, error: `${ticket.key} is the other side's — it is read-only here` }
  if (ticket.transfer === 'pending') return { ok: false, status: 409, error: `${ticket.key} is being handed over — it is frozen until that settles` }

  const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
  if (!comment) return { ok: false, status: 400, error: 'comment says what the decision or the findings settled for this ticket' }
  if (comment.length > AMEND_COMMENT_MAX) return { ok: false, status: 400, error: `comment is over ${AMEND_COMMENT_MAX} characters — link the decision or findings document rather than repeat it` }
  let description: string | null = null
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== 'string' || !body.description.trim()) return { ok: false, status: 400, error: 'description is the whole rewritten description — leave it out when nothing changes the work' }
    if (body.description.length > AMEND_DESCRIPTION_MAX) return { ok: false, status: 400, error: `description is over ${AMEND_DESCRIPTION_MAX} characters` }
    description = body.description.trim()
  }
  let criteria: string[] | null = null
  if (body.acceptanceCriteria !== undefined && body.acceptanceCriteria !== null) {
    if (!Array.isArray(body.acceptanceCriteria) || body.acceptanceCriteria.some((c) => typeof c !== 'string')) return { ok: false, status: 400, error: 'acceptanceCriteria is the whole rewritten list of criteria' }
    criteria = (body.acceptanceCriteria as string[]).map((c) => c.trim()).filter(Boolean)
  }

  ticket.comments.push({ id: newId('cmt'), author: note.author, body: `${comment}\n\n${note.footer}`, createdAt: ts, ...entityOwnership(share) })
  if (description !== null) ticket.description = description
  if (criteria !== null) ticket.acceptanceCriteria = criteria
  ticket.updatedAt = ts
  return { ok: true, described: description !== null || criteria !== null }
}
