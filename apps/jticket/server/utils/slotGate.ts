// The engine's slot check before a run's first dispatch (TICK-1308; the rule
// is app/utils/slotGate.ts). advanceAutoLoop asks holdForSlot while
// `auto.slotGate` is set: true = hold this tick, dispatch nothing.
//
// Holding pauses the run with reason 'waiting-slot' (the strip, Running and
// the notifier read it off the pause), makes sure a connect session is out —
// one already out is waited on, else the gate starts one through the cut's
// own connectAfterCut, once per run, and never into a slot whose holder's run
// is on — and reads the fleet again while it holds (at most every
// HELD_FLEET_MS), so the run starts once the slot holds the branch. The connect
// session's POST /api/projects/:id/worktree records the link the gate also
// accepts, and nudges a tick straight away.
//
// Never throws: a fleet or herdr read that fails holds nothing it can't see.
import { liveLinks } from '../../app/utils/fleet'
import { guideSlotVar } from '../../app/utils/fleetSlots'
import { connectAgentName, connectSessionsOut, slotConnectAction, slotGateVerdict, slotWaitDetail, type SlotConnect } from '../../app/utils/slotGate'
import { findByRef } from './ids'
import { projectRepoPath } from './codebases'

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
  project.auto.slotGate = null
  if (project.auto.paused?.reason === 'waiting-slot') project.auto.paused = null
  project.updatedAt = now()
  saveStore(store)
}

export async function holdForSlot(projectId: string): Promise<boolean> {
  try {
    const store = loadStore()
    const project = findByRef(store.projects, projectId)
    const auto = project?.auto
    if (!project || !auto?.enabled || !auto.slotGate) return false
    // A queue run (Run research, Grill Figure-outs) is branchless: no slot to wait for.
    if (auto.queue) {
      passGate(projectId)
      return false
    }

    const path = projectRepoPath(project)
    const repo = path ? findKnownRepo(store, path) : undefined
    const slotVar = guideSlotVar(repo?.worktreeGuide?.body)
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

    // Hold. A slot under another project's live run is not connected over: wait for that run.
    const holder = verdict.holder ? store.projects.find((p) => p.key === verdict.holder) : undefined
    if (holder?.auto?.enabled && holder.id !== project.id) {
      writeHold(projectId, auto.slotGate.connect, slotWaitDetail(verdict.reason, branch, auto.slotGate.connect, { holderRunning: holder.key }))
      return true
    }
    // Make sure a connect session is out — started at most once by the gate.
    const byName = await herdrAgents()
    const out = byName ? connectSessionsOut(project.key, byName.keys()) : null
    const action = slotConnectAction(auto.slotGate.connect, out)
    let connect: SlotConnect | null = auto.slotGate.connect
    let status = ''
    if (action.kind === 'out') {
      connect = { agent: action.agent, at: connect?.at || now(), why: '' }
      status = byName?.get(action.agent) ?? ''
    } else if (action.kind === 'dispatch') {
      // Claim, then act: recorded before the dispatch, so a second tick — or a restart — never starts a second one.
      connect = { agent: connectAgentName(project.key).toLowerCase(), at: now(), why: '' }
      writeHold(projectId, connect, slotWaitDetail(verdict.reason, branch, connect, { starting: true }))
      const answer = await connectAfterCut(loadStore(), project, true)
      connect = answer.dispatched ? { ...connect, agent: answer.agent ?? connect.agent } : { ...connect, why: answer.why || 'the connect session was not started' }
    }
    writeHold(projectId, connect, slotWaitDetail(verdict.reason, branch, connect, { gone: action.kind === 'gone', status }))
    return true
  } catch (err) {
    // An unexpected failure holds nothing: the run starts as it did before the gate.
    console.error(`[jticket] slot check failed for ${projectId}:`, err)
    passGate(projectId)
    return false
  }
}

/** Record the hold: the connect it waits on, and the pause (its `at` kept while it stays a slot wait). */
function writeHold(projectId: string, connect: SlotConnect | null, detail: string): void {
  const store = loadStore()
  const project = findByRef(store.projects, projectId)
  const auto = project?.auto
  if (!project || !auto?.enabled || !auto.slotGate) return
  const same = auto.paused?.reason === 'waiting-slot'
  const sameConnect = JSON.stringify(auto.slotGate.connect) === JSON.stringify(connect)
  if (same && auto.paused!.detail === detail && sameConnect) return
  auto.slotGate = { connect }
  auto.paused = { reason: 'waiting-slot', detail: detail.slice(0, 500), at: same ? auto.paused!.at : now() }
  project.updatedAt = now()
  saveStore(store)
}
