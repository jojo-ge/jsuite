// The HITL tickets a build still has open, and where they show: a build's run
// ends — and its branch ships — past an open HITL ticket, and the run sends no
// notice that names it, so the ticket shows where the operator looks before a
// merge. In the roll-up PR's description (the "Still to walk" section, written by
// server/utils/rollupPr.ts), on the build's page (StillToWalk.vue) and on its
// node in the graph (GraphNodeView.hitlOpen). Pure.
import type { ProjectMode } from './tracker'
import { keyNumber } from './projectOrder'
import { prSection, sectionLine } from './prSections'
import { waitsOnHuman } from './prompts'
import { ADVISORY_LABEL } from './reviewFindings'

type WalkTicket = { key: string; title: string; status: string; labels: string[] }
const isOpen = (t: { status: string }) => t.status !== 'done' && t.status !== 'merged'

/**
 * A project's open HITL tickets, in key order: the human's to work by the one
 * rule every reader shares (waitsOnHuman). A review's advisory notes are left
 * out — they are there to read, with nothing to walk.
 */
export function openHitlTickets<T extends WalkTicket>(mode: ProjectMode | null | undefined, tickets: readonly T[]): T[] {
  return tickets
    .filter((t) => isOpen(t) && !t.labels.includes(ADVISORY_LABEL) && waitsOnHuman(mode, t))
    .sort((a, b) => keyNumber(a.key) - keyNumber(b.key))
}

/** What a build's page lists as still to walk: nothing until its last run ended with a push. */
export function stillToWalk<T extends WalkTicket>(
  project: { mode: ProjectMode; auto?: { enabled: boolean; shipped?: { ok: boolean } | null } | null },
  tickets: readonly T[],
): T[] {
  if (project.mode !== 'standard' || project.auto?.enabled || !project.auto?.shipped?.ok) return []
  return openHitlTickets(project.mode, tickets)
}

/**
 * How a run that ended with its work done says what it left (AutoLoopPanel):
 * `work`, the kind of work there is none left of, and `report`, the sentence
 * after it ('' = nothing to add). `hitl` is what the run left for the human
 * (`ended.hitl`). An advisory note isn't that, but any open ticket keeps the
 * outcome report from being written, so a note open alone is given as why
 * there is none.
 */
export function endedWithText(hitl: readonly string[], tickets: ReadonlyArray<Pick<WalkTicket, 'key' | 'status' | 'labels'>>, hasReport: boolean): { work: 'AFK' | 'open'; report: string } {
  if (hitl.length) {
    return { work: 'AFK', report: ` ${hitl.join(', ')} (HITL) ${hitl.length === 1 ? 'was' : 'were'} left open for you${hasReport ? '' : ', so there is no outcome report'}.` }
  }
  const notes = tickets.filter((t) => isOpen(t) && t.labels.includes(ADVISORY_LABEL)).map((t) => t.key)
  const work = notes.length ? 'AFK' : 'open'
  if (hasReport) return { work, report: '' }
  if (!notes.length) return { work, report: ' No outcome report was recorded.' }
  return { work, report: ` There is no outcome report: it is written once every ticket is finished, and ${notes.join(', ')} (advisory) ${notes.length === 1 ? 'is' : 'are'} still open.` }
}

/** On a graph's node: "2 HITL tickets open: TICK-5, TICK-9" ('' = none). */
export function hitlOpenLabel(keys: readonly string[] | undefined): string {
  return keys?.length ? `${keys.length} HITL ticket${keys.length === 1 ? '' : 's'} open: ${keys.join(', ')}` : ''
}

// ── The roll-up PR's section ────────────────────────────────────────────────

const SECTION = prSection('still-to-walk')

/** The section as markdown, its marks included ('' = nothing is open, so no section). */
export function stillToWalkSection(tickets: ReadonlyArray<{ key: string; title: string }>): string {
  if (!tickets.length) return ''
  return SECTION.wrap(['## Still to walk', '', 'HITL tickets still open:', '', ...tickets.map((t) => `- ${t.key} ${sectionLine(t.title)}`), ''])
}

/** A PR description with its Still to walk section set to `section` (prSections.ts). */
export const withStillToWalk = SECTION.write
