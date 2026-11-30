// Research projects (mode 'research', shown as **Research**): a ticketed
// project whose tickets are research questions, always inside a codebase.
// Besides the title and description (the brief) it keeps a free-form
// **outcome instruction** — what the research should end in, in the
// operator's own words. jTicket gives that text no fixed shape: it is read
// verbatim by the step that produces the outcome.
//
// Research projects live on the Research page (/research), off the Projects
// page, the home board and Today. Client-safe and import-free: the server's
// create/patch rules (server/utils/research.ts) and the pages read it alike.

/** What a research project keeps beyond its brief. */
export interface ProjectResearch {
  /** What the research should end in, in the operator's words. '' = not written yet. */
  outcome: string
}

/** The longest outcome instruction accepted — refused past it, never truncated. */
export const RESEARCH_OUTCOME_MAX = 8000

export const isResearchProject = (p: { mode?: string } | null | undefined): boolean => p?.mode === 'research'

/** The stored record as read: anything that isn't an object reads as none. */
export function coerceResearch(value: unknown): ProjectResearch | null {
  if (!value || typeof value !== 'object') return null
  const outcome = (value as { outcome?: unknown }).outcome
  return { outcome: typeof outcome === 'string' ? outcome.trim() : '' }
}

/**
 * A `research` field sent to POST/PATCH, checked: `{outcome}` with outcome a
 * string ('' or null clears it). Returns the clean record, or `why` it was
 * refused.
 */
export function researchInput(value: unknown): { ok: true; research: ProjectResearch } | { ok: false; why: string } {
  if (value === null || value === undefined) return { ok: true, research: { outcome: '' } }
  if (typeof value !== 'object' || Array.isArray(value)) return { ok: false, why: 'research must be an object: {outcome}' }
  const outcome = (value as { outcome?: unknown }).outcome
  if (outcome !== undefined && outcome !== null && typeof outcome !== 'string') {
    return { ok: false, why: 'research.outcome must be text — the outcome instruction, in your own words' }
  }
  const text = (outcome ?? '').trim()
  if (text.length > RESEARCH_OUTCOME_MAX) {
    return { ok: false, why: `research.outcome is ${text.length} characters — at most ${RESEARCH_OUTCOME_MAX}` }
  }
  return { ok: true, research: { outcome: text } }
}

/** A research project's outcome instruction ('' when none is written). */
export const researchOutcome = (p: { research?: ProjectResearch | null } | null | undefined): string => p?.research?.outcome ?? ''

export interface ResearchRow<P> {
  project: P
  total: number
  open: number
  done: number
}

/**
 * The Research page's rows: the research projects among `projects`, each with
 * its ticket counts (a ticket is done when `isDone` says so), newest first.
 */
export function researchRows<P extends { id: string; mode?: string; createdAt: string }, S extends string>(
  projects: P[],
  tickets: ReadonlyArray<{ projectId: string | null; status: S }>,
  isDone: (status: S) => boolean,
): ResearchRow<P>[] {
  const counts = new Map<string, { total: number; done: number }>()
  for (const t of tickets) {
    if (!t.projectId) continue
    const c = counts.get(t.projectId) ?? { total: 0, done: 0 }
    c.total++
    if (isDone(t.status)) c.done++
    counts.set(t.projectId, c)
  }
  return projects
    .filter(isResearchProject)
    .map((project) => {
      const c = counts.get(project.id) ?? { total: 0, done: 0 }
      return { project, total: c.total, done: c.done, open: c.total - c.done }
    })
    .sort((a, b) => b.project.createdAt.localeCompare(a.project.createdAt))
}
