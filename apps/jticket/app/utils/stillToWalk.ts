// The HITL tickets a build still has open, and where they show: a build's run
// ends — and its branch ships — past an open HITL ticket, and the run sends no
// notice that names it, so the ticket shows where the operator looks before a
// merge. In the roll-up PR's description (the "Still to walk" section, written by
// server/utils/rollupPr.ts), on the build's page (StillToWalk.vue) and on its
// node in the graph (GraphNodeView.hitlOpen). Pure.
import type { ProjectMode } from '../composables/useTracker'
import { keyNumber } from './projectOrder'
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
// Held between two HTML comments GitHub doesn't show, so a later push finds
// its own section again and leaves every other word of the description alone.

const SECTION_START = '<!-- jticket:still-to-walk (jTicket writes this section again at each push) -->'
const SECTION_END = '<!-- /jticket:still-to-walk -->'
// From a start mark to the nearest end mark with no other start between them: a start whose end
// was deleted by hand must not take the text after it along. The blank line before it goes with it.
const SECTION = /((?:\r?\n){0,2})(<!-- jticket:still-to-walk[^>]*-->(?:(?!<!-- jticket:still-to-walk)[\s\S])*?<!-- \/jticket:still-to-walk -->)/g

/** The section as markdown, its marks included ('' = nothing is open, so no section). */
export function stillToWalkSection(tickets: ReadonlyArray<{ key: string; title: string }>): string {
  if (!tickets.length) return ''
  // One line each, and no comment mark that could hide the rest of the section.
  const title = (s: string) => s.replace(/<!--|-->/g, '').replace(/\s+/g, ' ').trim()
  return [
    SECTION_START,
    '## Still to walk',
    '',
    'HITL tickets still open:',
    '',
    ...tickets.map((t) => `- ${t.key} ${title(t.title)}`),
    '',
    SECTION_END,
  ].join('\n')
}

/**
 * A PR description with its Still to walk section set to `section`: written
 * over where it stands, added at the end when there is none, taken out when
 * `section` is ''. Everything else stays as it is, and a description whose
 * section already says this comes back untouched.
 */
export function withStillToWalk(body: string, section: string): string {
  const lf = (s: string) => s.replace(/\r\n/g, '\n')
  let written = false
  const out = body.replace(SECTION, (_all, before: string, old: string) => {
    if (written || !section) return ''
    written = true
    // GitHub's own editor saves CRLF: the same words are no change.
    return before + (lf(old) === section ? old : section)
  })
  if (written || !section) return out
  return out.trim() ? `${out.replace(/\s+$/, '')}\n\n${section}` : section
}
