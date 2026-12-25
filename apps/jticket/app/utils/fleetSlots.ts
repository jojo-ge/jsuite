// A codebase's slots: which of its long-lived environments a build can be
// given, read from the fleet (GET /api/fleet) and the projects' slot variable.
// Pure — the plan's readying step (server/utils/planReady.ts) reads it, and
// so does Move on into a later build (moveOnSlot, TICK-1252); setting a slot on a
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
import { samePath, type FleetEnvView } from './fleet'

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

/** An environment's kind, trimmed ('' = it names none). */
const envKind = (env: Pick<FleetEnvView, 'kind'>) => (env.kind || '').trim()

/**
 * The value a slot variable takes for an environment: its id with the kind's
 * prefix taken off (`slot-1` of kind `slot` → `1`), else its id.
 */
export function slotValueOf(env: Pick<FleetEnvView, 'id' | 'kind'>): string {
  const kind = envKind(env)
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

// ── Move on into a build with no slot (TICK-1252) ───────────────────────────
// A later build gets its slot when it is moved on into. jTicket has no session
// to ask the worktree guide there, so it reads the two things itself: the
// slot variable the guide names, and which of the fleet's environments are
// slots.

const VAR_NAME = /^[A-Za-z_]\w*$/

/**
 * The slot variable a codebase's worktree guide names — '' when it names
 * none. The first backticked variable name with "slot" in it, read from the
 * guide's "Project variables" section when it has one (the worktree kickoff
 * asks for it), else from the whole guide. tnt's guide reads
 * `slot_environment`.
 */
export function guideSlotVar(body: string | null | undefined): string {
  const text = String(body ?? '')
  const section = guideVarsSection(text)
  const find = (s: string) => [...s.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!.trim()).find((n) => VAR_NAME.test(n) && /slot/i.test(n)) ?? ''
  return (section !== null && find(section)) || find(text)
}

/**
 * The guide's "Project variables" section as guideSlotVar finds it: the
 * lines under the first heading that names it, up to the next heading of its
 * level or higher, without the heading — or null when no heading names it,
 * and guideSlotVar reads the whole guide instead. `jsuite stub test` holds a
 * made app's guide to having one (TICK-1681).
 */
export function guideVarsSection(body: string | null | undefined): string | null {
  const lines = String(body ?? '').split('\n')
  const start = lines.findIndex((l) => /^#{1,6}\s.*project variables/i.test(l))
  if (start < 0) return null
  const level = /^#+/.exec(lines[start]!)![0].length
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => { const m = /^(#{1,6})\s/.exec(l); return !!m && m[1]!.length <= level })
  return (end < 0 ? rest : rest.slice(0, end)).join('\n')
}

/** The repo's main checkout, as the server knows it: never a slot (TICK-1291). */
export interface MainCheckout {
  /** The repo root's path — and its real path, when it differs. */
  dirs?: readonly string[]
  /** The codebase's default branch ('' = unknown). */
  branch?: string
}

/** Is this environment the repo's main checkout — its root directory? */
function isMainCheckout(env: Pick<FleetEnvView, 'dir'>, main: MainCheckout = {}): boolean {
  const dir = (env.dir || '').trim()
  return (main.dirs ?? []).some((d) => samePath(dir, d.trim()))
}

/** Does this environment hold the codebase's default branch? */
function holdsDefaultBranch(env: Pick<FleetEnvView, 'branch'>, main: MainCheckout): boolean {
  const branch = (main.branch ?? '').trim()
  return !!branch && (env.branch || '').trim() === branch
}

/**
 * The values of the root environments that are slots for `slotVar`: those
 * whose kind the variable is named after (kind `slot` ⊂ `slot_environment`,
 * so tnt's `main` is not one). When the environments carry kinds and none is
 * named in the variable, none is a slot — jTicket can't tell them apart from
 * the main checkout. Only a fleet that names no kinds at all falls back to
 * every root environment but the one holding the default branch. The repo's
 * main checkout (its root directory) is never a slot either way (TICK-1291).
 */
export function slotValuesFor(environments: readonly FleetEnvView[], slotVar: string, main: MainCheckout = {}): string[] {
  const name = slotVar.toLowerCase()
  const notMain = environments.filter((e) => !isMainCheckout(e, main))
  const kinded = notMain.filter((e) => { const k = envKind(e).toLowerCase(); return !!k && name.includes(k) })
  if (kinded.length) return kinded.map(slotValueOf)
  if (environments.some((e) => envKind(e))) return []
  return notMain.filter((e) => !holdsDefaultBranch(e, main)).map(slotValueOf)
}

export interface MoveOnSlot {
  /** The variable Move on sets. */
  slotVar: string
  /** The first free slot, else the first idle one; null = none is free or idle. */
  proposed: SlotCandidate | null
  /** Every slot: free, idle, then held — with who holds each. */
  slots: SlotCandidate[]
  /** One line for the briefing: the proposal and why, then the held slots and who holds them. */
  summary: string
}

/**
 * The slot to propose when moving on into a build (TICK-1230's rule, through
 * slotCandidates). null — nothing to propose — when the codebase has no slots
 * (its guide names no slot variable, it has no fleet record, or the fleet
 * lists no environment) or the build already has its slot variable set. A
 * fleet whose environments can't be told to be slots (slotValuesFor) answers
 * no slots and no proposal, its summary saying why.
 */
export function moveOnSlot(input: {
  /** The worktree guide's body ('' / null = no guide). */
  guide: string | null | undefined
  /** The fleet as read; null or anything but a contract read = no fleet record. */
  fleet: { source: string; environments: readonly FleetEnvView[] } | null
  /** The codebase's projects, for the reservations their slot variables make. */
  projects: readonly SlotProject[]
  /** The build moved on into: its key (reserves nothing against itself) and its variables; null = still proposed. */
  build: { key: string; vars?: Record<string, string> | null } | null
  /** The repo's main checkout, which is never proposed as a slot. */
  main?: MainCheckout
}): MoveOnSlot | null {
  const slotVar = guideSlotVar(input.guide)
  if (!slotVar || !input.fleet || input.fleet.source !== 'contract') return null
  if ((input.build?.vars?.[slotVar] ?? '').trim()) return null
  const allowed = slotValuesFor(input.fleet.environments, slotVar, input.main)
  if (!allowed.length) {
    if (!input.fleet.environments.length) return null
    // There are environments, but none can be told to be a slot: say so, propose nothing.
    const kinds = [...new Set(input.fleet.environments.map(envKind).filter(Boolean))]
    const branch = (input.main?.branch ?? '').trim()
    const summary = kinds.length
      ? `No slot proposed: none of the fleet's environment kinds (${kinds.join(', ')}) is named in ${slotVar}, so jTicket can't tell its slots from the main checkout. Move on goes ahead without one; set ${slotVar} by hand.`
      : input.fleet.environments.every((e) => isMainCheckout(e, input.main))
        ? `No slot proposed: the fleet holds only the main checkout, which is never a slot. Move on goes ahead without one; set ${slotVar} by hand.`
        : `No slot proposed: the fleet names no kinds, and every environment other than the repo's root holds ${branch || 'the default branch'} — jTicket takes none on the default branch for a slot, as it may be the main checkout. Move on goes ahead without one; set ${slotVar} by hand.`
    return { slotVar, proposed: null, slots: [], summary }
  }
  const choice = slotCandidates(input.fleet.environments, input.projects, slotVar, { allowed, exclude: input.build?.key })
  if (!choice.slots.length) return null
  const held = choice.slots.filter((s) => s.state === 'held')
  const heldText = held.map((s) => `${s.name} held by ${s.heldBy.join(', ')}`).join('; ')
  const summary = choice.proposed
    ? `Proposed slot: ${choice.proposed.name} (${choice.proposed.why}) — Move on sets ${slotVar} = ${choice.proposed.value}.${held.length ? ` Held: ${heldText}.` : ''}`
    : `No slot is free or idle — ${heldText}. Move on goes ahead without one, or with a held slot picked deliberately.`
  return { slotVar, proposed: choice.proposed, slots: choice.slots, summary }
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
