// A codebase's slots: which of its long-lived environments a build can be
// given, read from the fleet (GET /api/fleet) and what jTicket knows of the
// projects. Pure — server/utils/slotReads.ts (readSlots) reads the facts, and is
// the one place that chooses from them: every asker takes its choice from there.
// Who asks: a run about to start (server/utils/slotGate.ts takes a slot for a
// build that has none), a graph's run (its one or two slots, app/utils/
// graphSlots.ts), the pickers (Run graph, the integration-branch card, Move
// on). Setting a slot on a project is server/utils/fleetSlots.ts.
//
// - Only ROOT environments are slots; children (slim test worktrees) are not.
// - free     — the environment doesn't exist yet (`exists: false`).
// - idle     — it exists and nothing needs it: its branch is a done or shipped
//              project's integration branch, a finished ticket's branch, or one
//              already in the default branch — and it is clean, with no open
//              work's worktrees made inside it.
// - held     — anything else; `block` says what stands in the way.
// - reserved — the operator marked it on the Fleet page: never offered, never
//              picked.
//
// What a build left in the slot its own branch is in holds nothing against it:
// holdsOwnBranch, asked for a lone run (pickSlot) and a graph's (pickRunSlot,
// graphSlots.ts) alike.
//
// A project lets go of its slot when it SHIPS — its run ended with the branch
// pushed — not when it is marked done: the branch is safe on origin, its PR
// may still be open. A run started on it again takes a slot again — or the one
// set on it by hand since, which is held for it until then (`chosen`).
//
// The proposal is the first free slot, else the first idle one, else none.
import { samePath, type FleetEnvView } from './fleet'

export type SlotState = 'free' | 'idle' | 'held' | 'reserved'

/** What stands in the way of a slot ('' = nothing). */
export type SlotBlock =
  | ''
  /** Another project's run is on in it. */
  | 'run'
  /** Another graph's run keeps it. */
  | 'graph'
  /** An open project or ticket lives in it, or an open project's slot variable names it (not one it was refused). */
  | 'claim'
  /** Its branch belongs to nothing jTicket knows, and isn't in the default branch. */
  | 'branch'
  /** Worktrees of work still open were made inside it. */
  | 'sandboxes'
  /** Uncommitted changes. */
  | 'dirty'
  | 'reserved'

export interface SlotCandidate {
  /** The environment's id in the fleet (slot-1). */
  env: string
  name: string
  /** What the slot variable is set to for this slot (slot-1 → '1'). */
  value: string
  state: SlotState
  /** One line: why it is free, idle or held ("idle: PROJ-75 is done"). */
  why: string
  /** The projects, ticket or graph holding it, by key — only when held. */
  heldBy: string[]
  block: SlotBlock
  /** Files with uncommitted changes, whatever else is so: no pick ever covers throwing them away. */
  dirty: number
  /** The project whose integration branch it holds now, by key ('' = none). */
  holder: string
}

export interface SlotChoice {
  /** The variable the slots are read from and set in ('' = the codebase names none). */
  slotVar: string
  /** Every slot, free first, then idle, held, reserved — each kind in fleet order. */
  slots: SlotCandidate[]
  /** The first free slot, else the first idle one; null = none. */
  proposed: SlotCandidate | null
}

/** What the slot rules need of a project. */
export interface SlotProject {
  key: string
  /** Marked done (project.doneAt) — a done project reserves nothing. */
  done: boolean
  vars?: Record<string, string> | null
  /** Its run is on. */
  running?: boolean
  /** Its last run ended with the branch pushed. */
  shipped?: boolean
  /** A ticket of it is in progress. */
  working?: boolean
  /** Its variable was set by hand since it shipped: that slot is held for its next run, though the one it shipped from is let go of. */
  chosen?: boolean
  /** Slots its run was refused, while it waits for another (refusedSlots, slotGate.ts): its variable still naming one claims nothing there. */
  refused?: readonly string[]
}

/** A graph run's slot, kept for its own builds. */
export interface SlotLease {
  graph: string
  value: string
}

/** Has this project let go of its slot — done, or shipped with nothing on it since? */
export const slotReleased = (p: Pick<SlotProject, 'done' | 'running' | 'shipped' | 'working'>): boolean =>
  !p.running && (p.done || (!!p.shipped && !p.working))

/** "1 file with uncommitted changes", "3 files with …": how every refusal to switch a slot over them says it. */
export const uncommittedFiles = (n: number): string => `${n} file${n === 1 ? '' : 's'} with uncommitted changes`

export interface SlotOptions {
  /** The values that are slots, when not every root environment is one. */
  allowed?: readonly string[]
  /** The build being asked for, by key: its own variable reserves nothing against itself. */
  exclude?: string
  /** Projects whose claims don't count either: the builds of the graph being asked for that aren't running. */
  own?: readonly string[]
  /** The slots graph runs keep; `graph` is the one asking, whose own don't count. */
  leases?: readonly SlotLease[]
  graph?: string
  /** Is this unowned branch already in the default branch? One that isn't holds its slot. */
  landed: (branch: string) => boolean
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

/** The open work whose worktrees sit inside an environment, by key — or by name, for one nothing owns. Leftovers of finished work don't count. */
function openSandboxes(env: FleetEnvView, letGo: (key: string) => boolean): string[] {
  return (env.children ?? [])
    .filter((c) => c.exists !== false)
    .filter((c) => (c.ticket ? !c.ticket.finished : c.project ? !c.project.done && !letGo(c.project.key) : true))
    .map((c) => c.ticket?.key ?? c.project?.key ?? (c.name || c.id))
}

/**
 * The slots of a codebase for one build: every root environment (only those
 * whose value is in `allowed`, when given — the values the worktree guide
 * accepts), each free, idle, held or reserved, and the one to propose.
 */
export function slotCandidates(
  environments: readonly FleetEnvView[],
  projects: readonly SlotProject[],
  slotVar: string,
  opts: SlotOptions,
): SlotChoice {
  const name = slotVar.trim()
  const allowed = (opts.allowed ?? []).map((v) => v.trim()).filter(Boolean)
  const byKey = new Map(projects.map((p) => [p.key, p]))
  const mine = new Set([...(opts.own ?? []), ...(opts.exclude ? [opts.exclude] : [])])
  const letGo = (key: string) => mine.has(key) || (byKey.has(key) && slotReleased(byKey.get(key)!))
  const reservers = projects.filter((p) => !letGo(p.key) || (p.chosen && !p.done && !mine.has(p.key)))
  const slots: SlotCandidate[] = []
  for (const env of environments) {
    if (allowed.length && !allowed.some((v) => slotNames(env, v))) continue
    const value = slotValueOf(env)
    const dirty = env.exists && typeof env.dirty === 'number' ? env.dirty : 0
    const base = { env: env.id, name: env.name || env.id, value, dirty, holder: env.exists ? (env.project?.key ?? '') : '' }
    const held = (block: SlotBlock, why: string, heldBy: string[] = []) => slots.push({ ...base, state: 'held', why, heldBy, block })
    const idle = (why: string) => {
      const inside = env.exists ? openSandboxes(env, letGo) : []
      if (dirty) held('dirty', `${uncommittedFiles(dirty)} in it`)
      else if (inside.length) held('sandboxes', `${inside.join(', ')} still ${inside.length === 1 ? 'has a worktree' : 'have worktrees'} inside it`, inside)
      else slots.push({ ...base, state: env.exists ? 'idle' : 'free', why, heldBy: [], block: '' })
    }

    if (env.reserved) {
      slots.push({ ...base, state: 'reserved', why: `reserved${env.reserved.why ? `: ${env.reserved.why}` : ''}`, heldBy: [], block: 'reserved' })
      continue
    }
    const lease = (opts.leases ?? []).find((l) => l.graph !== opts.graph && slotNames(env, l.value))
    if (lease) {
      held('graph', `held by ${lease.graph}'s run`, [lease.graph])
      continue
    }
    const reservedBy = name ? reservers.filter((p) => slotNames(env, p.vars?.[name] ?? '') && !p.refused?.some((v) => slotNames(env, v))) : []
    if (reservedBy.length) {
      const keys = reservedBy.map((p) => p.key)
      const on = reservedBy.filter((p) => p.running).map((p) => p.key)
      if (on.length) held('run', `held by ${keys.join(', ')}: ${keys.length > 1 ? `${on.join(', ')}'s` : 'its'} run is on`, keys)
      else held('claim', `held by ${keys.join(', ')} (${name} = ${value})`, keys)
      continue
    }
    if (!env.exists) idle('free: nothing is in it yet')
    else if (env.project && !env.project.done && !letGo(env.project.key)) {
      const key = env.project.key
      if (byKey.get(key)?.running) held('run', `held by ${key}: its run is on`, [key])
      else held('claim', `held by ${key}: it holds its branch`, [key])
    } else if (env.project) {
      const p = byKey.get(env.project.key)
      idle(env.project.done ? `idle: ${env.project.key} is done` : p && slotReleased(p) ? `idle: ${env.project.key} has shipped` : `idle: it holds ${env.project.key}'s branch`)
    } else if (env.ticket && !env.ticket.finished) held('claim', `held by ${env.ticket.key}: it holds its branch`, [env.ticket.key])
    else if (env.ticket) idle(`idle: ${env.ticket.key} is ${env.ticket.status}`)
    else if (!env.branch || env.branch === 'detached') idle('idle: no branch checked out')
    else if (opts.landed(env.branch)) idle(`idle: ${env.branch} is already in the default branch`)
    else held('branch', `it holds ${env.branch}, which no project owns and isn't in the default branch`)
  }
  const order: Record<SlotState, number> = { free: 0, idle: 1, held: 2, reserved: 3 }
  const sorted = slots.map((s, i) => ({ s, i })).sort((a, b) => order[a.s.state] - order[b.s.state] || a.i - b.i).map((x) => x.s)
  return { slotVar: name, slots: sorted, proposed: sorted.find((s) => s.state === 'free' || s.state === 'idle') ?? null }
}

/** Is the build's own branch in this slot, with nothing in the way but what it left there itself? */
export const holdsOwnBranch = (slot: SlotCandidate, build: string | undefined): boolean =>
  !!build && slot.holder === build && ['', 'dirty', 'sandboxes'].includes(slot.block)

/**
 * The slot a build's own run takes, in no graph's run: where its branch still
 * is — what is in there is its own — else the one it `had`, else the next one
 * to be had. Never one it was `refused`. null = none.
 */
export function pickSlot({ choice, build, had, refused }: { choice: Pick<SlotChoice, 'slots'>; build: string; had: string; refused: ReadonlyArray<{ value: string }> }): SlotCandidate | null {
  const open = choice.slots.filter((s) => !refused.some((r) => r.value === s.value))
  const free = open.filter((s) => !s.block)
  return open.find((s) => holdsOwnBranch(s, build)) ?? free.find((s) => s.value === had) ?? free[0] ?? null
}

/** Every slot that isn't to be had, in one line: "slot 1: held by PROJ-97 …; slot 4: reserved". */
export const slotsTaken = (choice: Pick<SlotChoice, 'slots'>): string => choice.slots.filter((s) => s.block).map((s) => `${s.name}: ${s.why}`).join('; ')

// ── Move on into a build with no slot (TICK-1252) ───────────────────────────
// A build takes its slot when its run starts; Move on can set one earlier.
// jTicket has no session to ask the worktree guide there, so it reads the two
// things itself: the slot variable the guide names, and which of the fleet's
// environments are slots. The briefing's words for what was read are moveOnSlot.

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
export function isMainCheckout(env: Pick<FleetEnvView, 'dir'>, main: MainCheckout = {}): boolean {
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
  /** The slot its run would take: the first free one, else the first idle one — or the one its graph's run would give it, when that is on (moveOnRunSlot). null = none now. */
  proposed: SlotCandidate | null
  /** Every slot: free, idle, then held — with who holds each. */
  slots: SlotCandidate[]
  /** One line for the briefing: what its run would take now and why, then the slots taken and by whom. */
  summary: string
}

/**
 * Why none of the fleet's environments is a slot for `slotVar` (slotValuesFor
 * answered none), as a clause: "the fleet holds only the main checkout, …".
 */
export function noSlotsWhy(environments: readonly FleetEnvView[], slotVar: string, main: MainCheckout = {}): string {
  if (!environments.length) return 'the fleet lists no environment'
  const kinds = [...new Set(environments.map(envKind).filter(Boolean))]
  if (kinds.length) return `none of the fleet's environment kinds (${kinds.join(', ')}) is named in ${slotVar}, so jTicket can't tell its slots from the main checkout`
  if (environments.every((e) => isMainCheckout(e, main))) return 'the fleet holds only the main checkout, which is never a slot'
  return `the fleet names no kinds, and every environment other than the repo's root holds ${(main.branch ?? '').trim() || 'the default branch'} — jTicket takes none on the default branch for a slot, as it may be the main checkout`
}

/**
 * The briefing's words for the slots readSlots chose from, before a build that
 * has none. `none` is why the fleet's environments hold no slot (noSlotsWhy);
 * with no choice and no such reason — a codebase with no slots at all — there
 * is nothing to say: null.
 */
export function moveOnSlot(slotVar: string, choice: SlotChoice | null, none = ''): MoveOnSlot | null {
  if (!choice) return none ? { slotVar, proposed: null, slots: [], summary: `No slot proposed: ${none}. Move on goes ahead without one; set ${slotVar} by hand.` } : null
  if (!choice.slots.length) return null
  const taken = slotsTaken(choice)
  const summary = choice.proposed
    ? `Its run takes a slot when it starts — ${choice.proposed.name} now (${choice.proposed.why}).${taken ? ` Taken: ${taken}.` : ''}`
    : `No slot is free or idle now — ${taken}. Its run waits for one and starts by itself.`
  return { slotVar, proposed: choice.proposed, slots: choice.slots, summary }
}

/** The slot `value` names — by value, environment id or name; null = none. */
export function findSlot(choice: SlotChoice, value: string): SlotCandidate | null {
  const v = value.trim()
  return v ? (choice.slots.find((s) => s.value === v || s.env === v || s.name === v) ?? null) : null
}

/**
 * Why `value` can't be picked — '' when it can. A held slot is still a slot:
 * the human may pick one deliberately. A reserved one isn't on offer.
 */
export function unknownSlotProblem(choice: SlotChoice, value: string): string {
  if (!value.trim()) return ''
  const slot = findSlot(choice, value)
  if (!slot) return `no slot ${value} in this codebase's fleet${choice.slots.length ? ` — its slots are ${choice.slots.map((s) => s.value).join(', ')}` : ''}`
  if (slot.state === 'reserved') return `${slot.name} is ${slot.why} — take the mark off on the Fleet page to use it`
  return ''
}
