// When a HITL ticket holds a run — the one rule, in one place (DOC-415,
// Decision 1). An open HITL ticket holds a run only while an open AFK ticket
// is blocked by it, directly or through other tickets. Held by nothing, the
// run goes on past it: it ends, pushes, and the ticket stays open for the
// human. The jButton's loop, a run plan's steps, a graph's run (between its
// builds: graphRun.ts) and the pages all ask here; nobody repeats the test.
//
// Beside it, the other question every reader shares: what an open blocker is to
// a run (blockerKind) — asked for a step's tickets (autoLoop.ts) and, for the
// work a run plan set aside, to say what it still waits behind once that answer
// is in, and for the plain loop's wait between loops (otherHolds). A plan never
// ends without that work.
//
// Pure: no Nuxt, no I/O — tests/hitlHold.test.ts.
import type { ProjectMode, TicketStatus } from '../composables/useTracker'
import { keyNumber } from './projectOrder'
import { heldFromAgents } from './prompts'

/** A ticket as the rule reads it. */
export interface HoldTicket {
  key: string
  status: TicketStatus
  /** Never handed to an agent by a run: the human's work, or paused by hand (heldFromAgents). */
  hitl: boolean
  /** Paused by hand: Unpause is its way on, not an answer, so the rule never says it holds a run. */
  paused?: boolean
  /** Every open ticket it waits behind, by key: its blockers and theirs, of any project (openBlockerKeys). */
  blockers: readonly string[]
  /** Assigned, by hand or by an agent. Left out = not. */
  claimed?: boolean
  /** Can a run start it now? The engine always says; a page only says no, of a ticket that is the other side of a share's (holdTickets). Left out = not known. */
  frontier?: boolean
}

const isOpen = (t: { status: string }) => t.status !== 'done' && t.status !== 'merged'
const inKeyOrder = (keys: Iterable<string>) => [...new Set(keys)].sort((a, b) => keyNumber(a) - keyNumber(b) || a.localeCompare(b))

/**
 * The keys of every open ticket this one waits behind: its open blockers and,
 * through each, theirs — of any project, so a chain that leaves the project
 * and comes back still counts. A finished one, or one that no longer exists,
 * blocks nothing and ends its chain.
 */
export function openBlockerKeys(ticket: { blockedBy?: readonly string[] }, byId: ReadonlyMap<string, { key: string; status: string; blockedBy?: readonly string[] }>): string[] {
  const keys = new Map<string, string>()
  const next = [...(ticket.blockedBy ?? [])]
  while (next.length) {
    const id = next.pop()!
    const b = byId.get(id)
    if (keys.has(id) || !b || !isOpen(b)) continue
    keys.set(id, b.key)
    next.push(...(b.blockedBy ?? []))
  }
  return [...keys.values()]
}

/** Every open ticket among `tickets` that waits behind `key`, directly or through other tickets. */
export function ticketsBehind<T extends Pick<HoldTicket, 'key' | 'status' | 'blockers'>>(key: string, tickets: readonly T[]): T[] {
  return tickets.filter((t) => t.key !== key && isOpen(t) && t.blockers.includes(key))
}

/** The open AFK tickets that wait behind `key` — one paused by hand isn't work its end would set going. */
export function afkBehind<T extends HoldTicket>(key: string, tickets: readonly T[]): T[] {
  return ticketsBehind(key, tickets).filter((t) => !t.hitl && !t.paused)
}

/** Does this open HITL ticket hold the run? Only while an open AFK ticket waits behind it. */
export function hitlHoldsRun(key: string, tickets: readonly HoldTicket[]): boolean {
  const holder = tickets.find((t) => t.key === key)
  return !!holder && isOpen(holder) && holder.hitl && !holder.paused && afkBehind(key, tickets).length > 0
}

/** The HITL tickets that hold the run and can be answered now — nothing open blocks them — in key order. */
export function holdersNow(tickets: readonly HoldTicket[]): string[] {
  return inKeyOrder(tickets.filter((t) => !t.blockers.length && hitlHoldsRun(t.key, tickets)).map((t) => t.key))
}

/** The AFK tickets that wait behind any of these HITL tickets, in key order. */
export function behindHolders(holders: readonly string[], tickets: readonly HoldTicket[]): string[] {
  return inKeyOrder(holders.flatMap((k) => afkBehind(k, tickets).map((t) => t.key)))
}

/**
 * The rule asked from the other side: the open HITL tickets that hold the run
 * and that this open ticket waits behind, by key — [] when none does. A run
 * plan sets such a ticket aside (setAsideOf, asideRules.ts).
 */
export function holdersOf(key: string, tickets: readonly HoldTicket[]): string[] {
  const t = tickets.find((x) => x.key === key)
  return t && isOpen(t) ? t.blockers.filter((b) => hitlHoldsRun(b, tickets)) : []
}

/** Tickets that wait (`keys`), and what they wait behind (`by`). */
export interface HeldBy {
  keys: string[]
  by: string[]
}

/** What some AFK tickets wait for though no HITL ticket's answer would free them (otherHolds). */
export interface OtherHolds {
  /** In progress or claimed themselves. */
  taken: string[]
  /** Behind a ticket in progress or claimed: it finishes by itself. */
  working: HeldBy
  /** Behind a ticket paused by hand: Unpause is the way on. */
  paused: HeldBy
  /** Behind a ticket the run can never start: another project's, or the other side of a share's. */
  elsewhere: HeldBy
  /** None of these, and yet they can't start: tickets that block each other, or one that is not this side's to start. */
  stuck: string[]
  /** Held by nothing of this: the run starts it, or what is in front of it, by itself. */
  free: string[]
}

/** Someone is on it. A claimed ticket that is itself blocked waits for its blockers, which are read on their own. */
const isTaken = (t: HoldTicket) => t.status === 'in_progress' || (!!t.claimed && !t.blockers.length)

/**
 * What an open blocker is to a run:
 * - `run`: the project's AFK work, the run's to start — now, or once its own blockers are finished;
 * - `working`: AFK work in progress or claimed, which finishes by itself;
 * - `human`: a HITL ticket, waiting for its answer;
 * - `paused`: paused by hand, waiting for Unpause;
 * - `elsewhere`: never the run's to start — another project's, or the other side of a share's.
 *   (The other side's is known by the frontier alone: in work it reads `working`, and one that is itself blocked reads `run` until its blockers are finished.)
 */
export type BlockerKind = 'run' | 'working' | 'human' | 'paused' | 'elsewhere'

/** The one answer to what an open blocker is to a run. `blocker`: its ticket among the project's own — undefined when it is not one of them. */
export function blockerKind(blocker: HoldTicket | undefined): BlockerKind {
  if (!blocker) return 'elsewhere'
  if (blocker.paused) return 'paused'
  if (blocker.hitl) return 'human'
  if (isTaken(blocker)) return 'working'
  // Free, unclaimed and still not on the frontier: not this side's to start.
  return !blocker.blockers.length && blocker.frontier === false ? 'elsewhere' : 'run'
}

/** The kinds that neither the run's own work nor a HITL ticket's answer ever clears. */
export type OutOfReach = Extract<BlockerKind, 'paused' | 'elsewhere'>
export const isOutOfReach = (kind: BlockerKind): kind is OutOfReach => kind === 'paused' || kind === 'elsewhere'

/**
 * Of these open AFK tickets, what each waits for that is no open HITL ticket's
 * answer — asked of the tickets a run plan set aside once their answer is in:
 * the run waits for it, or names it, and never ends without them (lastStretch,
 * autoLoop.ts). Asked too of the open tickets between the plain loop's loops,
 * for its pause to name (idleWait); the pages say it in the same terms (setAside.ts).
 */
export function otherHolds(keys: readonly string[], tickets: readonly HoldTicket[]): OtherHolds {
  const byKey = new Map(tickets.map((t) => [t.key, t]))
  const held = { working: { keys: [], by: [] }, paused: { keys: [], by: [] }, elsewhere: { keys: [], by: [] } } as Record<'working' | 'paused' | 'elsewhere', HeldBy>
  const out: OtherHolds = { taken: [], ...held, stuck: [], free: [] }
  for (const key of inKeyOrder(keys)) {
    const own = byKey.get(key)
    if (!own || !isOpen(own) || own.hitl) continue
    if (isTaken(own)) {
      out.taken.push(key)
      continue
    }
    const holds = own.blockers.flatMap((by) => {
      const kind = blockerKind(byKey.get(by))
      // The run starts it, or an answer frees it: no hold of its own.
      return kind === 'run' || kind === 'human' ? [] : [{ by, kind }]
    })
    for (const { by, kind } of holds) {
      held[kind].keys.push(key)
      held[kind].by.push(by)
    }
    if (holds.length) continue
    // Nothing holds it: it can start, or something at the head of its chain can — else it never will.
    const starts = own.blockers.length ? own.blockers.some((b) => !byKey.get(b)!.blockers.length) : own.frontier !== false
    ;(starts ? out.free : out.stuck).push(key)
  }
  for (const h of Object.values(held)) Object.assign(h, { keys: inKeyOrder(h.keys), by: inKeyOrder(h.by) })
  return out
}

/**
 * A page's tickets as the rule reads them: `mine` the project's own, `all` every ticket known, for the blockers.
 * `share`: the project's, to know a ticket that is the other side's to start; null for a project that is not
 * shared. Never optional: a page that left it out missed a wait the engine was in.
 */
export function holdTickets(
  mode: ProjectMode | null | undefined,
  mine: ReadonlyArray<{ key: string; status: TicketStatus; title?: string; labels?: readonly string[]; blockedBy?: readonly string[]; assignee?: string; owner?: string; transfer?: string }>,
  all: ReadonlyArray<{ id: string; key: string; status: string; blockedBy?: readonly string[] }>,
  share: { side: string } | null,
): HoldTicket[] {
  const byId = new Map(all.map((t) => [t.id, t]))
  return mine.map((t) => ({
    key: t.key,
    status: t.status,
    hitl: heldFromAgents(mode, t),
    paused: !!t.labels?.includes('paused'),
    blockers: openBlockerKeys(t, byId),
    ...(t.assignee ? { claimed: true } : {}),
    ...(t.transfer || (share && t.owner && t.owner !== share.side) ? { frontier: false } : {}),
  }))
}
