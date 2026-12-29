// The engine's slot check before a run's first dispatch (TICK-1308; the rule
// is app/utils/slotGate.ts). advanceAutoLoop asks holdForSlot while
// `auto.slotGate` is set: true = hold this tick, dispatch nothing.
//
// It settles the run's slot first (settleSlot): the one set by hand, the next
// one available, or the graph's. A slot that can't be used after all — found
// with uncommitted changes, or reported so by its connect session (POST …/worktree
// {blocked}) — is refused and another is settled; one set by hand is the
// operator's to sort out, and so is a run with no slot left it wasn't refused:
// the run says so.
//
// Holding pauses the run with reason 'waiting-slot' (the strip, Running and
// the notifier read it off the pause), makes sure a connect session is out —
// one already out is waited on, else the gate starts one through the cut's
// own connectAfterCut (which tells one that has stopped, rather than start a second), once per run, and never into a slot whose holder's run
// is on in it (slotProject: one that shipped and still waits for a slot itself holds none) — and reads the fleet again while it holds (at most every
// HELD_FLEET_MS), so the run starts once the slot holds the branch. The connect
// session's POST /api/projects/:id/worktree records the link the gate also
// accepts, and nudges a tick straight away.
//
// Never throws: a fleet or herdr read that fails holds nothing it can't see.
import { liveLinks, samePath } from '../../app/utils/fleet'
import { guideSlotVar, slotNames, slotsTaken, uncommittedFiles } from '../../app/utils/fleetSlots'
import { graphUrl } from '../../app/utils/graphs'
import { agentStopped, connectAgentName, connectSessionsOut, connectStopped, environmentAt, gateForSentConnect, noSlotLeftDetail, refusedSlots, refuseSlot, setByHand, SLOT_DETAIL_MAX, slotConnectAction, slotGateVerdict, slotWaitDetail, type SlotConnect, type SlotGateState, type SlotReport } from '../../app/utils/slotGate'
import { findByRef } from './ids'
import { projectRepoPath } from './codebases'
import { dropRefusedSlot, placeInSlot, runningGraphOf, setSlotVar, takeGraphSlot } from './graphLease'
import { notifyNow } from './notify'
import { readSlots, realOr, repoSlotVar, slotProject } from './slotReads'
import type { Project } from './store'

/** A fleet read held for longer than this lets the run start: the gate never stalls a run on a hung state command. */
const FLEET_READ_MS = 20_000
/** How old a fleet read a held run may reuse: the state command runs at most this often for it, not every tick. */
const HELD_FLEET_MS = 15_000

const within = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    p.then(
      (v) => { clearTimeout(timer); resolve(v) },
      () => { clearTimeout(timer); resolve(fallback) },
    )
  })

/** Pass the gate: the run goes on to its first step, and a slot pause comes off. */
function passGate(projectId: string): void {
  const store = loadStore()
  const project = findByRef(store.projects, projectId)
  if (!project?.auto?.slotGate) return
  dropRefusedSlot(store, project)
  project.auto.slotGate = null
  if (project.auto.paused?.reason === 'waiting-slot') project.auto.paused = null
  project.updatedAt = now()
  saveStore(store)
}

/** Tell the operator a run goes into another slot than expected: nothing for them to do. */
const tellSlot = (title: string, subtitle: string, why: string, group: string, path: string): void =>
  notifyNow([{ category: 'run', title, subtitle, body: `${why}. Nothing was thrown away.`, group, attention: false, click: { path } }])

/** A graph's run went to another slot than it would have. */
export const tellSlotMove = (graph: { key: string; title: string }, project: string, name: string, moved: string): void =>
  tellSlot(`${graph.key} moved to ${name}`, graph.title || graph.key, `${project} runs there instead — ${moved}`, `graph-${graph.key}`, graphUrl(graph.key))

/** One build goes into another slot than the one set on it by hand, or the one jTicket took before. */
const tellSlotSwap = (project: Project, name: string, why: string): void =>
  tellSlot(`${project.key} runs in ${name}`, project.title || project.key, why, `project-${project.key}`, `/projects/${project.key}`)

/**
 * Settle which slot the run goes into, when it isn't yet. 'go' = settled, or
 * there is nothing to settle and the check below reads the variable as it is;
 * 'hold' = none to be had yet; 'pass' = the branch lives outside the slots
 * already, and stays there.
 */
async function settleSlot(project: Project, slotVar: string, path: string): Promise<'go' | 'hold' | 'pass'> {
  const gate = project.auto!.slotGate!
  const branch = project.integrationBranch.trim()
  if (gate.settled || project.mode !== 'standard' || !slotVar || !branch || !path) return 'go'
  const value = (project.vars?.[slotVar] ?? '').trim()
  const inGraph = !!runningGraphOf(loadStore(), project)
  if (value && !gate.released && !inGraph && setByHand(gate)) {
    const store = loadStore()
    const fresh = store.projects.find((p) => p.id === project.id)
    if (fresh?.auto?.enabled && fresh.auto.slotGate) {
      placeInSlot(store, fresh, { slotVar, value }, { by: 'hand' })
      saveStore(store)
    }
    return 'go'
  }
  const read = await readSlots(project.repo, project.auto!.paused?.reason === 'waiting-slot' ? HELD_FLEET_MS : 1_500)
  // Slots jTicket can't read hold nothing back: the run starts where it is.
  if (read.why) return 'go'
  if (!value && !inGraph) {
    const at = (await listWorktrees(path)).find((w) => w.branch === branch)?.path
    if (at) {
      // A worktree inside the main checkout's directory is in no slot, so it stays; the main checkout itself is nowhere to stay.
      const home = environmentAt(read.environments, at)
      const inSlot = !!home && !!read.choose(loadStore())?.slots.some((s) => s.env === home.id)
      const inMain = !!home && samePath(home.dir, at)
      if (!inSlot && !inMain) return 'pass'
    }
  }

  // Its branch was linked since the last slot was refused, while the fleet couldn't be read (recordSlotUsed): placed now.
  const refusedAt = gate.refused?.at(-1)?.at
  const link = refusedAt ? findKnownRepo(loadStore(), path)?.worktreeLinks.find((l) => l.branch === branch && l.linkedAt > refusedAt) : undefined
  const linked = link ? liveLinks([link], await listWorktrees(path))[0] : undefined
  if (linked) await recordSlotUsed(project.id, linked.path)

  const agents = inGraph ? await herdrAgents() : null
  // Picked and saved in one go, on the store as it is now: two runs starting together never take the same slot.
  const store = loadStore()
  const fresh = store.projects.find((p) => p.id === project.id)
  if (!fresh?.auto?.enabled || !fresh.auto.slotGate) return 'go'
  // Settled while the fleet was read: by hand, or by the link its connect session posted.
  if (fresh.auto.slotGate.settled) return 'go'
  // Put in its slot (placeInSlot settled the gate): no session is connecting it there yet.
  const settled = () => {
    fresh.auto!.slotGate = { ...fresh.auto!.slotGate!, connect: null, stuck: false }
    saveStore(store)
  }
  const refused = fresh.auto.slotGate.refused ?? []
  const hit = runningGraphOf(store, fresh)
  if (hit) {
    const chosen = fresh.auto.slotGate.by === 'hand' ? (fresh.vars?.[slotVar] ?? '').trim() : ''
    const pick = takeGraphSlot(store, hit.graph, hit.node.id, read, { refused, agents })
    if (!pick) return 'go'
    if (pick.kind === 'take') {
      settled()
      const over = chosen && chosen !== pick.value ? `slot ${chosen} was set on it by hand, but ${hit.graph.key}'s run keeps its builds in its own slots` : ''
      if (pick.moved) tellSlotMove(hit.graph, fresh.key, pick.name, [pick.moved, over].filter(Boolean).join('; '))
      else if (over) tellSlotSwap(fresh, pick.name, over.replace(/^s/, 'S'))
      return 'go'
    }
    writeHold(project.id, null, `Waiting for one of ${hit.graph.key}'s slots: ${pick.why}. ${pick.kind === 'stuck' ? `Pick another on ${hit.graph.key}'s page, or clear that one; the` : 'The'} run starts by itself then.`, pick.kind === 'stuck')
    return 'hold'
  }
  const choice = read.choose(store, { exclude: fresh.key })
  if (!choice?.slots.length) return 'go'
  const open = choice.slots.filter((s) => !refused.some((r) => r.value === s.value))
  const free = open.filter((s) => !s.block)
  // Where its branch still is, what is in it is its own; else where it was; else the next one.
  const pick = open.find((s) => s.holder === fresh.key && ['', 'dirty', 'sandboxes'].includes(s.block)) ?? free.find((s) => s.value === value) ?? free[0]
  if (!pick) {
    // A slot it was refused is never tried again, and a reserved one is the operator's: with no other, none coming free starts it.
    if (refused.length && open.every((s) => s.block === 'reserved')) {
      writeHold(project.id, null, noSlotLeftDetail(fresh.key, slotVar, choice.slots, refused), true)
      return 'hold'
    }
    const also = refused.map((r) => `slot ${r.value}: ${r.why}`).filter((t) => !slotsTaken(choice).includes(t))
    writeHold(project.id, null, `Waiting for a slot: every one is taken (${[slotsTaken(choice), ...also].filter(Boolean).join('; ')}). The run starts by itself when one comes free.`)
    return 'hold'
  }
  if (!setSlotVar(store, fresh, choice, pick.value, { by: 'jticket' }).slot) return 'go'
  settled()
  // It was refused one before this: said, as a graph's move is.
  const last = refused.at(-1)
  if (last) tellSlotSwap(fresh, pick.name, `It could not use ${choice.slots.find((s) => s.value === last.value)?.name ?? `slot ${last.value}`} — ${last.why}`)
  return 'go'
}

export async function holdForSlot(projectId: string): Promise<boolean> {
  try {
    let store = loadStore()
    let project = findByRef(store.projects, projectId)
    if (!project || !project.auto?.enabled || !project.auto.slotGate) return false
    // A queue run (Run research, Grill Figure-outs) is branchless: no slot to wait for.
    if (project.auto.queue) {
      passGate(projectId)
      return false
    }

    const path = projectRepoPath(project)
    const repo = path ? findKnownRepo(store, path) : undefined
    const slotVar = guideSlotVar(repo?.worktreeGuide?.body)
    const settled = await settleSlot(project, slotVar, path)
    if (settled === 'hold') return true
    if (settled === 'pass') {
      passGate(projectId)
      return false
    }
    store = loadStore()
    project = findByRef(store.projects, projectId)
    const auto = project?.auto
    if (!project || !auto?.enabled || !auto.slotGate) return false
    // Still no slot in place of a refused one: the slots can't be read, which holds nothing back — nor is anyone sent to that one again.
    if (refusedSlots(auto.slotGate).length) {
      passGate(projectId)
      return false
    }

    const gate = auto.slotGate
    const value = (project.vars?.[slotVar] ?? '').trim()
    const branch = project.integrationBranch.trim()
    // Only a project with a slot variable set pays for a fleet read.
    const held = auto.paused?.reason === 'waiting-slot'
    const fleet = slotVar && value && branch && path ? await within(getFleet(path, held ? HELD_FLEET_MS : 1_500), FLEET_READ_MS, null) : null
    // The link counts only while git still has the branch in that directory: a slot switched since is not this project's.
    const link = repo?.worktreeLinks.find((l) => l.branch === branch)
    const linkPath = link && fleet && path ? (liveLinks([link], await listWorktrees(path))[0]?.path ?? '') : ''
    const verdict = slotGateVerdict({ slotVar, value, branch, fleet, linkPath })
    if (verdict.kind === 'start') {
      passGate(projectId)
      return false
    }

    // Hold. A slot under another project's live run is not connected over: wait for that run. One that only waits for
    // a slot itself, its branch left here when it shipped, has let go of this one: two such would wait on each other.
    const holder = verdict.holder ? store.projects.find((p) => p.key === verdict.holder) : undefined
    if (holder && holder.id !== project.id && slotProject(store, holder).running) {
      writeHold(projectId, undefined, slotWaitDetail(verdict.reason, branch, gate.connect, { holderRunning: holder.key }))
      return true
    }
    // Nothing is switched under uncommitted changes, or in a slot the operator reserved.
    const env = fleet!.environments.find((e) => slotNames(e, value))!
    const dirty = typeof env.dirty === 'number' ? env.dirty : 0
    const why = env.reserved ? 'it is reserved on the Fleet page' : dirty ? `${uncommittedFiles(dirty)} in it` : ''
    if (why && !gate.connect) {
      // Another slot chosen while this tick was reading the fleet: that one is not what is wrong here.
      if (!gateStands(projectId, gate, gate.connect)) return true
      if (setByHand(gate)) writeHold(projectId, null, `${env.name || env.id}, set on ${project.key}, can't be switched to ${branch}: ${why}. Sort that out or set another ${slotVar}; the run starts by itself then.`, true)
      else writeGate(projectId, (g) => refuseSlot(g, value, why, now()))
      return true
    }
    // Make sure a connect session is out — started at most once for each slot.
    const byName = await herdrAgents()
    // A slot set by hand, or a report from the session, while this tick was reading: what it says now stands, and the next tick reads it.
    if (!gateStands(projectId, gate, gate.connect)) return true
    // A stopped session is only waited on as this gate's own: once that one has said why it failed, a leftover beside it is not connecting anything.
    const own = (name: string) => !!gate.connect && (!gate.connect.why || name === gate.connect.agent)
    const working = (name: string) => own(name) || !agentStopped(byName?.get(name))
    const out = byName ? connectSessionsOut(project.key, byName.keys()).filter((a) => !gate.spent?.includes(a) && working(a)) : null
    const action = slotConnectAction(gate.connect, out)
    let connect: SlotConnect | null = gate.connect
    /** The connect this tick has on the gate. */
    let saved = connect
    let status = ''
    if (action.kind === 'out') {
      status = byName?.get(action.agent) ?? ''
      const since = connect?.agent === action.agent ? connect.idleSince : ''
      connect = { agent: action.agent, at: connect?.at || now(), why: '', ...(connect?.sent ? { sent: connect.sent } : {}), ...(agentStopped(status) ? { idleSince: since || now() } : {}) }
      // It was sent to another slot, or to none: tell it this one, once — after its question, when it is asking one.
      if (connect.sent !== value && status !== 'blocked') {
        // Told now, so how long it had been stopped before starts over.
        saved = connect = { agent: connect.agent, at: connect.at, why: '', sent: value }
        writeGate(projectId, (g) => ({ ...g, connect }))
        const told = await tellSettledSlot(loadStore(), project, gate.by)
        if (told?.why) console.error(`[jticket] ${told.why}`)
      }
    } else if (action.kind === 'dispatch') {
      // Claim, then act: recorded before the dispatch, so a second tick — or a restart — never starts a second one.
      const claim = { agent: connectAgentName(project.key).toLowerCase(), at: now(), why: '', sent: value }
      saved = connect = claim
      writeHold(projectId, connect, slotWaitDetail(verdict.reason, branch, connect, { starting: true }))
      const answer = await connectAfterCut(loadStore(), project, true, gate.by, true)
      const agent = answer.agent ?? claim.agent
      // Something came in the way since the check above: nothing was tried, so the claim comes off and a later tick starts one.
      if (answer.waits) connect = null
      else connect = answer.dispatched ? { ...claim, agent } : { agent, at: claim.at, why: answer.why || 'the connect session was not started' }
      // The session the answer names is the one to wait on now: a name herdr handed out again, or one still out that couldn't be told yet.
      if (answer.agent && gateStands(projectId, gate, saved)) writeGate(projectId, (g) => ({ ...g, spent: (g.spent ?? []).filter((a) => a !== agent) }))
    }
    if (!gateStands(projectId, gate, saved)) return true
    // Seen stopped this tick too: with herdr unreadable, nobody knows.
    const stopped = agentStopped(status) && connectStopped(connect, Date.now())
    const gone = action.kind === 'gone'
    writeHold(projectId, connect, slotWaitDetail(verdict.reason, branch, connect, { gone, stopped, status }), !!connect?.why || gone || stopped || status === 'blocked')
    return true
  } catch (err) {
    // An unexpected failure holds nothing: the run starts as it did before the gate.
    console.error(`[jticket] slot check failed for ${projectId}:`, err)
    passGate(projectId)
    return false
  }
}

/** Is the gate still as this tick left it — on the slot it read, with the connect it last saved? */
function gateStands(projectId: string, read: SlotGateState, connect: SlotConnect | null): boolean {
  const gate = findByRef(loadStore().projects, projectId)?.auto?.slotGate
  return !!gate && gate.settled === read.settled && gate.connect?.at === connect?.at && gate.connect?.why === connect?.why
}

/** Change the gate under a fresh store. */
function writeGate(projectId: string, fn: (gate: SlotGateState) => SlotGateState): void {
  const store = loadStore()
  const project = findByRef(store.projects, projectId)
  if (!project?.auto?.enabled || !project.auto.slotGate) return
  project.auto.slotGate = fn(project.auto.slotGate)
  project.updatedAt = now()
  saveStore(store)
}

/** Record the hold: the connect it waits on (undefined = as saved: one written during this tick's reads stands), and the pause (its `at` kept while it stays a slot wait). `stuck` = only the operator can help. */
function writeHold(projectId: string, connect: SlotConnect | null | undefined, detail: string, stuck = false): void {
  const store = loadStore()
  const project = findByRef(store.projects, projectId)
  const auto = project?.auto
  if (!project || !auto?.enabled || !auto.slotGate) return
  const same = auto.paused?.reason === 'waiting-slot'
  const { stuck: was, ...gate } = auto.slotGate
  if (connect === undefined) connect = gate.connect
  const sameConnect = JSON.stringify(gate.connect) === JSON.stringify(connect)
  if (same && auto.paused!.detail === detail && sameConnect && !!was === stuck) return
  auto.slotGate = { ...gate, connect, ...(stuck ? { stuck } : {}) }
  auto.paused = { reason: 'waiting-slot', detail: detail.slice(0, SLOT_DETAIL_MAX), at: same ? auto.paused!.at : now() }
  project.updatedAt = now()
  saveStore(store)
}

/** The connect session says it can't: the slot is refused (unless it names one, `slot`, the run has moved on from), and the run settles another — or tells the operator, when it was set by hand, its reason in the pause for as long as no other session is out. */
export function slotBlocked(projectId: string, why: string, slot = ''): SlotReport {
  const store = loadStore()
  const project = findByRef(store.projects, projectId)
  const auto = project?.auto
  if (!project || !auto?.enabled || !auto.slotGate) return 'none'
  const settled = auto.slotGate.settled || (project.vars?.[repoSlotVar(store, project.repo)] ?? '').trim()
  if (slot && settled && slot !== settled) return 'late'
  auto.slotGate = refuseSlot(auto.slotGate, settled, why, now())
  project.updatedAt = now()
  saveStore(store)
  return 'refused'
}

/** Connect worktree has a session on the project's slot: a run waiting for that slot waits on it (gateForSentConnect). A run between slots — refused one, no other settled — goes on looking. */
export function connectSentAgain(projectId: string, agent: string): void {
  const store = loadStore()
  const project = findByRef(store.projects, projectId)
  const value = project ? (project.vars?.[repoSlotVar(store, project.repo)] ?? '').trim() : ''
  if (value) writeGate(projectId, (g) => (refusedSlots(g).length ? g : gateForSentConnect(g, value, agent, now())))
}

export interface SlotRecorded {
  slotVar: string
  /** What the variable said before ('' = nothing). */
  was: string
  value: string
  /** The change in one sentence, for the session that posted the link. */
  note: string
}

/** A branch was connected at `path`: the slot that is in is what the project's slot variable says from now on — and a graph's run it is a build of goes on there (placeInSlot). A run that was refused that very slot goes on there. Answers the change, or null: the variable is left alone when it said so already, when the path isn't in a slot, or when the fleet can't be read. */
export async function recordSlotUsed(projectId: string, path: string): Promise<SlotRecorded | null> {
  const before = loadStore().projects.find((p) => p.id === projectId)
  if (!before || before.mode !== 'standard') return null
  const read = await readSlots(before.repo, HELD_FLEET_MS)
  const env = environmentAt(read.environments, realOr(path))
  if (!env) return null
  const store = loadStore()
  const project = store.projects.find((p) => p.id === projectId)
  const slot = read.choose(store, { exclude: before.key })?.slots.find((s) => s.env === env.id)
  const was = (project?.vars?.[read.slotVar] ?? '').trim()
  if (!project || !slot || (was === slot.value && !refusedSlots(project.auto?.slotGate).includes(was))) return null
  placeInSlot(store, project, { slotVar: read.slotVar, value: slot.value })
  saveStore(store)
  if (was === slot.value) return null
  return { slotVar: read.slotVar, was, value: slot.value, note: `The link is in ${slot.name}, so ${project.key}'s ${read.slotVar} is now ${slot.value} (${was ? `it was ${was}` : 'it was not set'}).` }
}
