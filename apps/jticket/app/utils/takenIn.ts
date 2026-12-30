// What a run plan's step took in, as the pages say it (DOC-415, Decision 6).
// A step whose ticket waits behind an open AFK ticket of the project outside
// the step adds that ticket to itself and runs it (outsideBlockers,
// autoLoop.ts); its pull request lands inside the step before the ticket it
// blocks starts. The strip marks those tickets and says so in one sentence;
// the Run setup tab draws them in the step (runSetupView.ts).
//
// Pure: no Nuxt, no I/O — tests/takeIn.test.ts.
import { byTicketKey, type AutoLoop } from './autoLoop'

export interface TakenInView {
  /** The tickets the step in progress took in, in key order. */
  tickets: string[]
  /** ticket → the step's tickets that wait behind it. */
  blocks: Record<string, string[]>
  /** The step's merge sweep is landing their pull requests now (landTakenIn), or fixing the tip it left red. */
  landing: boolean
  /** One sentence for the strip. */
  text: string
}

const list = (keys: readonly string[]) => keys.join(', ')

/**
 * The step in progress and what it took in — null when the run is off, walks
 * no plan, or the step took nothing in.
 */
export function takenInView(auto: AutoLoop | null | undefined): TakenInView | null {
  if (!auto?.enabled || !auto.plan) return null
  const tickets = auto.tickets.filter((k) => k in auto.takenIn).sort(byTicketKey)
  if (!tickets.length) return null
  const blocks = Object.fromEntries(tickets.map((k) => [k, auto.takenIn[k] ?? []]))
  const blocked = [...new Set(tickets.flatMap((k) => blocks[k]!))].sort(byTicketKey)
  const they = blocked.length === 1 ? 'it starts' : 'they start'
  const behind = `${list(blocked)} ${blocked.length === 1 ? 'waits' : 'wait'} behind ${tickets.length === 1 ? 'it' : 'them'}`
  const text = auto.landing
    ? `Taken into this step: ${list(tickets)}. A merge sweep is landing ${tickets.length === 1 ? 'its pull request' : 'their pull requests'} (a light check) before ${list(blocked)} ${blocked.length === 1 ? 'starts' : 'start'}.`
    : `Taken into this step: ${list(tickets)} — not in the plan, but ${behind}. ${tickets.length === 1 ? 'Its pull request lands' : 'Their pull requests land'} before ${they}.`
  return { tickets, blocks, landing: auto.landing, text }
}
