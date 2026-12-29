// What a run plan has set aside, for the pages (DOC-420, Decision 1): the
// strip, the Run setup tab and the Running card all say it with these words.
// The engine decides what is set aside (setAsideOf, heldWork, lastStretch in
// autoLoop.ts) and keeps it on `auto.aside`; this file only reads that, and
// asks the one rule (hitlHold.ts) which HITL tickets hold work right now.
//
// Pure: no Nuxt, no I/O — tests/setAside.test.ts.
import { byTicketKey, type AutoLoop } from './autoLoop'
import { hitlHoldsRun, ticketsBehind, type HoldTicket } from './hitlHold'

export interface AsideView {
  /** The open HITL tickets that hold AFK work, each with the AFK tickets that wait behind it — in key order. */
  holders: Array<{ key: string; behind: string[] }>
  /** The set-aside tickets still open: the run takes them up after its last step. */
  left: string[]
  /** The round the run is in now (takeUp): the tickets it took up again — set-aside work, or an answered ticket whose PR lands first. */
  running: string[]
  /**
   * Past its last step: `waiting` on the holders, `running` a round of set-aside work, else between the two (`next`);
   * `steps` while the plan still has a step to go; `stopped` — the run is off, and Continue plan would finish this work.
   */
  state: 'steps' | 'waiting' | 'running' | 'next' | 'stopped'
  /** One sentence naming the HITL tickets and what waits behind them. */
  text: string
}

const list = (keys: readonly string[]) => keys.join(', ')
const s = (n: number, one: string, many: string) => (n === 1 ? one : many)

/**
 * A plan run's set-aside work, or null when it has none: nothing set aside
 * that is still open, and no HITL ticket holding work the run would wait for.
 * A stopped run that set work aside reads as `stopped` — what Continue plan
 * would finish (its resume point keeps the record). `tickets` are the
 * project's, as the rule reads them (holdTickets).
 */
export function asideView(auto: AutoLoop | null | undefined, tickets: readonly HoldTicket[]): AsideView | null {
  if (!auto) return null
  if (!auto.enabled) return auto.resume && Object.keys(auto.resume.aside).length ? stoppedView(auto.resume.aside, tickets) : null
  if (!auto.plan) return null
  const byKey = new Map(tickets.map((t) => [t.key, t]))
  const open = (k: string) => {
    const t = byKey.get(k)
    return !!t && t.status !== 'done' && t.status !== 'merged'
  }
  const left = Object.keys(auto.aside).filter(open).sort(byTicketKey)
  const holders = tickets
    .filter((t) => hitlHoldsRun(t.key, tickets))
    .map((t) => ({ key: t.key, behind: ticketsBehind(t.key, tickets).filter((b) => !b.hitl).map((b) => b.key).sort(byTicketKey) }))
    .sort((a, b) => byTicketKey(a.key, b.key))
  if (!left.length && !holders.length) return null

  const past = auto.cursor >= auto.plan.steps.length
  const running = past && auto.strayRound ? auto.fixTickets.filter((k) => auto.takenUp.includes(k)).sort(byTicketKey) : []
  const state: AsideView['state'] = !past ? 'steps' : running.length ? 'running' : auto.paused?.reason === 'waiting-human' ? 'waiting' : 'next'

  const behind = [...new Set(holders.flatMap((h) => h.behind))].sort(byTicketKey)
  const names = list(holders.map((h) => h.key))
  // The work no open HITL ticket holds any more: its answer is in.
  const freed = left.filter((k) => !behind.includes(k) && !byKey.get(k)!.hitl)
  const sentences: string[] = []
  if (running.length) sentences.push(`After the last step: a round of its own over ${list(running)}, taken up again — run, then merged`)
  if (holders.length) {
    const then =
      state === 'steps'
        ? `the run does everything else first, and waits for ${s(holders.length, 'it', 'them')} after its last step`
        : state === 'running'
          ? `the run waits for ${s(holders.length, 'it', 'them')} once this round is merged`
          : `work ${s(holders.length, 'it', 'them')} and the run takes ${s(behind.length, 'it', 'them')} up`
    sentences.push(`${list(behind)} ${s(behind.length, 'waits', 'wait')} behind ${names} (HITL): ${then}`)
  }
  if (!running.length && freed.length) {
    sentences.push(`${list(freed)} ${s(freed.length, 'was', 'were')} set aside, and the answer is in: the run takes ${s(freed.length, 'it', 'them')} up ${state === 'steps' ? 'after its last step' : 'next'}`)
  }
  return { holders, left, running, state, text: `${sentences.join('. ')}.` }
}

/** A stopped run's set-aside tickets still open, and what Continue plan would do about them. */
function stoppedView(aside: Record<string, string[]>, tickets: readonly HoldTicket[]): AsideView | null {
  const byKey = new Map(tickets.map((t) => [t.key, t]))
  const left = Object.keys(aside)
    .filter((k) => byKey.has(k) && byKey.get(k)!.status !== 'done' && byKey.get(k)!.status !== 'merged')
    .sort(byTicketKey)
  if (!left.length) return null
  // Only the HITL tickets that hold this run's own set-aside work: the run is off, so nothing else is its to wait for.
  const holders = tickets
    .filter((t) => hitlHoldsRun(t.key, tickets))
    .map((t) => ({ key: t.key, behind: ticketsBehind(t.key, tickets).filter((b) => !b.hitl && left.includes(b.key)).map((b) => b.key).sort(byTicketKey) }))
    .filter((h) => h.behind.length)
    .sort((a, b) => byTicketKey(a.key, b.key))
  const behind = [...new Set(holders.flatMap((h) => h.behind))].sort(byTicketKey)
  const freed = left.filter((k) => !behind.includes(k) && !byKey.get(k)!.hitl)
  const sentences: string[] = []
  if (holders.length) sentences.push(`${list(behind)} ${s(behind.length, 'waits', 'wait')} behind ${list(holders.map((h) => h.key))} (HITL): Continue plan waits for the answer after the last step, then runs what it freed`)
  if (freed.length) sentences.push(`${list(freed)} ${s(freed.length, 'was', 'were')} set aside, and the answer is in: Continue plan takes ${s(freed.length, 'it', 'them')} up after the last step`)
  if (!sentences.length) sentences.push(`${list(left)} ${s(left.length, 'was', 'were')} set aside: Continue plan waits for ${s(left.length, 'it', 'them')} after the last step`)
  return { holders, left, running: [], state: 'stopped', text: `${sentences.join('. ')}.` }
}

/** A run plan past its last step, nothing in flight: what it is doing, for the strip and the Running card. */
export function pastLastStepText(aside: AsideView | null): string {
  return aside ? 'Every step is done — finishing what was set aside, then the final review and the push.' : 'Every step is done — finishing up: the final review and the push.'
}
