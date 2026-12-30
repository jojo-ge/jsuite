// What a run plan sets aside, and what a step takes in — the rules (DOC-415,
// Decisions 1 and 6; DOC-420, Decision 1). The tick asks them (planStep and the
// transitions, autoLoop.ts) and so do the server and the Run setup tab; how
// they are said is setAside.ts and takenIn.ts. Which HITL ticket holds a run,
// and what an open blocker is to one, is hitlHold.ts.
//
// Pure: no Nuxt, no I/O, and no import of autoLoop.ts but its types —
// tests/hitlHold.test.ts, tests/takeIn.test.ts.
import type { AsideRecord, AutoLoop, AutoWorld, AutoWorldPr, AutoWorldTicket, TakenInRecord } from './autoLoop'
import { blockerKind, hitlHoldsRun, holdersOf, isOutOfReach, type HoldTicket, type OutOfReach } from './hitlHold'
import { mergeBetween, ticketSteps, type RunPlan } from './runPlan'
import { byTicketKey as byKey, isPrLanded as landed, isTicketFinished as finished } from './ticketState'

/** Would a merge sweep take this PR? One still to land — but never an open HITL ticket's: that is work in progress in the human's hands. */
export function sweepable(p: AutoWorldPr, tickets: readonly AutoWorldTicket[]): boolean {
  const t = tickets.find((x) => x.key === p.ticketKey)
  return !landed(p) && (!t?.hitl || finished(t))
}

/**
 * Of a plan step's open tickets (`keys`), the ones the run sets aside
 * (DOC-420, Decision 1), each with what it waits behind:
 * - an AFK ticket nobody is working that waits behind an open HITL ticket —
 *   the one rule's answer, chains included (holdersOf) — or behind a ticket
 *   of the step this call sets aside (it is recorded behind that ticket) — or,
 *   with nothing open in front of it any more, behind
 *   a finished ticket whose PR is still to land (blockersToLand): started now
 *   it would be built without that code. The next merge step or the last
 *   stretch lands the PR, and the ticket runs after the last step — unless
 *   the step lands it itself, for a ticket it took in (landsInStep);
 * - a HITL ticket that holds the run (hitlHoldsRun): the human's, waited for
 *   after the last step ([] — it waits behind nothing).
 * Never a ticket in work (dispatched, or in progress), which the step waits
 * for, nor one paused by hand, whose way on is Unpause, nor one that also
 * waits behind another project's ticket, a paused one or one that is the other
 * side of a share's (blockedElsewhere): the answer alone would not free it, so
 * it holds its step as before. A step ends, or is skipped, once all it still
 * holds is in here.
 */
export function setAsideOf(state: Pick<AutoLoop, 'dispatched'> & Partial<Pick<AutoLoop, 'takenIn'>>, world: Pick<AutoWorld, 'tickets' | 'prs'>, keys: readonly string[]): AsideRecord {
  const out: AsideRecord = {}
  // One set aside in this call sets aside what it blocks, whatever their order: go round until a pass adds none.
  const pass = [...keys]
  for (let i = 0; i < pass.length; i++) {
    const key = pass[i]!
    const t = world.tickets.find((x) => x.key === key)
    if (!t || finished(t) || t.paused || key in out) continue
    if (t.hitl) {
      if (hitlHoldsRun(key, world.tickets)) out[key] = []
      continue
    }
    if (state.dispatched[key] || t.status !== 'todo' || blockedElsewhere(t, world.tickets)) continue
    const holders = holdersOf(key, world.tickets)
    // …or behind a ticket of the step that this call sets aside. (One set aside before, its answer in early, no longer
    // holds what it blocks: the step takes it in — outsideBlockers — or, when the run can't start it, pauses over it.)
    const earlier = (keys: readonly string[] = []) => keys.filter((b) => b in out && !finished(world.tickets.find((x) => x.key === b)))
    // Named by the ones it is blocked by directly, when any is; else by those further up its chain.
    const before = earlier(t.blockedBy).length ? earlier(t.blockedBy) : earlier(t.blockers)
    // …or, with every blocker finished, behind the ones whose code has not landed. One still open holds the step as before.
    // (A taken-in ticket's PR is landed inside the step: no reason to set what it blocks aside.)
    const behind = holders.length ? holders : before.length ? before : t.blockers.length ? [] : blockersToLand(world, key).filter((b) => !landsInStep(state, key, b))
    if (!behind.length) continue
    out[key] = [...behind].sort(byKey)
    pass.push(...keys.filter((k) => !(k in out)))
  }
  return out
}

/**
 * Does this ticket also wait behind something the operator's answer cannot
 * clear — a ticket paused by hand, or one never the run's to start: another
 * project's, or the other side of a share's (blockerKind)? Then a step does not
 * set it aside: it holds that step, which pauses over it (outsideBlockers). In
 * no step still to come it is set aside all the same (heldWork), and the pause
 * after the last step names what it waits behind.
 */
function blockedElsewhere(t: Pick<HoldTicket, 'blockers'>, tickets: readonly HoldTicket[]): boolean {
  return t.blockers.some((b) => isOutOfReach(blockerKind(tickets.find((x) => x.key === b))))
}

/**
 * In a run plan's implement step: does the step itself land this finished
 * blocker's PR before `key` starts (landTakenIn)? Yes when the blocker was
 * taken in, or `key` was: a ticket the step took in starts from a tip that
 * holds everything it waited for. Any other unlanded blocker is the next
 * merge step's, or the last stretch's (setAsideOf).
 */
export function landsInStep(state: Partial<Pick<AutoLoop, 'takenIn'>>, key: string, blocker: string): boolean {
  const takenIn = state.takenIn ?? {}
  return blocker in takenIn || key in takenIn
}

/** A step's ticket and the ticket it waits behind that the run can't start. */
export interface OutsideHold {
  ticket: string
  by: string
  why: OutOfReach
}

/** What outsideBlockers found: `take` — the tickets to take into the step, each with the step's tickets it blocks; `held` — the step's tickets behind one the run can't start. */
export interface OutsideBlockers {
  take: TakenInRecord
  held: OutsideHold[]
}
export const NO_OUTSIDE: OutsideBlockers = { take: {}, held: [] }

/**
 * A run plan's implement step, for its open tickets nobody is working
 * (`keys`) that wait behind an open ticket (DOC-415, Decision 6). For an AFK
 * ticket the whole chain is read (`blockers`):
 * - every ticket in it is AFK work of this project: the ones outside the step
 *   are taken in (`take`: added to the step and run there, in the order the
 *   chain frees them — one in work already is waited for, and its PR landed
 *   like the others');
 * - one is paused by hand, another project's, or not this side's to start:
 *   nothing is taken in for that ticket, and the step pauses over it once
 *   nothing of it can move (`held`, 'blocked-outside');
 * - else one is HITL: nothing is taken in — the ticket is set aside behind it
 *   and the plan goes on (setAsideOf).
 * For a HITL ticket each blocker outside the step is read on its own (TICK-2150):
 * one the run can bring to its end is taken in (runsToItsEnd), whatever else the
 * ticket waits behind, and nothing ever holds the step (never in `held`).
 */
export function outsideBlockers(state: Pick<AutoLoop, 'tickets' | 'dispatched' | 'takenIn'>, world: Pick<AutoWorld, 'tickets'>, keys: readonly string[]): OutsideBlockers {
  const find = (k: string) => world.tickets.find((t) => t.key === k)
  const take: TakenInRecord = {}
  const held: OutsideHold[] = []
  for (const key of keys) {
    const t = find(key)
    if (!t || finished(t) || t.paused || state.dispatched[key] || t.status !== 'todo' || !t.blockers.length) continue
    // Taken in for the step's own ticket: one taken in for a ticket that was itself taken in serves that one's.
    const roots = state.takenIn[key] ?? [key]
    const addToTake = (by: string) => {
      if (!state.tickets.includes(by)) take[by] = [...new Set([...(take[by] ?? []), ...roots])].sort(byKey)
    }
    if (t.hitl) {
      t.blockers.filter((b) => runsToItsEnd(b, world.tickets)).forEach(addToTake)
      continue
    }
    const waits = t.blockers.map((by) => ({ by, kind: blockerKind(find(by)) }))
    // (A paused ticket of the step itself is the step's own wait, as ever: Unpause frees it.)
    const cant = waits.flatMap(({ by, kind }) => (isOutOfReach(kind) && !state.tickets.includes(by) ? [{ ticket: key, by, why: kind }] : []))
    if (cant.length) {
      held.push(...cant)
      continue
    }
    if (waits.some((w) => w.kind === 'human')) continue
    waits.forEach(({ by }) => addToTake(by))
  }
  return { take, held: held.sort((a, b) => byKey(a.ticket, b.ticket) || byKey(a.by, b.by)) }
}

/**
 * Can the run bring this open blocker of a HITL ticket to its end by itself —
 * it and everything it waits behind AFK work of the project, in progress or
 * free to start? Not one somebody claimed and has not started: the step would
 * stand waiting for them, for a HITL ticket that may hold nothing.
 */
function runsToItsEnd(key: string, tickets: readonly HoldTicket[]): boolean {
  const find = (k: string) => tickets.find((t) => t.key === k)
  return [key, ...(find(key)?.blockers ?? [])].every((k) => {
    const b = find(k)
    const kind = blockerKind(b)
    return (kind === 'run' || kind === 'working') && !(b!.claimed && b!.status === 'todo')
  })
}

/** Was this ticket taken in for HITL tickets alone (an AFK one it was also taken in for counts no more once finished)? */
function takenInForHitl(state: Pick<AutoLoop, 'takenIn'>, key: string, tickets: readonly HoldTicket[]): boolean {
  const roots = (state.takenIn[key] ?? []).flatMap((r) => tickets.find((t) => t.key === r) ?? [])
  const human = roots.filter((t) => t.hitl && !t.paused)
  return human.length > 0 && roots.every((t) => human.includes(t) || finished(t))
}

/**
 * A ticket the step took in for HITL tickets alone, not started yet, that the
 * run can no longer bring to its end: paused or claimed since, or behind a new
 * blocker that is the human's, paused or another project's. The step lets it
 * go — it neither waits nor pauses for it, as it would not have taken it in —
 * and picks it up again should that clear while the step is on.
 */
export function letGo(state: Pick<AutoLoop, 'takenIn' | 'dispatched'>, key: string, tickets: readonly HoldTicket[]): boolean {
  const t = tickets.find((x) => x.key === key)
  return !!t && t.status === 'todo' && !state.dispatched[key] && takenInForHitl(state, key, tickets) && !runsToItsEnd(key, tickets)
}

/** Continue plan: what the stopped run had taken into this step (`own`: its tickets) for HITL tickets, still in progress or finished with its PR to land. */
export function takenInAgain(state: Pick<AutoLoop, 'takenIn'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, own: readonly string[]): string[] {
  return Object.keys(state.takenIn)
    .filter((k) => !own.includes(k) && state.takenIn[k]!.some((r) => own.includes(r)) && takenInForHitl(state, k, world.tickets))
    .filter((k) => prOwed(world, k) || world.tickets.find((t) => t.key === k)?.status === 'in_progress')
    .sort(byKey)
}

/** The pause's sentence: each ticket of the step, the ticket it waits behind, and why the run can't start that one. */
export function blockedOutsideDetail(held: readonly OutsideHold[]): string {
  const by = [...new Set(held.map((h) => h.by))].sort(byKey)
  const lines = by.map((b) => {
    const waits = [...new Set(held.filter((h) => h.by === b).map((h) => h.ticket))].sort(byKey)
    const why = held.find((h) => h.by === b)!.why === 'paused' ? 'which is paused by hand' : "which this run can't start (another project's ticket, or not this side's)"
    return `${waits.join(', ')} ${waits.length === 1 ? 'waits' : 'wait'} behind ${b}, ${why}`
  })
  // A paused one only has to be unpaused: the step then takes it in, or it is another step's again.
  const unpause = by.filter((b) => held.find((h) => h.by === b)!.why === 'paused')
  const ways = [
    unpause.length ? `${unpause.join(', ')} ${unpause.length === 1 ? 'is' : 'are'} unpaused or finished` : '',
    by.length > unpause.length ? `${by.filter((b) => !unpause.includes(b)).join(', ')} ${by.length - unpause.length === 1 ? 'is' : 'are'} finished` : '',
  ].filter(Boolean)
  return `the step can start nothing: ${lines.join('; ')} — Retry step goes on once ${ways.join(' and ')}`
}

/**
 * In a run plan's implement step: the open PRs of finished taken-in tickets
 * that a ticket of the step still waits for (`waiting`: its unlanded ones,
 * unlandedInStep) — what the step's own merge sweep lands now (landTakenIn).
 * One taken in for a HITL ticket lands whatever that ticket does meanwhile:
 * nobody of the run waits for it, and no later step has to hold a merge.
 */
export function takenInToLand(state: Pick<AutoLoop, 'tickets' | 'takenIn'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, waiting: readonly string[]): string[] {
  const forHitl = state.tickets.filter((k) => state.takenIn[k]?.some((r) => world.tickets.find((t) => t.key === r)?.hitl) && prOwed(world, k))
  const owed = new Set([...forHitl, ...waiting.flatMap((k) => blockersToLand(world, k).filter((b) => landsInStep(state, k, b)))])
  return world.prs.filter((p) => owed.has(p.ticketKey) && sweepable(p, world.tickets)).map((p) => p.key).sort(byKey)
}

/** A finished ticket whose own PR is still to land. */
export function prOwed(world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): boolean {
  return finished(world.tickets.find((t) => t.key === key)) && world.prs.some((p) => p.ticketKey === key && !landed(p))
}

/**
 * The finished tickets this one is directly blocked by whose PRs are still to
 * land. A ticket reads unblocked once its blockers are done, but its branch is
 * cut from the integration branch, which does not hold their code yet: a run
 * lands these first (setAsideOf, straysToLand, lastStretch).
 */
export function blockersToLand(world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): string[] {
  const t = world.tickets.find((x) => x.key === key)
  return [...new Set(t?.blockedBy ?? [])].filter((b) => prOwed(world, b)).sort(byKey)
}

/**
 * In a run plan's implement step, what a ticket can't start before
 * (blockersToLand): it is neither dispatched nor claimable until those PRs
 * land. The step lands some itself, for a ticket it took in (landsInStep): a
 * ticket waiting only for those starts within the step once they have landed
 * (waitsForStepLanding); behind any other it is set aside as the step ends
 * (setAsideOf). [] in any other phase.
 */
export function unlandedInStep(state: Pick<AutoLoop, 'plan' | 'phase'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): string[] {
  return state.plan && state.phase === 'implementing' ? blockersToLand(world, key) : []
}

/**
 * In a run plan's implement step: does `key` wait only for PRs the step lands
 * itself (landsInStep)? Then it is not held for a later step — an
 * orchestrator's claim of it is told to wait, and its queue lists it as
 * waiting.
 */
export function waitsForStepLanding(state: Pick<AutoLoop, 'plan' | 'phase' | 'takenIn'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): boolean {
  const unlanded = unlandedInStep(state, world, key)
  return unlanded.length > 0 && unlanded.every((b) => landsInStep(state, key, b))
}

/**
 * In a run plan's implement step, what an orchestrator's ticket nobody has
 * claimed waits behind because of the human: what it is set aside behind
 * (`aside`, setAsideOf's answer for the step), else the open HITL tickets that
 * hold it (holdersOf) — it waits behind something else too, so the step does
 * not set it aside. No orchestrator is started or watched for it. [] in any
 * other phase.
 */
export function heldInStep(state: Pick<AutoLoop, 'plan' | 'phase' | 'dispatched'>, world: Pick<AutoWorld, 'tickets'>, aside: AsideRecord, key: string): string[] {
  if (!state.plan || state.phase !== 'implementing' || state.dispatched[key]) return []
  return aside[key] ?? holdersOf(key, world.tickets)
}

/** Why a step was skipped with its tickets set aside — it names the HITL ticket. */
export function setAsideReason(aside: AsideRecord, tickets: readonly AutoWorldTicket[]): string {
  const keys = Object.keys(aside).sort(byKey)
  const work = keys.filter((k) => aside[k]!.length)
  const own = keys.filter((k) => !aside[k]!.length)
  // Only the human's own tickets, each holding work elsewhere.
  if (!work.length) return `${own.join(', ')} (HITL) ${own.length === 1 ? 'holds' : 'hold'} work that waits for you — set aside; the run waits for ${own.length === 1 ? 'it' : 'them'} after its last step`
  const behind = [...new Set(work.flatMap((k) => aside[k]!))].sort(byKey)
  // Finished: only its PR is still to land.
  const unlanded = behind.filter((k) => finished(tickets.find((t) => t.key === k)))
  const hitl = behind.filter((k) => !unlanded.includes(k) && tickets.find((t) => t.key === k)?.hitl)
  // With the answer already in, what it waits behind is the work set aside before it.
  const earlier = behind.filter((k) => !hitl.includes(k) && !unlanded.includes(k) && !work.includes(k))
  const beside = own.filter((k) => !behind.includes(k))
  const waits = [hitl.length ? `behind ${hitl.join(', ')} (HITL)` : '', earlier.length ? `behind ${earlier.join(', ')}, set aside before ${work.length === 1 ? 'it' : 'them'}` : '', unlanded.length ? `for the pull request of ${unlanded.join(', ')} to land` : ''].filter(Boolean).join(' and ')
  return `${work.join(', ')} ${work.length === 1 ? 'waits' : 'wait'} ${waits}${beside.length ? `, beside ${beside.join(', ')} (HITL)` : ''} — set aside; the run takes ${work.length === 1 ? 'it' : 'them'} up after its last step`
}

/**
 * Between a plan's steps: the AFK work that waits behind an open HITL ticket
 * (holdersOf), not yet set aside and in no step still to come — a ticket the
 * plan left out, one filed before the run or during it, a finished step's
 * carryover. Set aside as soon as it is seen, so the run takes it up after
 * its last step whenever the answer comes — also when it waits behind a ticket
 * the run can't start as well (blockedElsewhere): no step will pause over it,
 * so with the answer in early nothing else would name that one before the run
 * ends. So is work filed while a step ran whose answer came before that step
 * ended, and that something else still blocks (answeredHolders): no look
 * between steps saw it held. A ticket of a step still to come is that step's to set aside: an early
 * answer lets it run there instead — unless that step is too late for a ticket
 * it blocks (comesTooLate). That one
 * is recorded as well: an early answer still lets it run in its step, and the
 * ticket it blocks is set aside behind it (setAsideOf) instead of standing at
 * a step that can never start it.
 * Recorded too as the run is turned off and as Continue plan is pressed
 * (setAutoMode), before the first tick: an answer that comes in between must
 * not leave it to nobody.
 */
export function heldWork(state: Pick<AutoLoop, 'plan' | 'cursor' | 'aside' | 'runStartedAt'>, world: Pick<AutoWorld, 'tickets'>): AsideRecord {
  const upcoming = state.plan ? ticketSteps(state.plan, state.cursor) : new Map<string, number>()
  const out: AsideRecord = {}
  for (const t of world.tickets) {
    const late = upcoming.has(t.key) && comesTooLate(t.key, state.plan!, upcoming, world.tickets)
    if (t.key in state.aside || (upcoming.has(t.key) && !late)) continue
    // The HITL ticket itself, its step too late: recorded, so what it blocks is set aside behind it even if it is handed to agents after all.
    if (late && hitlHoldsRun(t.key, world.tickets) && !blockedElsewhere(t, world.tickets)) out[t.key] = []
    // In no step still to come: whatever else it waits behind too, which the last stretch names (otherHolds).
    const openHolders = heldBehind(t, world.tickets, !upcoming.has(t.key))
    const holders = openHolders.length ? openHolders : answeredHolders(t, world.tickets, state.runStartedAt)
    if (holders.length) out[t.key] = holders.sort(byKey)
  }
  return out
}

/**
 * Does a step still to come run this ticket too late for an open ticket it
 * blocks — in the same step or a later one, or with no merge between? The
 * order planProblems refuses, which a blocker added while the run was on can
 * still make. `upcoming`: ticket → its step, of the steps still to come.
 */
function comesTooLate(key: string, plan: RunPlan, upcoming: ReadonlyMap<string, number>, tickets: AutoWorld['tickets']): boolean {
  const own = upcoming.get(key)!
  return tickets.some((t) => {
    const at = upcoming.get(t.key)
    return at !== undefined && !finished(t) && !!t.blockedBy?.includes(key) && (own >= at || !mergeBetween(plan, own, at))
  })
}

/** The open HITL tickets an AFK ticket nobody is working waits behind, when their answer alone would free it (or, `beside`, whatever else it waits behind) — [] when none does. */
function heldBehind(t: HoldTicket, tickets: readonly HoldTicket[], beside = false): string[] {
  return t.hitl || t.paused || t.status !== 'todo' || (!beside && blockedElsewhere(t, tickets)) ? [] : holdersOf(t.key, tickets)
}

/**
 * The HITL tickets, answered since the run started, that held this AFK ticket
 * while something else still blocks it — [] for any other. A step can see both
 * the hold and its answer come and go; what is left of it is the finished
 * ticket in the chain of what this one is blocked by, finished after this one
 * was filed. One answered before that never held it, and work no HITL ticket
 * held is not the run's to wait for (DOC-415, Decision 1). With nothing in
 * front of it any more it is a stray (strayTickets).
 */
export function answeredHolders(t: AutoWorldTicket, tickets: readonly AutoWorldTicket[], runStartedAt: string): string[] {
  if (t.hitl || t.paused || t.status !== 'todo' || !t.blockers.length) return []
  const since = Math.max(Date.parse(runStartedAt), Date.parse(t.createdAt ?? ''))
  const answered: string[] = []
  // Blockers and theirs: each still open, or finished while this one waited.
  const chain = [...(t.blockedBy ?? [])]
  for (let i = 0; i < chain.length; i++) {
    const b = tickets.find((x) => x.key === chain[i])
    if (!b || (finished(b) && !(Date.parse(b.completedAt ?? '') >= since))) continue
    if (finished(b) && b.hitl && !b.paused) answered.push(b.key)
    chain.push(...(b.blockedBy ?? []).filter((k) => !chain.includes(k)))
  }
  return answered
}

/**
 * The open tickets a plan run holds, by key — what it set aside (`aside`; the
 * stopped run's, for Continue plan), and what waits for the operator now,
 * though the run has not recorded it: the AFK work behind an open HITL ticket whose answer alone would free it,
 * and the HITL ticket itself. (heldWork records more: work in no step still to come, whatever else it waits behind.)
 * A ticket one of them blocks is set aside when its step comes (setAsideOf),
 * so the plan's check takes them as blockers no step has to run, or run in
 * time (planProblems' `held`). Unlike setAsideOf it leaves out a HITL ticket the
 * answer alone would not clear (blockedElsewhere): what it blocks would hold
 * its step. `tickets`: the project's own.
 */
export function heldAtResume(aside: AsideRecord, tickets: readonly HoldTicket[]): string[] {
  return tickets
    .filter((t) => !finished(t) && (t.key in aside || heldBehind(t, tickets).length > 0 || (hitlHoldsRun(t.key, tickets) && !blockedElsewhere(t, tickets))))
    .map((t) => t.key)
}

/** The set-aside tickets still open, in key order. */
export function asideLeft(state: Pick<AutoLoop, 'aside'>, world: Pick<AutoWorld, 'tickets'>): string[] {
  return Object.keys(state.aside)
    .filter((k) => !finished(world.tickets.find((t) => t.key === k)))
    .sort(byKey)
}
