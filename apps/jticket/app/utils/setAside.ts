// What a run plan has set aside, for the pages (DOC-420, Decision 1): the
// strip, the Run setup tab and the Running card all say it with these words.
// The engine decides what is set aside (setAsideOf and heldWork, asideRules.ts;
// lastStretch, autoLoop.ts) and keeps it on `auto.aside`; past the last step its
// pause and its wait are worded here too (asideWaits). This file reads that, and
// asks the one rule (hitlHold.ts) which HITL tickets hold work right now, and
// what else the work whose answer is in still waits behind (otherHolds).
//
// Pure: no Nuxt, no I/O — tests/setAside.test.ts.
import { type AutoLoop, type PlanResume } from './autoLoop'
import { byTicketKey, isTicketFinished } from './ticketState'
import { behindHolders, hitlHoldsRun, holdersNow, holdersOf, otherHolds, type HeldBy, type HoldTicket } from './hitlHold'
import { ticketSteps, type RunPlan } from './runPlan'

export interface AsideView {
  /** The HITL tickets that hold AFK work and can be worked now (holdersNow), each with the AFK tickets that wait behind it — in key order. */
  holders: Array<{ key: string; behind: string[] }>
  /** The open AFK tickets that wait behind a HITL ticket, one that can't be worked yet too — of a stopped run, only those it set aside. */
  held: string[]
  /** The set-aside tickets still open that the run takes up after its last step — not one its own step will run (runsInItsStep). */
  left: string[]
  /** The round the run is in now (takeUp): the tickets it took up again — set-aside work, or an answered ticket whose PR lands first. */
  running: string[]
  /**
   * Past its last step: `waiting` on the holders, `running` a round of set-aside work, else between the two (`next`);
   * `steps` while the plan still has a step to go; `stopped` — the run is off, and Continue plan would finish this work.
   */
  state: 'steps' | 'waiting' | 'running' | 'next' | 'stopped'
  /** What waits behind which HITL ticket, and what the run does once it can be answered: a sentence, or a few. */
  text: string
}

const list = (keys: readonly string[]) => keys.join(', ')
const s = (n: number, one: string, many: string) => (n === 1 ? one : many)
const it = (n: number) => s(n, 'it', 'them')

/** The set-aside tickets still open, in key order. */
function stillOpen(aside: Record<string, string[]>, tickets: readonly HoldTicket[]): string[] {
  return Object.keys(aside)
    .filter((k) => !isTicketFinished(tickets.find((t) => t.key === k)))
    .sort(byTicketKey)
}

/** What each view says in its own words: about the work that waits on `holders`, the work whose answer is in, the work paused by hand, and the work that waits for something else to finish. */
interface AsideWords {
  /** The round the run is in now: said first, and instead of what was freed — the round is that work. */
  round?: string
  waits: (holders: number, behind: number) => string
  freed: (n: number) => string
  paused: (n: number) => string
  after: (n: number) => string
  /** Who waits for work already in progress. */
  who: string
}

/** One thing the set-aside work waits for, said. `human`: only the operator can clear it, so a run past its last step pauses over it. */
export interface AsideWait {
  text: string
  human: boolean
}

/** Who holds what, and the sentences that say it — the same for a run that is on and a stopped one. `ours` narrows the held work to what is the run's. */
function readHolds(left: readonly string[], tickets: readonly HoldTicket[], words: AsideWords, ours: (key: string) => boolean = () => true) {
  const holders = holdersNow(tickets)
    .map((key) => ({ key, behind: behindHolders([key], tickets).filter(ours) }))
    .filter((h) => h.behind.length)
  const behind = [...new Set(holders.flatMap((h) => h.behind))].sort(byTicketKey)
  const held = behindHolders(tickets.filter((t) => hitlHoldsRun(t.key, tickets)).map((t) => t.key), tickets).filter(ours)
  // Behind only HITL tickets that other open work still blocks: nobody can work those yet.
  const later = held.filter((k) => !behind.includes(k))
  // The work no open HITL ticket holds any more: its answer is in. What still waits behind something else is said for that, as the engine does (lastStretch).
  const answered = left.filter((k) => !held.includes(k) && !tickets.find((t) => t.key === k)!.hitl)
  const other = otherHolds(answered, tickets)
  const freed = other.free
  const paused = left.filter((k) => tickets.find((t) => t.key === k)!.paused)

  const sentences: AsideWait[] = []
  const say = (text: string, human = false) => void sentences.push({ text, human })
  if (words.round) say(words.round)
  if (holders.length) say(`${list(behind)} ${s(behind.length, 'waits', 'wait')} behind ${list(holders.map((h) => h.key))} (HITL): ${words.waits(holders.length, behind.length)}`, true)
  if (later.length) {
    const notYet = [...new Set(later.flatMap((k) => holdersOf(k, tickets)))].sort(byTicketKey)
    const openFirst = [...new Set(notYet.flatMap((k) => tickets.find((t) => t.key === k)!.blockers))].filter((k) => !notYet.includes(k)).sort(byTicketKey)
    const byHand = openFirst.filter((k) => tickets.find((t) => t.key === k)?.paused)
    const others = openFirst.filter((k) => !byHand.includes(k))
    // Theirs to clear when what is in front of that HITL ticket is paused, or never the run's to start; in work, it finishes by itself.
    const blocked = otherHolds(later, tickets)
    const why = [others.length ? `${list(others)} ${s(others.length, 'is', 'are')} still open` : '', byHand.length ? `${list(byHand)} ${s(byHand.length, 'is', 'are')} paused by hand` : ''].filter(Boolean).join(', and ')
    say(`${list(later)} ${s(later.length, 'waits', 'wait')} behind ${list(notYet)} (HITL), which can't be worked yet${why ? `: ${why}` : ''}`, blocked.paused.keys.length + blocked.elsewhere.keys.length + blocked.stuck.length > 0)
  }
  if (!words.round && freed.length) say(`${list(freed)} ${s(freed.length, 'was', 'were')} set aside, and the answer is in: ${words.freed(freed.length)}`)
  const wasSetAside = (keys: readonly string[]) => `${list(keys)} ${s(keys.length, 'was', 'were')} set aside, and`
  const behindOther = (h: HeldBy) => `${wasSetAside(h.keys)} ${s(h.keys.length, 'waits', 'wait')} behind ${list(h.by)}`
  // Unpause is a paused ticket's way on; anything else has to finish first.
  if (paused.length) say(`${wasSetAside(paused)} ${s(paused.length, 'is', 'are')} paused by hand: ${words.paused(paused.length)}`, true)
  if (other.paused.keys.length) say(`${behindOther(other.paused)}, paused by hand: unpause ${it(other.paused.by.length)} first`, true)
  if (other.elsewhere.keys.length) say(`${behindOther(other.elsewhere)}, which the run can't start: ${words.after(other.elsewhere.keys.length)}`, true)
  // In a round, what is in progress is the round's own work.
  if (!words.round && other.working.keys.length) say(`${behindOther(other.working)}, in progress or claimed: ${words.after(other.working.keys.length)}`)
  if (!words.round && other.taken.length) say(`${wasSetAside(other.taken)} ${s(other.taken.length, 'is', 'are')} being worked already: ${words.who} waits for ${it(other.taken.length)}`)
  if (other.stuck.length) say(`${wasSetAside(other.stuck)} can't be started: change what blocks ${it(other.stuck.length)}`, true)
  if (!sentences.length && left.length) {
    say(`${list(left)} (HITL) ${s(left.length, 'was', 'were')} set aside, and no work waits behind ${it(left.length)}: the run ends without ${it(left.length)}`)
  }
  return { holders, held, sentences }
}

/**
 * Recorded as set aside only because its step comes too late for a ticket it
 * blocks (heldWork), and with its answer in: that step runs it, so it is not
 * work for after the last one. A ticket still behind a HITL ticket, or behind
 * other set-aside work, is.
 */
function runsInItsStep(key: string, at: { plan: RunPlan; cursor: number; aside: Record<string, string[]> }, tickets: readonly HoldTicket[]): boolean {
  const t = tickets.find((x) => x.key === key)
  return !!t && !t.hitl && ticketSteps(at.plan, at.cursor).has(key) && !t.blockers.some((b) => b in at.aside || hitlHoldsRun(b, tickets))
}

/** What a run that is on says of its set-aside work, by where it is. */
function runWords(state: Exclude<AsideView['state'], 'stopped'>): AsideWords {
  return {
    waits: (n, behind) =>
      state === 'steps'
        ? `the run does everything else first, and waits for ${it(n)} after its last step`
        : state === 'running'
          ? `the run waits for ${it(n)} once this round is merged`
          : `work ${it(n)} and the run takes ${it(behind)} up`,
    freed: (n) => `the run takes ${it(n)} up ${state === 'steps' ? 'after its last step' : 'next'}`,
    paused: (n) => `unpause ${it(n)} and the run takes ${it(n)} up${state === 'steps' ? ' after its last step' : ''}`,
    after: (n) => `the run takes ${it(n)} up once that is finished${state === 'steps' ? ', after its last step' : ''}`,
    who: 'the run',
  }
}

/**
 * Past the last step with nothing to start: what the set-aside tickets still
 * open (`left`) wait for, as the pages say it — what the engine's pause names
 * and its wait notes (lastStretch, autoLoop.ts).
 */
export function asideWaits(left: readonly string[], tickets: readonly HoldTicket[]): AsideWait[] {
  return readHolds(left, tickets, runWords('waiting')).sentences
}

/**
 * A plan run's set-aside work, or null when it has none: nothing set aside
 * that is still open, and no HITL ticket holding work the run would wait for.
 * A stopped run that set work aside reads as `stopped` — what Continue plan
 * would finish (its resume point keeps the record). `tickets` are the
 * project's, as the rule reads them (holdTickets).
 */
export function asideView(auto: AutoLoop | null | undefined, tickets: readonly HoldTicket[]): AsideView | null {
  if (!auto) return null
  if (!auto.enabled) return auto.resume ? stoppedView(auto.resume, tickets) : null
  const plan = auto.plan
  if (!plan) return null
  const past = auto.cursor >= plan.steps.length
  const running = past && auto.strayRound ? auto.fixTickets.filter((k) => auto.takenUp.includes(k)).sort(byTicketKey) : []
  const state: Exclude<AsideView['state'], 'stopped'> = !past ? 'steps' : running.length ? 'running' : auto.paused?.reason === 'waiting-human' ? 'waiting' : 'next'

  const left = stillOpen(auto.aside, tickets).filter((k) => !runsInItsStep(k, { plan, cursor: auto.cursor, aside: auto.aside }, tickets))
  const { holders, held, sentences } = readHolds(left, tickets, {
    ...(running.length ? { round: `After the last step: a round of its own over ${list(running)}, taken up again — run, then merged` } : {}),
    ...runWords(state),
  })
  if (!left.length && !held.length) return null
  return { holders, held, left, running, state, text: `${sentences.map((w) => w.text).join('. ')}.` }
}

/** A stopped run's set-aside tickets still open, and what Continue plan would do about them. */
function stoppedView(resume: PlanResume, tickets: readonly HoldTicket[]): AsideView | null {
  const left = stillOpen(resume.aside, tickets).filter((k) => !runsInItsStep(k, resume, tickets))
  if (!left.length) return null
  const words: AsideWords = {
    waits: () => 'Continue plan waits for the answer after the last step, then runs what it freed',
    freed: (n) => `Continue plan takes ${it(n)} up after the last step`,
    paused: (n) => `unpause ${it(n)} and Continue plan takes ${it(n)} up after the last step`,
    after: (n) => `Continue plan takes ${it(n)} up once that is finished, after the last step`,
    who: 'Continue plan',
  }
  // Only what holds this run's own set-aside work: the run is off, so nothing else is its to wait for.
  const { holders, held, sentences } = readHolds(left, tickets, words, (k) => left.includes(k))
  return { holders, held, left, running: [], state: 'stopped', text: `${sentences.map((w) => w.text).join('. ')}.` }
}

/** A run plan past its last step, nothing in flight: what it is doing, for the strip and the Running card. */
export function pastLastStepText(aside: AsideView | null): string {
  return aside ? 'Every step is done — finishing what was set aside, then the final review and the push.' : 'Every step is done — finishing up: the final review and the push.'
}
