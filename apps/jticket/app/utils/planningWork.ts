// Planning work sitting in a build, and copying it up.
//
// A build is for building. Research mode refuses to build, but nothing in
// build mode noticed research: a build can fill up with "Decide …",
// "Figure out: …" and research tickets — work that belongs in a plan or a
// research project — and its runs then wait on them or skip them. So when
// MOST of a build's open tickets are planning work, its page warns, naming
// how many, and offers to copy them up.
//
// It only warns. Nothing here — or anywhere that reads it — holds a run,
// refuses a dispatch or blocks a merge: the build runs exactly as before.
//
// **Copy up** takes picked build tickets — the planning ones the warning
// names, or any open ticket picked on the board — into a new or existing
// plan (as Figure-out tickets) or research project (as research questions).
// Copying never moves and never writes the build: the copy records where it
// came from (`copiedFrom`), and the original's link to its copies is derived
// on read (`copies`, ticketCopyIndex) — so the build keeps its status,
// blockers and labels, and a run in progress carries on. A ticket with a
// copy is not copied again.
//
// When the plan's last step runs (the readying session, app/utils/planReady.ts),
// it lists the plan's sources (planCopySources) — each build ticket still open
// that one of its tickets was copied from — and amends each from the decision
// that covers it: a comment with the decision doc, the description rewritten
// where the decision changes the work. A research project's Produce outcome
// does the same from its findings (researchCopySources,
// server/utils/researchOutcome.ts), skipping a build marked done.
//
// Pure: no Nuxt, no store, no I/O — tests/planningWork.test.ts. The store
// side is server/utils/planningCopy.ts.
import type { TicketType } from '../composables/useTracker'
import { isFigureOut } from './prompts'
import { keyNumber } from './projectOrder'
import { QUESTION_LABEL } from './reviewFindings'

/** "Mostly": more than this share of the build's open tickets. */
export const PLANNING_SHARE = 0.5
/** Fewer planning tickets than this never warns — two decisions in a three-ticket build are normal. */
export const PLANNING_MIN = 3

/** On the copy, in the plan or research project. */
export const COPIED_FROM_LABEL = 'planning:from-build'

/** The project types work is copied up into. */
export type PlanningTarget = 'plan' | 'research'

/** On a copy: the build ticket it was copied from. */
export interface TicketCopiedFrom {
  ticketId: string
  ticketKey: string
  projectId: string
  projectKey: string
  at: string
}

/** On a build ticket, derived on read: a copy of it in a plan or research project. */
export interface TicketCopyLink {
  ticketId: string
  ticketKey: string
  projectId: string
  /** '' when the copy's project is gone. */
  projectKey: string
  projectMode: string
  status: string
}

export interface PlanningTicket {
  key: string
  title: string
  type?: TicketType
  status: string
  labels?: readonly string[]
  /** Its copies (derived on read) — a ticket with one is not copied again. */
  copies?: readonly unknown[]
}

const FINISHED = new Set(['done', 'merged'])
const isOpen = (t: { status: string }) => !FINISHED.has(t.status)

/**
 * Planning, not building: a research or decision ticket, or one titled
 * "Figure out: …". A review's question for the operator is about work already
 * built, so it is neither, though it is a decision.
 */
export function isPlanningTicket(t: { type?: string; title?: string; labels?: readonly string[] }): boolean {
  if (t.labels?.includes(QUESTION_LABEL)) return false
  return t.type === 'research' || t.type === 'decision' || isFigureOut(t)
}

/** Whether a build ticket has a copy up already. */
export const isCopiedUp = (t: { copies?: readonly unknown[] }) => !!t.copies?.length

export interface PlanningWarning {
  /** Whether the build's page shows the warning. */
  warn: boolean
  /** The build's open tickets. */
  open: number
  /** Its open planning tickets, by key, in the order given. */
  planning: string[]
  /** Those not yet copied up — what Copy would file. */
  copyable: string[]
}

/**
 * The one threshold: a build warns when at least PLANNING_MIN of its open
 * tickets are planning work and they are more than PLANNING_SHARE of them.
 * Finished tickets count for nothing either way.
 */
export function planningWarning(tickets: readonly PlanningTicket[]): PlanningWarning {
  const open = tickets.filter(isOpen)
  const planning = open.filter(isPlanningTicket)
  const warn = planning.length >= PLANNING_MIN && planning.length > open.length * PLANNING_SHARE
  return {
    warn,
    open: open.length,
    planning: planning.map((t) => t.key),
    copyable: planning.filter((t) => !isCopiedUp(t)).map((t) => t.key),
  }
}

/** The warning's line: "7 of this build's 9 open tickets are research, decision or Figure-out work". */
export function planningWarningText(w: Pick<PlanningWarning, 'open' | 'planning'>): string {
  return `${w.planning.length} of this build's ${w.open} open ticket${w.open === 1 ? '' : 's'} ${w.planning.length === 1 ? 'is' : 'are'} research, decision or Figure-out work`
}

/** What POST /api/projects/:id/planning/copy answers. */
export interface PlanningCopyResult {
  /** The project copied into — new or existing; null when there was nothing to copy (none is made). */
  project: { id: string; key: string; title: string; mode: PlanningTarget; url: string; created: boolean } | null
  /** Each build ticket copied now, and its copy. */
  sent: Array<{ key: string; ticketKey: string }>
  /** Named tickets copied up already — nothing new filed. */
  already: string[]
  /** Named tickets that can't be copied: not the build's, or finished. */
  refused: Array<{ key: string; why: string }>
}

export function isPlanningTarget(v: unknown): v is PlanningTarget {
  return v === 'plan' || v === 'research'
}

/** The new project's title when the human names none. */
export function planningCopyTitle(build: { title: string }, to: PlanningTarget): string {
  return `${build.title} — ${to}`
}

/** The new project's description: where its tickets came from. */
export function planningCopyDescription(build: { key: string; title: string }, to: PlanningTarget, count: number, base: string): string {
  const what = `${count} ticket${count === 1 ? '' : 's'}`
  const intro = `Copied up from the build [${build.key} ${build.title}](${base}/projects/${build.key}): ${what} that needed planning before building.`
  return to === 'research'
    ? `${intro}\n\nEach ticket is one research question. The originals stay on the build, unchanged.`
    : `${intro}\n\nEach ticket is a Figure-out: grill it into a decision doc. The originals stay on the build, unchanged — the plan's last step amends each one still open with the decision that covers it.`
}

/**
 * Why `target` can't take copies from `build` — null when it can: a plan or
 * research project in the build's codebase, not shared, not marked done.
 */
export function copyTargetProblem(
  target: { key: string; mode: string; repo: string; share?: unknown; doneAt?: string | null },
  build: { key: string; repo: string },
): string | null {
  if (!isPlanningTarget(target.mode)) return `${target.key} is not a plan or research project — tickets are copied up into one of those`
  if (target.repo !== build.repo) return `${target.key} is in another codebase than ${build.key}`
  if (target.share) return `${target.key} is shared — copy into a project of your own`
  if (target.doneAt) return `${target.key} is marked done — reopen it, or copy into a new project`
  return null
}

export interface PlanningCopyDraft {
  title: string
  description: string
  acceptanceCriteria: string[]
  type: TicketType
  labels: string[]
}

const FIGURE_OUT_PREFIX = 'Figure out: '

/**
 * The copy of one build ticket: its title, description and criteria, a link
 * back, and its labels less the agency. In a research project every ticket is
 * a research question for Run research to work, so the copy is an AFK
 * `research` ticket. In a plan it is a Figure-out — a HITL `decision` ticket
 * titled "Figure out: …" — grilled into a decision doc.
 */
export function planningCopyDraft(
  source: PlanningTicket & { description?: string; acceptanceCriteria?: readonly string[] },
  opts: { to: PlanningTarget; build: { key: string }; base: string },
): PlanningCopyDraft {
  const back = `Copied from [${source.key}](${opts.base}/tickets/${source.key}) on the build ${opts.build.key}.`
  const research = opts.to === 'research'
  const dropped = new Set([COPIED_FROM_LABEL, 'afk', 'hitl'])
  const labels = [...(source.labels ?? []).filter((l) => !dropped.has(l)), research ? 'afk' : 'hitl']
  return {
    title: research || isFigureOut(source) ? source.title : `${FIGURE_OUT_PREFIX}${source.title}`,
    description: source.description?.trim() ? `${source.description.trim()}\n\n${back}` : back,
    acceptanceCriteria: [...(source.acceptanceCriteria ?? [])],
    type: research ? 'research' : 'decision',
    labels: [...labels, COPIED_FROM_LABEL],
  }
}

/** A stored copiedFrom as read: anything malformed reads as none. */
export function coerceCopiedFrom(v: unknown): TicketCopiedFrom | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const s = (x: unknown) => (typeof x === 'string' ? x : '')
  if (!s(r.ticketId)) return null
  return { ticketId: s(r.ticketId), ticketKey: s(r.ticketKey), projectId: s(r.projectId), projectKey: s(r.projectKey), at: s(r.at) }
}

type CopyTicketLike = { id: string; key: string; projectId: string | null; status: string; copiedFrom?: TicketCopiedFrom | null }

/**
 * Every source ticket's copies, by the source's id — the reverse of each
 * copy's `copiedFrom`, read once per request (never stored on the source).
 */
export function ticketCopyIndex(
  tickets: readonly CopyTicketLike[],
  projects: readonly { id: string; key: string; mode: string }[],
): Map<string, TicketCopyLink[]> {
  const byId = new Map(projects.map((p) => [p.id, p]))
  const out = new Map<string, TicketCopyLink[]>()
  for (const t of tickets) {
    const from = t.copiedFrom
    if (!from) continue
    const p = t.projectId ? byId.get(t.projectId) : undefined
    const link: TicketCopyLink = { ticketId: t.id, ticketKey: t.key, projectId: t.projectId ?? '', projectKey: p?.key ?? '', projectMode: p?.mode ?? '', status: t.status }
    const list = out.get(from.ticketId)
    if (list) list.push(link)
    else out.set(from.ticketId, [link])
  }
  return out
}

// ── The plan's sources: what its last step amends ───────────────────────────

/** Amending a copied-up source: its comment, and a rewritten description. */
export const AMEND_COMMENT_MAX = 4_000
export const AMEND_DESCRIPTION_MAX = 20_000

/** A decision or findings document, as a source's amendment links it. */
export type CopyDocRef = { docKey: string; url: string }

/**
 * A build ticket still open that one of a plan's or research project's
 * tickets was copied from — what that project's last step amends.
 */
export interface CopySource {
  ticketId: string
  ticketKey: string
  title: string
  status: string
  /** The build it sits on. */
  buildKey: string
  /** Its copy on the plan or research project. */
  copy: { ticketId: string; ticketKey: string; title: string; status: string }
  /**
   * What covers the source: on a plan, the copy's decision doc; on a research
   * project, the copy's findings document. null while it has none.
   */
  doc: CopyDocRef | null
}
/** A plan's source. */
export type PlanCopySource = CopySource

type SourceTicketLike = CopyTicketLike & { title: string; plannedFor?: string | null }

type BuildLike = { doneAt?: string | null }
/** Which builds' tickets a project's sources may sit on. */
type KeepBuild = (build: BuildLike | undefined) => boolean

/** A ticket of `owner` standing as a copy: on it, not a draft, copied from somewhere. */
function isCopyOn<T extends { projectId: string | null; plannedFor?: string | null; copiedFrom?: TicketCopiedFrom | null }>(
  owner: { id: string },
  t: T,
): t is T & { copiedFrom: TicketCopiedFrom } {
  return t.projectId === owner.id && !t.plannedFor && !!t.copiedFrom
}

/**
 * Why a ticket one of `owner`'s copies was copied from is not one of its
 * sources — null when it is: `own` it sits on `owner` itself, `finished` it
 * is closed, `build` its build is one `keepBuild` leaves out. The one rule
 * behind both the sources listed (copySourcesOf) and the refusals that
 * explain a missing one (researchAmendProblem).
 */
function sourceExclusion(
  owner: { id: string },
  source: { projectId: string | null; status: string },
  build: BuildLike | undefined,
  keepBuild: KeepBuild,
): 'own' | 'finished' | 'build' | null {
  if (source.projectId === owner.id) return 'own'
  if (!isOpen(source)) return 'finished'
  if (!keepBuild(build)) return 'build'
  return null
}

/** A research project's sources sit only on builds nobody marked done. */
const researchKeepsBuild: KeepBuild = (b) => !b?.doneAt

/**
 * The sources of the project `owner`, in the source's key order: for each of
 * its tickets (drafts left out) copied from a ticket that still exists, is
 * still open and sits on a build `keepBuild` takes, that ticket, its copy and
 * what `docOf` says covers it.
 */
function copySourcesOf<T extends SourceTicketLike>(
  owner: { id: string },
  tickets: readonly T[],
  projects: readonly { id: string; key: string; doneAt?: string | null }[],
  docOf: (copy: T) => CopyDocRef | null | undefined,
  keepBuild: KeepBuild,
): CopySource[] {
  const byId = new Map(tickets.map((t) => [t.id, t]))
  const projectById = new Map(projects.map((p) => [p.id, p]))
  const out: CopySource[] = []
  for (const copy of tickets) {
    if (!isCopyOn(owner, copy)) continue
    const source = byId.get(copy.copiedFrom.ticketId)
    if (!source) continue
    const build = source.projectId ? projectById.get(source.projectId) : undefined
    if (sourceExclusion(owner, source, build, keepBuild)) continue
    const doc = docOf(copy)
    out.push({
      ticketId: source.id,
      ticketKey: source.key,
      title: source.title,
      status: source.status,
      buildKey: build?.key || copy.copiedFrom.projectKey,
      copy: { ticketId: copy.id, ticketKey: copy.key, title: copy.title, status: copy.status },
      doc: doc ? { docKey: doc.docKey, url: doc.url } : null,
    })
  }
  return out.sort((a, b) => keyNumber(a.ticketKey) - keyNumber(b.ticketKey))
}

/**
 * The plan's sources, in the source's key order: for each ticket of the plan
 * copied from a build ticket that still exists and is still open, that
 * ticket, its copy and the copy's decision doc.
 */
export function planCopySources(
  plan: { id: string },
  tickets: readonly (SourceTicketLike & { decisionDoc?: CopyDocRef | null })[],
  projects: readonly { id: string; key: string }[],
): PlanCopySource[] {
  return copySourcesOf(plan, tickets, projects, (c) => c.decisionDoc, () => true)
}

/**
 * A research project's sources — what its Produce outcome amends — in the
 * source's key order: for each of its research questions copied up from a
 * build ticket that still exists and is still open, on a build nobody marked
 * done, that ticket, its copy and the copy's findings document.
 */
export function researchCopySources(
  research: { id: string },
  tickets: readonly (SourceTicketLike & { findingsDoc?: CopyDocRef | null })[],
  projects: readonly { id: string; key: string; doneAt?: string | null }[],
): CopySource[] {
  return copySourcesOf(research, tickets, projects, (c) => c.findingsDoc, researchKeepsBuild)
}

/**
 * Why a research project's outcome may not amend `ticket` — null when it may.
 * 400: none of the project's tickets was copied up from it; 409: it is
 * finished, or its build is marked done.
 */
export function researchAmendProblem(
  research: { id: string; key: string },
  ticket: { id: string; key: string; status: string; projectId: string | null },
  tickets: readonly { projectId: string | null; plannedFor?: string | null; copiedFrom?: TicketCopiedFrom | null }[],
  projects: readonly { id: string; key: string; doneAt?: string | null }[],
): { status: 400 | 409; why: string } | null {
  const copied = tickets.some((t) => isCopyOn(research, t) && t.copiedFrom.ticketId === ticket.id)
  const build = ticket.projectId ? projects.find((p) => p.id === ticket.projectId) : undefined
  const excluded = copied ? sourceExclusion(research, ticket, build, researchKeepsBuild) : 'own'
  if (excluded === 'own') return { status: 400, why: `${ticket.key} is not a build ticket ${research.key}'s research was copied up from` }
  if (excluded === 'finished') return { status: 409, why: `${ticket.key} is ${ticket.status} — only a source still open is amended` }
  if (excluded === 'build') return { status: 409, why: `${ticket.key}'s build ${build?.key ?? ''} is marked done — a finished build's tickets are not amended` }
  return null
}
