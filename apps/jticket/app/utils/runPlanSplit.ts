// Splitting a build project into several — what the run plan builder proposes
// when a project holds more than one capability.
//
// A build is one capability that can stand alone; how many lines its roll-up
// PR has never decides a cut. The `/jrunplan` session reads every open ticket
// anyway; when the work is a second capability with a reason of its own to be
// a build (CUT_REASONS, graphs.ts: it depends on the first, improves it, must
// wait for production to verify it, or is the next step of a high-risk
// change), it PROPOSES a split to the human with the question tool and waits.
// Only an accepted proposal reaches POST /api/projects/:id/run-plan/split: the
// project keeps its first capability, and each later one becomes a build
// project of its own, chained after it in a graph, with its tickets moved in
// and the reason for the cut on the edge into it.
//
// The split starts nothing and enters nothing: each later build waits for the
// human's Move on and their Start, or for the graph's run (graphRun.ts).
//
// Pure: no Nuxt, no I/O — tests/runPlanSplit.test.ts. The store side is
// server/utils/runPlanSplit.ts.
import { coerceCutReason, CUT_REASONS, type CutReason } from './graphs'

/** One later build of a split, as proposed: what the slice is, and the open tickets that move into it. */
export interface SplitBuild {
  title: string
  /** What capability the build delivers and how you would show it. */
  note: string
  /** Why it is a build of its own, cut from the one before it ('' = not said — a problem). */
  reason: CutReason | ''
  /** The reason in a few words: what must be verified, what the risk is. */
  why: string
  /** Ticket keys, in the source project today. */
  tickets: string[]
}

/** A ticket of the project being split, as the rules read it. */
export interface SplitTicket {
  id: string
  key: string
  status: string
  /** Ticket ids that gate it. */
  blockedBy: string[]
  /** It has a local PR that is neither merged nor closed. */
  openPr: boolean
}

const finished = (t: Pick<SplitTicket, 'status'>) => t.status === 'done' || t.status === 'merged'

/** The body's `builds`, as sent — anything malformed dropped to '' / [] so splitProblems can name it. */
export function coerceSplitBuilds(raw: unknown): SplitBuild[] {
  if (!Array.isArray(raw)) return []
  const keys = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((k): k is string => typeof k === 'string').map((k) => k.trim()).filter(Boolean))] : [])
  return raw.map((b: any): SplitBuild => ({
    title: typeof b?.title === 'string' ? b.title.trim().slice(0, 200) : '',
    note: typeof b?.note === 'string' ? b.note.trim() : '',
    reason: coerceCutReason(b?.reason),
    why: typeof b?.why === 'string' ? b.why.trim().slice(0, 300) : '',
    tickets: keys(b?.tickets),
  }))
}

/**
 * Everything that stops the split — [] when it can go ahead. `tickets` are
 * the source project's own.
 *
 * - every build has a title, the reason it is cut from the one before it,
 *   and at least one ticket, and a ticket moves once
 * - only untouched open work moves: a ticket that is in progress, finished,
 *   or has a local PR open belongs to the build it was started in
 * - the source keeps at least one open ticket (else nothing was split off —
 *   it would be a rename)
 * - blockers point backwards: a ticket's open blocker sits in its own build
 *   or an earlier one. A build waiting on work that comes after it could
 *   never finish.
 */
export function splitProblems(input: { projectKey: string; tickets: SplitTicket[]; builds: SplitBuild[] }): string[] {
  const { projectKey, tickets, builds } = input
  const problems: string[] = []
  if (!builds.length) return [`send {"builds": [{"title", "note", "reason": ${CUT_REASONS.join(' | ')}, "why", "tickets": ["TICK-n", …]}, …]} — the later builds, in order; the tickets left out stay in this project`]
  const byKey = new Map(tickets.map((t) => [t.key, t]))
  const byId = new Map(tickets.map((t) => [t.id, t]))
  /** Ticket key → the build it moves to (1-based; the source project is slice 0). */
  const sliceOf = new Map<string, number>()
  const name = (slice: number) => (slice === 0 ? projectKey : `build ${slice} (${builds[slice - 1]!.title || 'untitled'})`)

  builds.forEach((b, i) => {
    if (!b.title) problems.push(`build ${i + 1} has no title`)
    if (!b.reason) problems.push(`build ${i + 1}${b.title ? ` (${b.title})` : ''} names no reason for the cut — "reason" is one of ${CUT_REASONS.join(', ')}; size, a feature flag or "safe to ship" is never one`)
    if (!b.tickets.length) problems.push(`build ${i + 1}${b.title ? ` (${b.title})` : ''} has no tickets — a build with nothing in it is not a slice`)
    for (const key of b.tickets) {
      const t = byKey.get(key)
      if (!t) problems.push(`${key} is not one of ${projectKey}'s tickets`)
      else if (finished(t)) problems.push(`${key} is already finished — it stays in ${projectKey}, where it was built`)
      else if (t.status !== 'todo') problems.push(`${key} is in progress — it stays in ${projectKey}, where it was started`)
      else if (t.openPr) problems.push(`${key} has a local PR open against ${projectKey}'s branch — it stays in ${projectKey}`)
      else if (sliceOf.has(key)) problems.push(`${key} is in build ${sliceOf.get(key)} and build ${i + 1} — a ticket moves once`)
      else sliceOf.set(key, i + 1)
    }
  })

  const open = tickets.filter((t) => !finished(t))
  if (open.length && open.every((t) => sliceOf.has(t.key))) {
    problems.push(`every open ticket would move out of ${projectKey} — leave the first slice's tickets out of "builds": they stay here`)
  }

  for (const t of open) {
    const slice = sliceOf.get(t.key) ?? 0
    for (const id of t.blockedBy) {
      const b = byId.get(id)
      if (!b || finished(b)) continue
      const at = sliceOf.get(b.key) ?? 0
      if (at > slice) problems.push(`${t.key} (${name(slice)}) is blocked by ${b.key}, which would move to the later ${name(at)} — a build can't wait on work that comes after it`)
    }
  }
  return problems
}

/** The note a split-off build's node carries: the proposer's, then where it came from. */
export function splitNote(note: string, source: { key: string; title: string }): string {
  const from = `Split from ${source.key} ${source.title} — that project's docs (its spec among them) are this build's reference.`
  return note ? `${note}\n\n${from}` : from
}
