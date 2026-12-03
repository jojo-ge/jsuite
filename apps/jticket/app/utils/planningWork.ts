// Planning work sitting in a build.
//
// A build is for building. Research mode refuses to build, but nothing in
// build mode noticed research: a build can fill up with "Decide …",
// "Figure out: …" and research tickets — work that belongs in a plan or a
// research project — and its runs then wait on them or skip them. So when
// MOST of a build's open tickets are planning work, its page warns, naming
// how many, and offers to copy them up into a new plan or research project.
//
// It only warns. Nothing here — or anywhere that reads it — holds a run,
// refuses a dispatch or blocks a merge: the build runs exactly as before.
//
// Copying never moves: the originals stay on the build (labelled
// `planning:copied-up`, so a second copy doesn't file them again) for the
// human to close once the plan or research has them.
//
// Pure: no Nuxt, no store, no I/O — tests/planningWork.test.ts. The store
// side is server/utils/planningCopy.ts.
import type { TicketType } from '../composables/useTracker'
import { isFigureOut } from './prompts'

/** "Mostly": more than this share of the build's open tickets. */
export const PLANNING_SHARE = 0.5
/** Fewer planning tickets than this never warns — two decisions in a three-ticket build are normal. */
export const PLANNING_MIN = 3

/** On a build ticket already copied up into a plan or research project. */
export const COPIED_UP_LABEL = 'planning:copied-up'
/** On the copy, in the plan or research project. */
export const COPIED_FROM_LABEL = 'planning:from-build'

/** The project types planning work is copied up into. */
export type PlanningTarget = 'plan' | 'research'

export interface PlanningTicket {
  key: string
  title: string
  type?: TicketType
  status: string
  labels?: readonly string[]
}

const FINISHED = new Set(['done', 'merged'])
const isOpen = (t: { status: string }) => !FINISHED.has(t.status)

/** Planning, not building: a research or decision ticket, or one titled "Figure out: …". */
export function isPlanningTicket(t: { type?: string; title?: string }): boolean {
  return t.type === 'research' || t.type === 'decision' || isFigureOut(t)
}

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
    copyable: planning.filter((t) => !(t.labels ?? []).includes(COPIED_UP_LABEL)).map((t) => t.key),
  }
}

/** The warning's line: "7 of this build's 9 open tickets are research, decision or Figure-out work". */
export function planningWarningText(w: Pick<PlanningWarning, 'open' | 'planning'>): string {
  return `${w.planning.length} of this build's ${w.open} open ticket${w.open === 1 ? '' : 's'} ${w.planning.length === 1 ? 'is' : 'are'} research, decision or Figure-out work`
}

/** What POST /api/projects/:id/planning/copy answers. */
export interface PlanningCopyResult {
  /** The new project; null when there was nothing to copy (none is made). */
  project: { id: string; key: string; title: string; mode: PlanningTarget; url: string } | null
  /** Each build ticket copied now, and its copy. */
  sent: Array<{ key: string; ticketKey: string }>
  /** Named tickets already copied up — nothing new filed. */
  already: string[]
  /** Named tickets that aren't the build's open planning work. */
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
  const intro = `Copied up from the build [${build.key} ${build.title}](${base}/projects/${build.key}): ${what} that were planning work, not building.`
  return to === 'research'
    ? `${intro}\n\nEach ticket is one research question. The originals stay on the build until they are closed there.`
    : `${intro}\n\nWork them here into decisions and a ticket plan. The originals stay on the build until they are closed there.`
}

export interface PlanningCopyDraft {
  title: string
  description: string
  acceptanceCriteria: string[]
  type: TicketType
  labels: string[]
}

/**
 * The copy of one build ticket: its title, description and criteria, a link
 * back, and its labels less the copy markers. In a research project every
 * ticket is a research question for Run research to work, so the copy is an
 * AFK `research` ticket; in a plan it keeps its own type and agency.
 */
export function planningCopyDraft(
  source: PlanningTicket & { description?: string; acceptanceCriteria?: readonly string[] },
  opts: { to: PlanningTarget; build: { key: string }; base: string },
): PlanningCopyDraft {
  const back = `Copied from [${source.key}](${opts.base}/tickets/${source.key}) on the build ${opts.build.key}.`
  const research = opts.to === 'research'
  const dropped = new Set([COPIED_UP_LABEL, COPIED_FROM_LABEL, ...(research ? ['afk', 'hitl'] : [])])
  const labels = [...(source.labels ?? []).filter((l) => !dropped.has(l)), ...(research ? ['afk'] : [])]
  return {
    title: source.title,
    description: source.description?.trim() ? `${source.description.trim()}\n\n${back}` : back,
    acceptanceCriteria: [...(source.acceptanceCriteria ?? [])],
    type: research ? 'research' : (source.type ?? 'task'),
    labels: [...labels, COPIED_FROM_LABEL],
  }
}
