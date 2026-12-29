// What a run plan has set aside, for the pages (DOC-420, Decision 1): the
// strip, the Run setup tab and the Running card all say it with these words.
// The engine decides what is set aside (setAsideOf, heldWork, lastStretch in
// autoLoop.ts) and keeps it on `auto.aside`; this file only reads that, and
// asks the one rule (hitlHold.ts) which HITL tickets hold work right now.
//
// Pure: no Nuxt, no I/O — tests/setAside.test.ts.
import { byTicketKey, isTicketFinished, type AutoLoop, type PlanResume } from './autoLoop'
import { behindHolders, hitlHoldsRun, holdersNow, holdersOf, type HoldTicket } from './hitlHold'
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

/** What each view says in its own words: about the work that waits on `holders`, the work whose answer is in, and the work paused by hand. */
interface AsideWords {
  /** The round the run is in now: said first, and instead of what was freed — the round is that work. */
  round?: string
  waits: (holders: number, behind: number) => string
  freed: (n: number) => string
  paused: (n: number) => string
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
  // The work no open HITL ticket holds any more: its answer is in.
  const freed = left.filter((k) => !held.includes(k) && !tickets.find((t) => t.key === k)!.hitl)

  const sentences: string[] = words.round ? [words.round] : []
  if (holders.length) sentences.push(`${list(behind)} ${s(behind.length, 'waits', 'wait')} behind ${list(holders.map((h) => h.key))} (HITL): ${words.waits(holders.length, behind.length)}`)
  if (later.length) {
    const notYet = [...new Set(later.flatMap((k) => holdersOf(k, tickets)))].sort(byTicketKey)
    const openFirst = [...new Set(notYet.flatMap((k) => tickets.find((t) => t.key === k)!.blockers))].filter((k) => !notYet.includes(k)).sort(byTicketKey)
    sentences.push(`${list(later)} ${s(later.length, 'waits', 'wait')} behind ${list(notYet)} (HITL), which can't be worked yet${openFirst.length ? `: ${list(openFirst)} ${s(openFirst.length, 'is', 'are')} still open` : ''}`)
  }
  if (!words.round && freed.length) sentences.push(`${list(freed)} ${s(freed.length, 'was', 'were')} set aside, and the answer is in: ${words.freed(freed.length)}`)
  if (!sentences.length && left.length) {
    // Nothing waits behind a HITL ticket any more: Unpause is a paused one's way on, and the run waits for nothing else (lastStretch).
    const paused = left.filter((k) => tickets.find((t) => t.key === k)!.paused)
    sentences.push(
      paused.length
        ? `${list(paused)} ${s(paused.length, 'was', 'were')} set aside, and ${s(paused.length, 'is', 'are')} paused by hand: ${words.paused(paused.length)}`
        : `${list(left)} (HITL) ${s(left.length, 'was', 'were')} set aside, and no work waits behind ${it(left.length)}: the run ends without ${it(left.length)}`,
    )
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
  const state: AsideView['state'] = !past ? 'steps' : running.length ? 'running' : auto.paused?.reason === 'waiting-human' ? 'waiting' : 'next'

  const left = stillOpen(auto.aside, tickets).filter((k) => !runsInItsStep(k, { plan, cursor: auto.cursor, aside: auto.aside }, tickets))
  const { holders, held, sentences } = readHolds(left, tickets, {
    ...(running.length ? { round: `After the last step: a round of its own over ${list(running)}, taken up again — run, then merged` } : {}),
    waits: (n, behind) =>
      state === 'steps'
        ? `the run does everything else first, and waits for ${it(n)} after its last step`
        : state === 'running'
          ? `the run waits for ${it(n)} once this round is merged`
          : `work ${it(n)} and the run takes ${it(behind)} up`,
    freed: (n) => `the run takes ${it(n)} up ${state === 'steps' ? 'after its last step' : 'next'}`,
    paused: (n) => `unpause ${it(n)} and the run takes ${it(n)} up${state === 'steps' ? ' after its last step' : ''}`,
  })
  if (!left.length && !held.length) return null
  return { holders, held, left, running, state, text: `${sentences.join('. ')}.` }
}

/** A stopped run's set-aside tickets still open, and what Continue plan would do about them. */
function stoppedView(resume: PlanResume, tickets: readonly HoldTicket[]): AsideView | null {
  const left = stillOpen(resume.aside, tickets).filter((k) => !runsInItsStep(k, resume, tickets))
  if (!left.length) return null
  const words: AsideWords = {
    waits: () => 'Continue plan waits for the answer after the last step, then runs what it freed',
    freed: (n) => `Continue plan takes ${it(n)} up after the last step`,
    paused: (n) => `unpause ${it(n)} and Continue plan takes ${it(n)} up after the last step`,
  }
  // Only what holds this run's own set-aside work: the run is off, so nothing else is its to wait for.
  const { holders, held, sentences } = readHolds(left, tickets, words, (k) => left.includes(k))
  return { holders, held, left, running: [], state: 'stopped', text: `${sentences.join('. ')}.` }
}

/** A run plan past its last step, nothing in flight: what it is doing, for the strip and the Running card. */
export function pastLastStepText(aside: AsideView | null): string {
  return aside ? 'Every step is done — finishing what was set aside, then the final review and the push.' : 'Every step is done — finishing up: the final review and the push.'
}
