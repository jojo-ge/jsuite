// The slots a graph's run keeps (graph.run.slots): one, chosen by the operator
// in the Run graph modal and kept from the first build to the last — and others
// beside it, only while that many builds have work to do side by side (at most
// GRAPH_BUILDS_MAX in all).
//
//  - A build takes the slot of the build before it when that one is not in
//    use, else whichever of the run's slots is.
//  - Picked while a build is running, a slot is the one the run goes on in: the
//    next build starts there, and the slot in use is kept beside it only until
//    that build is out of it (repickSlot, movingOut). A fork's second build
//    then claims a second slot like any other.
//  - With several builds ready at once, each after the first claims another
//    slot, when the operator allowed it; one is given back once nothing runs in
//    it and nothing is waiting for it.
//  - With no slot to be had, a build WAITS and starts by itself. The operator
//    is needed only when the run's slot can't be used and no other can.
//  - A slot the operator picked is theirs to give: an open project's branch in
//    it, or worktrees made inside it, don't stand in the way (they saw it in
//    the picker). Uncommitted changes always do — nothing is thrown away: the
//    run moves to another slot and says so.
//  - A slot another graph's run keeps may be picked too: the run that kept it
//    first has it, and the one that picked it waits until it is let go of
//    (slotHolders). Two runs holding one slot would wait on each other.
//  - A build whose own branch is in a slot already stays there: nothing is
//    switched, so what is uncommitted or made inside it is the build's own.
//  - The slot given to the build right after this one, not started yet, is not
//    in use for this one: that build starts only once this one has shipped, so
//    waiting for it would be waiting for each other. Unless its connect session
//    is at work: that one is about to switch the slot.
//  - A build moved to another slot under the run — by the operator, or by the
//    link its connect session posted — takes the run with it (moveLease).
//
// Pure — tests/graphSlots.test.ts. The server half is server/utils/graphLease.ts
// (who is in which slot) and graphRun.ts (the run).
import { holdsOwnBranch, type MoveOnSlot, type SlotCandidate, type SlotChoice, type SlotLease, slotsTaken, uncommittedFiles } from './fleetSlots'

/** What the run may use beside its own slot when several builds are ready at once: any that are free, none, or the one named. */
export type SecondSlot = 'auto' | 'none' | (string & {})

export interface GraphRunSlots {
  /** The slot the run keeps, by value ('' = none taken yet: the first that comes free). */
  primary: string
  second: SecondSlot
  /** The slots beside it, while the run holds any: those of builds running side by side, or one it is moving out of. */
  extras: string[]
  /** Slots the operator picked by hand that the run hasn't moved into yet: the pick covers whose branch is in them. */
  picked: string[]
  /** When a run already on came to keep a slot another may have kept before it — changed to it by hand — by value. One without a time counts from the run's start (slotHolders). */
  pickedAt: Record<string, string>
}

export const newGraphRunSlots = (primary = '', second: SecondSlot = 'auto'): GraphRunSlots => ({
  primary,
  second,
  extras: [],
  picked: [primary, second].filter((v) => !!v && v !== 'auto' && v !== 'none'),
  pickedAt: {},
})

export function coerceGraphRunSlots(raw: any): GraphRunSlots | null {
  if (!raw || typeof raw !== 'object') return null
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  return {
    primary: str(raw.primary),
    second: str(raw.second) || 'auto',
    // One slot beside the run's own, stored before a run could hold several.
    extras: (Array.isArray(raw.extras) ? raw.extras : [raw.extra]).filter((v: unknown): v is string => typeof v === 'string' && !!v),
    picked: Array.isArray(raw.picked) ? raw.picked.filter((v: unknown): v is string => typeof v === 'string' && !!v) : [],
    pickedAt: raw.pickedAt && typeof raw.pickedAt === 'object' ? Object.fromEntries(Object.entries(raw.pickedAt).filter((e): e is [string, string] => typeof e[1] === 'string')) : {},
  }
}

/** The slots a run keeps now, by value. */
export const slotsKept = (slots: GraphRunSlots | null | undefined): string[] => [slots?.primary ?? '', ...(slots?.extras ?? [])].filter(Boolean)

/**
 * Who has each slot the runs keep: one run a slot, the one that kept it first.
 * A run that picked a slot another had already is left out until that one lets
 * go of it. The run's start stands for a slot with no time of its own: a run
 * only ever takes a slot by itself when no other keeps it, so whoever keeps it
 * beside it came later.
 */
export function slotHolders(runs: ReadonlyArray<{ graph: string; startedAt: string; slots: GraphRunSlots | null }>): SlotLease[] {
  const first = new Map<string, { graph: string; since: string }>()
  for (const { graph, startedAt, slots } of runs) {
    for (const value of slotsKept(slots)) {
      const since = slots!.pickedAt[value] ?? startedAt
      const has = first.get(value)
      if (!has || since < has.since) first.set(value, { graph, since })
    }
  }
  return [...first].map(([value, { graph }]) => ({ graph, value }))
}

/** How many builds of one graph run at once. */
export const GRAPH_BUILDS_MAX = 4
/** Fewer when the operator said which slots it may use: none beside its own, or one by name. */
export const graphBuildsMax = (slots: GraphRunSlots | null | undefined, hasSlots: boolean): number =>
  !hasSlots || !slots || slots.second === 'auto' ? GRAPH_BUILDS_MAX : slots.second === 'none' ? 1 : 2

export type RunSlotPick =
  /** Take this one; `slots` is the run's record with it. `moved` says why it isn't the slot it would have been ('' = it is). */
  | { kind: 'take'; value: string; name: string; why: string; moved: string; slots: GraphRunSlots }
  /** None yet: the build waits and is asked for again. */
  | { kind: 'wait'; why: string }
  /** The run's slot can't be used and no other can: the operator picks. */
  | { kind: 'stuck'; why: string }

/** A slot a connect session reported it can't use, with why. */
export interface RefusedSlot {
  value: string
  why: string
}

export interface RunSlotInput {
  slots: GraphRunSlots
  /** The build asking, by key: a slot that holds its branch is where it goes on. */
  build?: string
  /** The slots now, read for this graph: its own leases and idle builds' claims already left out. */
  choice: SlotChoice
  /** The values its running (or starting) builds use, but for the builds right after this one that wait for it. */
  using: readonly string[]
  /** The slot of the build before this one ('' = none). */
  upstream: string
  /** The keys of the graph's own builds: what one of them left in a slot is the graph's to move. */
  own: readonly string[]
  refused?: readonly RefusedSlot[]
}

/** Can the run move a build into this slot? 'yes', 'wait' (someone's run ends first) or 'no' (it must go elsewhere). */
function usable(c: SlotCandidate | undefined, input: RunSlotInput): { ok: 'yes' | 'wait' | 'no'; why: string } {
  if (!c) return { ok: 'no', why: "it is not in the codebase's fleet any more" }
  const refused = input.refused?.find((r) => r.value === c.value)
  if (refused) return { ok: 'no', why: refused.why }
  if (c.block === 'reserved') return { ok: 'no', why: c.why }
  if (c.block === 'run' || c.block === 'graph') return { ok: 'wait', why: c.why }
  if (holdsOwnBranch(c, input.build)) return { ok: 'yes', why: c.why }
  if (c.dirty) return { ok: 'no', why: `${uncommittedFiles(c.dirty)} in it` }
  const picked = input.slots.picked.includes(c.value)
  if (!c.block || picked || (c.block === 'sandboxes' && input.own.includes(c.holder))) return { ok: 'yes', why: c.why }
  return { ok: 'no', why: c.why }
}

/**
 * The slots beside the run's own that it has no more use for, with no build in
 * them: so they are while a slot the operator picked is still to be moved into —
 * the run's own, or another one named as the second.
 */
const movingOut = (slots: GraphRunSlots, using: readonly string[]): string[] =>
  slots.extras.filter((v) => !using.includes(v)
    && ((slots.picked.includes(slots.primary) && !using.includes(slots.primary)) || (slots.second !== v && slots.picked.includes(slots.second))))
const without = (slots: GraphRunSlots, gone: readonly string[]): GraphRunSlots => (gone.length ? { ...slots, extras: slots.extras.filter((v) => !gone.includes(v)) } : slots)

/** The slot a build of the run gets now. Changes nothing: the answer carries the run's record as it would be. */
export function pickRunSlot(input: RunSlotInput): RunSlotPick {
  const { choice, using } = input
  const own = choice.slots.find((s) => holdsOwnBranch(s, input.build))?.value ?? ''
  const slots = without(input.slots, movingOut(input.slots, using).filter((v) => v !== own))
  const find = (v: string) => choice.slots.find((s) => s.value === v)
  const take = (c: SlotCandidate, next: GraphRunSlots, moved = ''): RunSlotPick => ({
    kind: 'take',
    value: c.value,
    name: c.name,
    why: holdsOwnBranch(c, input.build) ? 'its branch is there' : c.why,
    moved,
    slots: { ...next, picked: next.picked.filter((v) => v !== c.value) },
  })
  // Another slot, never one the run holds or was refused: where the build's branch is, else the first to be had.
  const other = () => {
    const open = choice.slots.filter((s) => !slotsKept(slots).includes(s.value) && !using.includes(s.value) && !input.refused?.some((r) => r.value === s.value))
    return open.find((s) => holdsOwnBranch(s, input.build)) ?? open.find((s) => !s.block)
  }

  const kept = slotsKept(slots)
  const idle = [...new Set([own, input.upstream, ...kept])].filter((v) => kept.includes(v) && !using.includes(v))
  let waitWhy = ''
  let bad: { value: string; name: string; why: string } | null = null
  for (const v of idle) {
    const c = find(v)
    const u = usable(c, input)
    if (u.ok === 'yes') return take(c!, slots)
    if (u.ok === 'wait') waitWhy ||= `${c!.name}: ${u.why}`
    else bad ??= { value: v, name: c?.name ?? `slot ${v}`, why: u.why }
  }
  if (bad) {
    const c = other()
    const moved = `${bad.name}: ${bad.why}`
    if (c) return take(c, bad.value === slots.primary ? { ...slots, primary: c.value } : { ...slots, extras: slots.extras.map((v) => (v === bad!.value ? c.value : v)) }, moved)
    return { kind: 'stuck', why: `${moved} — and no other slot can be used (${slotsTaken(choice) || 'there is no other'})` }
  }
  if (waitWhy) return { kind: 'wait', why: waitWhy }

  if (!slots.primary) {
    const c = other()
    return c ? take(c, { ...slots, primary: c.value }) : { kind: 'wait', why: `every slot is taken — ${slotsTaken(choice) || 'the codebase lists none'}` }
  }
  // The run's slots are in use: another one, when it may have it.
  if (kept.length >= graphBuildsMax(slots, true)) return { kind: 'wait', why: `${kept.length === 1 ? "the run's slot is" : kept.length === 2 ? "both of the run's slots are" : `all ${kept.length} of the run's slots are`} in use` }
  if (slots.second !== 'auto') {
    const c = find(slots.second)
    const u = usable(c, input)
    if (u.ok === 'yes' && !using.includes(slots.second)) return take(c!, { ...slots, extras: [...slots.extras, slots.second] })
    return { kind: 'wait', why: `${c?.name ?? `slot ${slots.second}`}, picked as the second slot: ${u.why}` }
  }
  const c = other()
  return c ? take(c, { ...slots, extras: [...slots.extras, c.value] }) : { kind: 'wait', why: `the run's slot${kept.length > 1 ? 's are' : ' is'} in use, and every other is taken — ${slotsTaken(choice)}` }
}

/**
 * moveOnSlot's words before a build of a graph whose run is on: the slot that
 * run would give it (`pick`), or why there is none for it yet. `choice` is
 * every slot as it is now — the one named may still be in use by the build
 * before this one.
 */
export function moveOnRunSlot(graph: string, choice: SlotChoice, pick: RunSlotPick): MoveOnSlot {
  const proposed = pick.kind === 'take' ? (choice.slots.find((s) => s.value === pick.value) ?? null) : null
  const taken = slotsTaken({ slots: choice.slots.filter((s) => s !== proposed) })
  const summary = pick.kind === 'take'
    ? `${graph}'s run gives it a slot when it starts — ${pick.name}, as things stand${pick.moved ? `, instead of ${pick.moved}` : ''}.${taken ? ` Taken: ${taken}.` : ''}`
    : pick.kind === 'wait'
      ? `${graph}'s run has no slot for it now — ${pick.why}. It waits for one.`
      : `${graph}'s run has no slot for it — ${pick.why}. Pick another on ${graph}'s page, or clear that one.`
  return { slotVar: choice.slotVar, proposed, slots: choice.slots, summary }
}

/** The run's record once the slots beside its own that nothing runs in, and nothing waits for, are given back — one it moved out of whatever waits. `waiting` = builds starting that have no slot yet. */
export function releaseExtra(slots: GraphRunSlots, using: readonly string[], waiting: number): GraphRunSlots {
  const left = without(slots, movingOut(slots, using))
  const spare = left.primary && !using.includes(left.primary) ? 1 : 0
  const idle = left.extras.filter((v) => !using.includes(v))
  return without(left, idle.slice(Math.max(0, waiting - spare)))
}

/**
 * The run's record after one of its builds went from slot `from` ('' = it had
 * none) to `to`. The slot it left is let go of, unless another build is in it;
 * then, or when it wasn't the run's, the new one takes the place of a slot not
 * in use. With both in use it is left out: the build's own run holds it.
 * `using` = the slots the run's other builds are in.
 */
export function moveLease(slots: GraphRunSlots, from: string, to: string, using: readonly string[]): GraphRunSlots {
  const s = { ...slots, picked: slots.picked.filter((v) => v !== to) }
  const idle = (v: string) => v !== to && !using.includes(v)
  // The second slot is always another one: moving into the one named for it leaves the old one for that.
  const asPrimary = () => ({ ...s, primary: to, extras: s.extras.filter((v) => v !== to), second: s.second === to ? s.primary || 'auto' : s.second })
  if (from && idle(from)) {
    if (from === s.primary) return asPrimary()
    if (s.extras.includes(from)) return { ...s, extras: [...s.extras.filter((v) => v !== from && v !== to), ...(to === s.primary ? [] : [to])] }
  }
  if (slotsKept(s).includes(to)) return s
  if (!s.primary || idle(s.primary)) return asPrimary()
  const spare = s.extras.find(idle)
  if (spare) return { ...s, extras: s.extras.map((v) => (v === spare ? to : v)) }
  return slotsKept(s).length < Math.max(2, graphBuildsMax(s, true)) ? { ...s, extras: [...s.extras, to] } : s
}

/**
 * The run's record after the operator picks another slot for it, by hand at `at`: the
 * one it keeps from the next build on. The slot it kept stays beside it while a
 * build is in it — releaseExtra gives it back after — and is let go of otherwise.
 */
export function repickSlot(slots: GraphRunSlots, value: string, using: readonly string[], at: string): GraphRunSlots {
  const picked = [...new Set([...slots.picked, value])]
  const old = slots.primary
  if (old === value) return { ...slots, picked }
  const rest = slots.extras.filter((v) => v !== value)
  const beside = old && using.includes(old) ? [...rest.filter((v) => using.includes(v)), old] : rest
  // The second slot is always another one, as in the picker: the one named for it is the run's own now.
  const pickedAt = slotsKept(slots).includes(value) ? slots.pickedAt : { ...slots.pickedAt, [value]: at }
  return { ...slots, primary: value, extras: beside, second: slots.second === value ? 'auto' : slots.second, picked, pickedAt }
}
