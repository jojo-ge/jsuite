// A codebase's slots: which of its long-lived environments a build can be
// given, read from the fleet (GET /api/fleet) and the projects' slot variable.
// Pure — the plan's readying step (server/utils/planReady.ts) reads it, and
// Move on into a later build is meant to (TICK-1252); setting a slot on a
// project is server/utils/fleetSlots.ts (assignSlot). TICK-1230 decided the rule:
//
// - Only ROOT environments are slots; children (slim test worktrees) are not.
// - free  — the environment doesn't exist yet (`exists: false`): room for one.
// - idle  — it exists and holds no open work: its branch is a done project's
//           integration branch, a finished ticket's branch, or a branch no
//           project or ticket owns.
// - held  — anything else: it holds an open project's or ticket's branch, or
//           an open project's slot variable names it (the variable is the
//           reservation, whatever branch the environment shows right now).
//
// A slot is proposed, never taken: the proposal is the first free slot, else
// the first idle one, else none ("No slot yet").
import type { FleetEnvView } from './fleet'

export type SlotState = 'free' | 'idle' | 'held'

export interface SlotCandidate {
  /** The environment's id in the fleet (slot-1). */
  env: string
  name: string
  /** What the slot variable is set to for this slot (slot-1 → '1'). */
  value: string
  state: SlotState
  /** One line: why it is free, idle or held ("idle: PROJ-75 is done"). */
  why: string
  /** The projects (or ticket) holding it, by key — only when held. */
  heldBy: string[]
}

export interface SlotChoice {
  /** The variable the slots are read from and set in ('' = the codebase names none). */
  slotVar: string
  /** Every slot, free first, then idle, then held — each kind in fleet order. */
  slots: SlotCandidate[]
  /** The first free slot, else the first idle one; null = none — propose "No slot yet". */
  proposed: SlotCandidate | null
}

export interface SlotProject {
  key: string
  /** Marked done (project.doneAt) — a done project reserves nothing. */
  done: boolean
  vars?: Record<string, string> | null
}

/**
 * The value a slot variable takes for an environment: its id with the kind's
 * prefix taken off (`slot-1` of kind `slot` → `1`), else its id.
 */
export function slotValueOf(env: Pick<FleetEnvView, 'id' | 'kind'>): string {
  const kind = (env.kind || '').trim()
  if (kind && env.id.startsWith(`${kind}-`) && env.id.length > kind.length + 1) return env.id.slice(kind.length + 1)
  return env.id
}

/** Does a slot variable's value name this environment — by value, id or name? */
export function slotNames(env: Pick<FleetEnvView, 'id' | 'kind' | 'name'>, value: string): boolean {
  const v = value.trim()
  if (!v) return false
  return v === slotValueOf(env) || v === env.id || v === env.name
}

/**
 * The slots of a codebase for one build: every root environment (only those
 * whose value is in `allowed`, when given — the values the worktree guide
 * accepts), each free, idle or held, and the one to propose. `exclude` is the
 * build being asked for: its own variable reserves nothing against itself.
 */
export function slotCandidates(
  environments: readonly FleetEnvView[],
  projects: readonly SlotProject[],
  slotVar: string,
  opts: {
    allowed?: readonly string[]
    exclude?: string
    /** Slots already proposed to other builds in the same round of questions — held, so two builds are never proposed the same one. */
    pending?: ReadonlyArray<{ key: string; value: string }>
  } = {},
): SlotChoice {
  const name = slotVar.trim()
  const allowed = (opts.allowed ?? []).map((v) => v.trim()).filter(Boolean)
  const reservers = projects.filter((p) => !p.done && p.key !== opts.exclude)
  const slots: SlotCandidate[] = []
  for (const env of environments) {
    if (allowed.length && !allowed.some((v) => slotNames(env, v))) continue
    const value = slotValueOf(env)
    const reservedBy = name ? reservers.filter((p) => slotNames(env, p.vars?.[name] ?? '')).map((p) => p.key) : []
    const base = { env: env.id, name: env.name || env.id, value }
    const proposedTo = (opts.pending ?? []).filter((p) => p.key !== opts.exclude && slotNames(env, p.value)).map((p) => p.key)
    if (reservedBy.length) {
      slots.push({ ...base, state: 'held', why: `held by ${reservedBy.join(', ')} (its ${name})`, heldBy: reservedBy })
    } else if (proposedTo.length) {
      slots.push({ ...base, state: 'held', why: `proposed to ${proposedTo.join(', ')} in the same questions`, heldBy: proposedTo })
    } else if (!env.exists) {
      slots.push({ ...base, state: 'free', why: 'free: nothing is in it yet', heldBy: [] })
    } else if (env.project && !env.project.done) {
      slots.push({ ...base, state: 'held', why: `held by ${env.project.key}: it holds its branch`, heldBy: [env.project.key] })
    } else if (env.project?.done) {
      slots.push({ ...base, state: 'idle', why: `idle: ${env.project.key} is done`, heldBy: [] })
    } else if (env.ticket && !env.ticket.finished) {
      slots.push({ ...base, state: 'held', why: `held by ${env.ticket.key}: it holds its branch`, heldBy: [env.ticket.key] })
    } else if (env.ticket) {
      slots.push({ ...base, state: 'idle', why: `idle: ${env.ticket.key} is ${env.ticket.status}`, heldBy: [] })
    } else {
      slots.push({ ...base, state: 'idle', why: env.branch ? `idle: no open work owns ${env.branch}` : 'idle: no branch checked out', heldBy: [] })
    }
  }
  const order: Record<SlotState, number> = { free: 0, idle: 1, held: 2 }
  const sorted = slots.map((s, i) => ({ s, i })).sort((a, b) => order[a.s.state] - order[b.s.state] || a.i - b.i).map((x) => x.s)
  return { slotVar: name, slots: sorted, proposed: sorted.find((s) => s.state !== 'held') ?? null }
}

/** The slot `value` names — by value, environment id or name; null = none. */
export function findSlot(choice: SlotChoice, value: string): SlotCandidate | null {
  const v = value.trim()
  return v ? (choice.slots.find((s) => s.value === v || s.env === v || s.name === v) ?? null) : null
}

/**
 * Why `value` names no slot of this codebase — '' when it names one. A held
 * slot is still a slot: the human may pick one deliberately.
 */
export function unknownSlotProblem(choice: SlotChoice, value: string): string {
  if (!value.trim()) return ''
  const slot = findSlot(choice, value)
  if (!slot) return `no slot ${value} in this codebase's fleet${choice.slots.length ? ` — its slots are ${choice.slots.map((s) => s.value).join(', ')}` : ''}`
  return ''
}
