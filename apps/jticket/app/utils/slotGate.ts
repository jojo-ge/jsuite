// A run takes a slot, and does not start until it is connected (TICK-1308).
//
// First the slot is settled (`settled`, `by`): one set by hand is kept; a
// build with none — or whose slot was let go of when it last shipped — takes
// the next one that is available (fleetSlots.ts), waiting for one when every
// slot is taken; a build of a graph whose run is on gets the graph's
// (graphSlots.ts). jTicket decides; no session is asked to. A slot it was
// refused is never tried again by itself: with none left but those, the run is
// `stuck` and the operator is told (noSlotLeftDetail). It goes into a refused
// one only when they name that slot again, or connect its branch there.
//
// Then, the slot variable (the one its worktree guide names — guideSlotVar)
// set, the engine checks the fleet before the run's first dispatch: is the integration branch checked out in
// the environment that variable names? When it is not, nothing is dispatched.
// The run is paused with reason 'waiting-slot' — shown on the strip and on
// Running, told as a notification — a connect session is made sure of (one
// already out is waited on; with none, one is started, once), and the run
// starts by itself as soon as the fleet shows the branch in place (the connect
// session's POST /api/projects/:id/worktree nudges the tick).
//
// The gate is passed once per run (`auto.slotGate` back to null) and never
// checked again mid-run. The slot counts as connected when the fleet shows the
// branch in it or in a worktree inside it, or when the codebase's worktree link
// for the branch (what the connect session posts) lies in its directory. A
// connect is never sent into a slot whose holder's run is on: the gate waits
// for that run instead — unless that run is itself still waiting for a slot
// and claims none (slotProject, server/utils/slotReads.ts). **Start anyway** (Retry step, setAutoMode) passes the
// gate by hand. A project with no slot variable, a codebase with no
// fleet record, or a slot the fleet doesn't list starts as before: jTicket
// only holds a run back on what it can see.
//
// Pure — the server half is server/utils/slotGate.ts.
import { slotNames, slotReleased, type SlotCandidate, type SlotProject } from './fleetSlots'
import { samePath, type FleetEnvView } from './fleet'
import type { ProjectVars } from './projectVars'
import { connectDecideRule } from './runDecisions'

/** The herdr agent a project's connect session runs under — the cut's, the Connect worktree button's and the gate's. */
export const connectAgentName = (projectKey: string): string => `worktree-${projectKey}`

/** The connect session the gate is waiting on. */
export interface SlotConnect {
  /** The herdr agent it runs under ('' = never started). */
  agent: string
  /** When the gate started it, or first saw it out. */
  at: string
  /** Why it could not start ('' = it did). */
  why: string
  /** The slot this run sent it to, by value; not set = it was out already, on whatever it was told then. */
  sent?: string
  /** Since when herdr has it stopped (idle or done); not set = it wasn't when last seen. */
  idleSince?: string
}

/** A connect session sitting stopped this long, with no link and no report, isn't connecting any more. */
export const CONNECT_IDLE_MS = 2 * 60_000

/** Has the connect session stopped without connecting anything — not just ended a turn? */
export const connectStopped = (connect: SlotConnect | null, at: number): boolean =>
  !!connect?.idleSince && at - Date.parse(connect.idleSince) >= CONNECT_IDLE_MS

/** A run still to pass its slot check (`auto.slotGate`); null = passed, or a run that never had one. */
export interface SlotGateState {
  connect: SlotConnect | null
  /** The slot this run goes into, by value, once settled. */
  settled?: string
  /** Who settled it: set on the project by hand, taken by jTicket, or handed down by its graph's run. 'hand' before it is settled: set by hand since the last run shipped. */
  by?: SlotSettler
  /** The project's last run shipped, which let go of its slot: its variable is only where it was. */
  released?: boolean
  /** Slots that turned out not to be usable, with why: never tried again by this run itself. */
  refused?: RefusedSlot[]
  /** Connect sessions this gate is finished with: one still listed in herdr is not waited on. */
  spent?: string[]
  /** It won't come right by itself: the operator is needed. */
  stuck?: boolean
}
export interface RefusedSlot {
  value: string
  why: string
  /** When: a link recorded since says its branch is there after all. */
  at?: string
}
export type SlotSettler = 'hand' | 'jticket' | 'graph'

/** Is the slot this run waits on the operator's choice? Then only they change it. One nobody has settled yet counts as theirs: jTicket didn't pick it. */
export const setByHand = (gate: SlotGateState): boolean => !gate.by || gate.by === 'hand'

/**
 * The slots a waiting run was refused and is leaving for another. The slot
 * variable names the last one until the next is settled, and claims nothing
 * there: whoever else can use that slot — a build whose branch is in it — is
 * not to wait for a run that never goes back to it by itself. A slot set by hand is not
 * left: that run waits for the operator to sort it out.
 */
export const refusedSlots = (gate: SlotGateState | null | undefined): string[] =>
  gate && !gate.settled && !setByHand(gate) ? (gate.refused ?? []).map((r) => r.value) : []

/** A project's variables without a slot its waiting run was refused: jTicket had set it, so naming it again is a choice. The project form shows these, and sends what differs from them. */
export function withoutRefusedSlot(vars: ProjectVars | null | undefined, gate: SlotGateState | null | undefined, slotVar: string): ProjectVars {
  const { [slotVar]: slot, ...rest } = vars ?? {}
  return slot === undefined || refusedSlots(gate).includes(slot.trim()) ? rest : { ...vars }
}

/** The longest a pause's detail is kept. */
export const SLOT_DETAIL_MAX = 500

/** The pause of a run no slot coming free can start: each slot and why it can't be had — the reasons cut to fit, so every slot is named — then what to do about it. */
export function noSlotLeftDetail(
  projectKey: string,
  slotVar: string,
  slots: ReadonlyArray<Pick<SlotCandidate, 'value' | 'name' | 'why' | 'heldBy' | 'block'>>,
  refused: ReadonlyArray<RefusedSlot>,
): string {
  const head = 'No slot is left to wait for — '
  const release = slots.some((s) => s.block === 'reserved') ? 'release a reserved one on the Fleet page, ' : ''
  const tail = `. Sort one out and set ${slotVar} on ${projectKey} to it (one it was refused counts), ${release}or connect its branch there: the run goes on in that one.`
  const room = Math.floor((SLOT_DETAIL_MAX - head.length - tail.length) / Math.max(1, slots.length))
  return head + slots.map((s) => {
    const refusal = refused.find((r) => r.value === s.value)?.why
    const why = refusal ? `${refusal}${s.heldBy.length ? `, and ${s.why}` : ''}` : s.why
    const max = Math.max(8, room - s.name.length - 4)
    return `${s.name}: ${why.length > max ? `${why.slice(0, max - 1)}…` : why}`
  }).join('; ') + tail
}

/** The connect sessions a gate is finished with once its own is too. */
const spentWith = (gate: SlotGateState): string[] => [...new Set([...(gate.spent ?? []), ...(gate.connect?.agent ? [gate.connect.agent] : [])])]

/** A slot that can't be used after all: noted, its connect session done with, and — unless it was set by hand — another one is settled next. */
export function refuseSlot(gate: SlotGateState, value: string, why: string, at: string): SlotGateState {
  // The connect session that reported it stays listed in herdr: it is not one to wait on.
  const spent = spentWith(gate)
  const refused = [...(gate.refused ?? []).filter((r) => r.value !== value), { value, why, at }]
  if (setByHand(gate)) return { ...gate, refused, spent, stuck: true, connect: { agent: gate.connect?.agent ?? '', at: gate.connect?.at ?? '', why } }
  return { ...gate, refused, spent, connect: null, settled: '', stuck: false }
}

/** The gate of a waiting run the operator has just chosen a slot for (placeInSlot settled it there): nothing it held for the old slot stands, and that slot's connect session is not one to wait on. `connect` = the session being started for the new one. */
export function gateForChosenSlot(gate: SlotGateState, connect: SlotConnect | null = null): SlotGateState {
  return { connect, settled: gate.settled, by: gate.by, spent: spentWith(gate) }
}

/** The gate of a waiting run once Connect worktree has a session (`agent`) on its slot, started or told: that is the one it waits on now, not what an earlier one reported — herdr hands a closed session's name out again. */
export function gateForSentConnect(gate: SlotGateState, value: string, agent: string, at: string): SlotGateState {
  return { ...gate, connect: { agent, at, why: '', sent: value }, spent: (gate.spent ?? []).filter((a) => a !== agent), stuck: false }
}

export function coerceSlotGate(raw: any): SlotGateState | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw.connect
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  return {
    connect: c && typeof c === 'object' ? { agent: str(c.agent), at: str(c.at), why: str(c.why), ...(str(c.sent) ? { sent: str(c.sent) } : {}), ...(str(c.idleSince) ? { idleSince: str(c.idleSince) } : {}) } : null,
    ...(str(raw.settled) ? { settled: str(raw.settled) } : {}),
    ...(['hand', 'jticket', 'graph'].includes(raw.by) ? { by: raw.by as SlotSettler } : {}),
    ...(raw.released === true ? { released: true } : {}),
    ...(Array.isArray(raw.refused) ? { refused: raw.refused.filter((r: any) => str(r?.value)).map((r: any) => ({ value: str(r.value), why: str(r.why), ...(str(r.at) ? { at: str(r.at) } : {}) })) } : {}),
    ...(Array.isArray(raw.spent) ? { spent: raw.spent.filter((a: unknown) => !!str(a)) } : {}),
    ...(raw.stuck === true ? { stuck: true } : {}),
  }
}

export type SlotGateVerdict =
  /** Go ahead: no slot variable, nothing to check against, or the branch is in place. */
  | { kind: 'start'; why: string }
  /** Hold the run: the named slot doesn't hold the integration branch. */
  | { kind: 'wait'; reason: string; holder: string }

/**
 * Whether a run may start, read off the fleet. `fleet` null — or anything but
 * a contract read — means jTicket can't see the slots, and the run starts as
 * before.
 */
export function slotGateVerdict(input: {
  /** The variable the worktree guide reads the slot from ('' = it names none). */
  slotVar: string
  /** The project's value for it ('' = unset). */
  value: string
  /** The project's integration branch. */
  branch: string
  fleet: { source: string; environments: readonly FleetEnvView[] } | null
  /** The directory the codebase's worktree link records for the branch ('' = none). */
  linkPath?: string
}): SlotGateVerdict {
  const slotVar = input.slotVar.trim()
  const value = input.value.trim()
  const branch = input.branch.trim()
  if (!slotVar || !value) return { kind: 'start', why: 'no slot variable set' }
  if (!branch) return { kind: 'start', why: 'no integration branch' }
  if (!input.fleet || input.fleet.source !== 'contract') return { kind: 'start', why: 'no fleet record to check the slot against' }
  const env = input.fleet.environments.find((e) => slotNames(e, value))
  if (!env) return { kind: 'start', why: `the fleet lists no environment ${slotVar} = ${value} names` }
  const name = env.name || env.id
  if ((env.branch || '').trim() === branch) return { kind: 'start', why: `${name} holds ${branch}` }
  if (env.children.some((c) => (c.branch || '').trim() === branch)) return { kind: 'start', why: `a worktree inside ${name} holds ${branch}` }
  if (insideDir(input.linkPath ?? '', env.dir)) return { kind: 'start', why: `${branch} is linked inside ${name}` }
  return { kind: 'wait', reason: `waiting for the slot: ${slotHolding(env)}`, holder: env.project?.key || '' }
}

/** Is `path` the directory `dir`, or inside it? An empty either is neither. */
function insideDir(path: string, dir: string): boolean {
  if (!path || !dir) return false
  const d = dir.replace(/\/+$/, '')
  return samePath(path, d) || path.startsWith(`${d}/`)
}

/**
 * The root environment a path is in: the deepest whose directory holds it,
 * since a codebase may keep its slots inside its main checkout
 * (`/r` and `/r/.worktrees/slot-2`).
 */
export function environmentAt<T extends { dir: string }>(environments: readonly T[], path: string): T | null {
  const depth = (e: T) => e.dir.replace(/\/+$/, '').length
  return environments.filter((e) => insideDir(path, e.dir)).sort((a, b) => depth(b) - depth(a))[0] ?? null
}

/** What a slot holds instead, in one clause: "slot 2 holds PROJ-76's branch". */
export function slotHolding(env: Pick<FleetEnvView, 'id' | 'name' | 'exists' | 'branch' | 'project' | 'ticket'>): string {
  const name = env.name || env.id
  if (!env.exists) return `${name} isn't set up yet`
  const holder = env.project?.key || env.ticket?.key
  if (holder) return `${name} holds ${holder}'s branch`
  if (env.branch) return `${name} holds ${env.branch}`
  return `${name} has no branch checked out`
}

/**
 * The connect sessions herdr lists for a project, by name: the cut's and the
 * Connect worktree button's both run as `worktree-<key>`, which herdr
 * lower-cases and suffixes (`worktree-proj-7`, `worktree-proj-7-2`).
 */
export function connectSessionsOut(projectKey: string, agentNames: Iterable<string>): string[] {
  const base = connectAgentName(projectKey).toLowerCase()
  return [...agentNames].filter((n) => n.toLowerCase() === base || new RegExp(`^${base}-\\d+$`).test(n.toLowerCase()))
}

/** Has a session stopped, by herdr's word for it? One that is asking hasn't: it waits on the operator. */
export const agentStopped = (status: string | undefined): boolean => status === 'idle' || status === 'done'

/** The connect session to tell about a slot, of those herdr lists (name → status): one at work, else the last started. null = none is out. */
export function connectSessionToTell(projectKey: string, byName: ReadonlyMap<string, string>): { agent: string; asking: boolean; stopped: boolean } | null {
  const out = connectSessionsOut(projectKey, byName.keys())
  const agent = out.find((a) => !agentStopped(byName.get(a))) ?? out.at(-1)
  if (!agent) return null
  const status = byName.get(agent)
  return { agent, asking: status === 'blocked', stopped: agentStopped(status) }
}

export type SlotConnectAction =
  /** A connect session is out: wait for it (this one). */
  | { kind: 'out'; agent: string }
  /** None is out and the gate never started one: start one. */
  | { kind: 'dispatch' }
  /** The gate's own session ended (or never started) without connecting: wait for the human — it is never started twice. */
  | { kind: 'gone' }
  /** herdr can't be asked: wait, start nothing. */
  | { kind: 'unknown' }

/** What the gate does about the connect session this tick. `out` null = herdr can't be asked. */
export function slotConnectAction(prev: SlotConnect | null, out: readonly string[] | null): SlotConnectAction {
  if (out === null) return { kind: 'unknown' }
  if (out.length) {
    const agent = prev?.agent && out.includes(prev.agent) ? prev.agent : out[0]!
    return { kind: 'out', agent }
  }
  return prev ? { kind: 'gone' } : { kind: 'dispatch' }
}

/** What a connect session's report that it can't connect did: `refused` = a waiting run took it; `late` = the run has moved on from that slot; `none` = no run is waiting for its slot. Only the first changes the run; on `none` the operator is told. */
export type SlotReport = 'refused' | 'late' | 'none'

/** The report's answer, in one sentence for the session that sent it. */
export function slotReportNote(report: SlotReport, projectKey: string, slot = ''): string {
  if (report === 'refused') return `${projectKey}'s run was waiting on this: its pause gives your reason, or it takes another slot. Stop here.`
  if (report === 'late') return `${projectKey}'s run has moved on from slot ${slot}: nothing was changed.`
  return `${projectKey} is not waiting for its slot: nothing was changed, and the operator was told.`
}

/**
 * The pause's detail — the reason, then where the connect stands and what
 * starts the run. `gone`: the gate's connect session is no longer listed;
 * `stopped`: it is, but has stopped for good (connectStopped);
 * `status`: herdr's word for the one out (`blocked` = asking the human).
 */
export function slotWaitDetail(
  reason: string,
  branch: string,
  connect: SlotConnect | null,
  opts: { gone?: boolean; stopped?: boolean; status?: string; starting?: boolean; holderRunning?: string } = {},
): string {
  const head = capital(reason)
  const starts = 'the run starts by itself once the link is recorded.'
  const press = 'press Connect worktree on the Overview tab'
  if (opts.holderRunning) return `${head}, and ${opts.holderRunning}'s run is on${connect?.why ? `. ${capital(connect.why)}` : ''} — no connect session is sent into it while that run lasts; ${starts}`
  if (connect?.why) return `${head}. ${capital(connect.why)} — ${press}; ${starts}`
  if (!connect) return `${head}. Nothing has been dispatched; ${starts}`
  if (opts.starting) return `${head}. Starting a connect session to put ${branch} there; ${starts}`
  if (opts.gone) return `${head}. The connect session ended without connecting it — ${press}; ${starts}`
  if (opts.stopped) return `${head}. The connect session (${connect.agent}) stopped without connecting ${branch} and didn't say why — look in its herdr pane, or ${press}; ${starts}`
  const asking = opts.status === 'blocked' ? ' — it is asking you in its herdr pane' : ''
  return `${head}. The connect session (${connect.agent}) is connecting ${branch} there${asking}; ${starts}`
}

// ── The connect session's orders ────────────────────────────────────────────

export interface SettledSlot {
  projectKey: string
  branch: string
  slotVar: string
  value: string
  /** The slot's name in the fleet. */
  name: string
  /** Who chose it, in words: "The operator chose", "jTicket took". */
  by: string
  /** What the slot holds now, and why switching it is fine ('' = nothing to say). */
  holds: string
  /** A run's slot wait started this connection: it asks nothing (connectDecideRule). Anything else's asks in its pane. */
  inRun?: boolean
  api?: string
}

/** What a slot holds now and why it may be switched — the sentence a worktree guide's own caution would otherwise stop on. `holder` = the project whose branch it holds, as the slot rules read it, and its tickets in progress by key. */
export function slotHandover(
  env: Pick<FleetEnvView, 'id' | 'name' | 'exists' | 'branch' | 'project' | 'ticket'>,
  holder: (Pick<SlotProject, 'done' | 'running' | 'shipped'> & { inProgress?: readonly string[] }) | null,
  landed = false,
): string {
  if (!env.exists) return `${env.name || env.id} isn't set up yet: set it up as the guide says.`
  const key = env.project?.key
  const work = holder?.inProgress ?? []
  if (key && holder && slotReleased({ ...holder, working: work.length > 0 })) {
    return holder.done
      ? `${key}, whose branch it holds, is done, so switching it is approved.`
      : `${key}, whose branch it holds, has shipped and that branch is pushed, so switching it is approved even though its PR may still be open.`
  }
  // Shipped, with work on it since: it hasn't let go of the slot, and the session is told so.
  if (key && holder?.shipped && work.length) return `${key}, whose branch it holds, has shipped, but work on it is in progress again (${work.join(', ')}): that branch stays as it is, only the checkout moves, and switching it is approved.`
  if (!key && env.ticket?.finished) return `${env.ticket.key}, whose branch it holds, is ${env.ticket.status}, so switching it is approved.`
  if (!key && landed) return `${env.branch}, the branch it holds, is already in the default branch, so switching it is approved.`
  if (env.branch) return `It holds ${env.branch}${key ? ` (${key}'s)` : ''}: that branch stays as it is, only the checkout moves, and switching it is approved.`
  return ''
}

/**
 * Added to the connect hand-off once the slot is settled: which one, and that
 * which one is not the session's to ask. When something else stops it, it asks
 * in its pane. One that a run's slot wait started (`inRun`) asks nothing: it
 * reports, and jTicket takes another slot or tells the operator.
 */
export function settledSlotText(s: SettledSlot): string {
  const url = `${s.api ?? 'http://localhost:43000'}/api/projects/${s.projectKey}/worktree`
  return [
    `The slot is settled, and this overrides the guide and everything above on choosing one: ${s.by} ${s.name} (${s.slotVar} = ${s.value}) for ${s.projectKey}. Switch it to ${s.branch}, in that slot and no other.`,
    s.holds,
    `Don't ask which slot to use or whether to switch it. If ${s.branch} is checked out in another worktree with nothing uncommitted, free it there first (git switch --detach).`,
    'Never discard, stash or commit changes you find.',
    s.inRun
      ? connectDecideRule(s.projectKey, s.value)
      : `If the slot has uncommitted changes, or anything else stops you, ask me in this pane with the AskUserQuestion tool: what stops it and the choices, your recommendation first. If it still can't be connected after that, POST ${url} with JSON {"blocked": "<one sentence: what stops it>", "slot": "${s.value}"} and stop.`,
  ].filter(Boolean).join(' ')
}

/**
 * Sent to a connect session already out, in place of starting a second one
 * (TICK-1853): the slot it connects to now. `settled` is settledSlotText, ''
 * when jTicket can't read the slot.
 */
export function connectUpdateText(s: { projectKey: string; branch: string; slotVar: string; value: string; settled: string; api?: string }): string {
  const api = s.api ?? 'http://localhost:43000'
  const slot = s.slotVar && s.value ? `, with ${s.slotVar} = ${s.value} now` : ''
  return [
    `jTicket was asked again to connect ${s.projectKey}'s ${s.branch}${slot}. You are its connect session, so no second one was started.`,
    `Let any switch or set-up you have running finish first. If ${s.branch} is connected there already, only record the link; else connect it there and record the link as before (POST ${api}/api/projects/${s.projectKey}/worktree).`,
    slot && `Check first that this still holds: when vars.${s.slotVar} of GET ${api}/api/projects/${s.projectKey} isn't ${s.value} any more, the link you recorded last has changed it and a run may be on there — leave the branch where it is and stop.`,
    s.settled,
  ].filter(Boolean).join(' ')
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
