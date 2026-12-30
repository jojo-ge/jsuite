// Cut, then connect: the second half of POST /api/projects/:id/integration-branch.
//
// The cut is git and jTicket does it — in the main clone, checked out nowhere.
// Where the branch then LIVES (which worktree, which long-lived environment)
// is the codebase's call, made by the 'worktree:connect' session following
// its worktree guide and the project's variables (app/utils/projectVars.ts).
// This dispatches that session (Sonnet 5.6 — CONNECT_MODEL) right after the
// cut, unless the caller said connect: false — so one press does both.
//
// It never fails the cut: the branch is cut and recorded either way, and when
// the session isn't started the answer's `why` says why (the Connect worktree
// button on the card is the retry).
//
// Choosing a slot connects too (TICK-1307): whoever sets or changes the slot
// variable — the Variables editor (connectOnSlotChange), Move on
// (server/utils/graphs.ts), the plan's readying step (assignSlot) — dispatches
// the same session, which reads the variables and the guide and decides; a
// branch checked out elsewhere doesn't skip it (cutConnectPlan).
import { guideSlotVar, isMainCheckout, slotNames, uncommittedFiles } from '../../app/utils/fleetSlots'
import { connectAgentName, gateForChosenSlot, settledSlotText, slotHandover, type SlotSettler } from '../../app/utils/slotGate'
import { cutConnectPlan, hasProjectVars, slotVarChanged, type ProjectVars } from '../../app/utils/projectVars'
import { connectDecideRule } from '../../app/utils/runDecisions'
import { isRecordOnlyMode } from '../../app/utils/reviewFindings'
import { connectOnce, tellConnectSession, type ToldConnect } from './connectLive'
import { runningGraphOf } from './graphLease'
import { mainCheckoutOf, readSlots, repoSlotVar, slotProject, ticketsInProgress } from './slotReads'
import type { Project, Store } from './store'

export interface CutConnectAnswer {
  /** A connect session is on it: started in herdr ('PROJ-n · worktree'), or already out and told the slot (`told`). */
  dispatched: boolean
  /** Why not, when one was wanted; '' when it was started or never wanted. */
  why: string
  agent: string | null
  /** No session was started: the project's live one, `agent`, was sent the slot (server/utils/connectLive.ts). */
  told?: true
  /** Nothing was tried, and the slot can be connected once what is in the way is gone (SlotInTheWay). */
  waits?: SlotInTheWay
}

/** What keeps a session out of a slot for now: another project's `run` on in it, or what only the `operator` clears — uncommitted changes, a reservation. */
export type SlotInTheWay = 'run' | 'operator'

/**
 * What the connect session is told about the slot its project's variable
 * names, now that it is settled (settledSlotText) — or why nothing is sent
 * into it. Both '' when there is no slot to speak of, or jTicket can't read it:
 * the session then goes by the guide and asks, as it always did. `waits` = the
 * refusal is only for as long as that is in the way. `inRun` = a run's slot
 * wait starts it: whatever is known of the slot, it is told to ask nothing.
 */
export async function settledConnect(store: Store, project: Project, by: SlotSettler = 'hand', inRun = false): Promise<{ text: string; refusal: string; waits?: SlotInTheWay }> {
  const slotVar = repoSlotVar(store, project.repo)
  const value = (project.vars?.[slotVar] ?? '').trim()
  const branch = project.integrationBranch.trim()
  const unread = { text: inRun ? connectDecideRule(project.key, value) : '', refusal: '' }
  if (!slotVar || !value || !branch) return unread
  const read = await readSlots(project.repo)
  const env = read.environments.find((e) => slotNames(e, value))
  if (!env) return unread
  const name = env.name || env.id
  const held = store.projects.find((p) => p.key === env.project?.key)
  const holder = held ? { ...slotProject(store, held), inProgress: ticketsInProgress(store).filter((t) => t.projectId === held.id).map((t) => t.key) } : null
  if (env.branch !== branch) {
    // Set by hand in the Variables editor, which takes any value: the main checkout is never switched to a build's branch.
    if (isMainCheckout(env, mainCheckoutOf(store, project.repo))) return { text: '', refusal: `${name} is the main checkout, which is never a slot` }
    if (env.reserved) return { text: '', refusal: `${name} is reserved on the Fleet page`, waits: 'operator' }
    if (holder?.running && holder.key !== project.key) return { text: '', refusal: `${name} holds ${holder.key}'s branch and its run is on`, waits: 'run' }
    if (env.dirty) return { text: '', refusal: `${name} has ${uncommittedFiles(env.dirty)}, and nothing is switched over them`, waits: 'operator' }
  }
  const graph = by === 'graph' ? runningGraphOf(store, project)?.graph.key : undefined
  return {
    refusal: '',
    text: settledSlotText({
      projectKey: project.key,
      branch,
      slotVar,
      value,
      name,
      by: graph ? `${graph}'s run uses` : by === 'jticket' ? 'jTicket took' : 'the operator chose',
      holds: env.branch === branch ? '' : slotHandover(env, holder, read.landed(env.branch)),
      inRun,
    }),
  }
}

/** `inRun`: the run's own slot wait asks for it (holdForSlot), so its session asks nothing; every other caller's asks in its pane. */
export async function connectAfterCut(store: Store, project: Project, asked: boolean | undefined, by: SlotSettler = 'hand', inRun = false): Promise<CutConnectAnswer> {
  const path = projectRepoPath(project)
  const branch = project.integrationBranch.trim()
  const repo = path ? findKnownRepo(store, path) : undefined

  // An adopted branch may be connected already — re-checked against git, like
  // GET /api/projects/:id/worktree, not taken from the record alone.
  let linked = false
  if (path && branch) {
    try {
      const entries = await listWorktrees(path)
      const link = repo?.worktreeLinks.find((l) => l.branch === branch) ?? null
      linked = linkState(link, entries, branch, entries[0]?.path ?? path).state === 'linked'
    } catch { /* unreadable worktree list — let the connect session find out */ }
  }

  const plan = cutConnectPlan({
    asked,
    hasVars: hasProjectVars(project.vars),
    hasGuide: !!repo?.worktreeGuide,
    linked,
  })
  if (!plan.dispatch) return { dispatched: false, why: plan.why, agent: null }
  // A build takes its slot when its run starts: a cut with none set, and nothing asked, connects nothing.
  const slotVar = repoSlotVar(store, project.repo)
  if (asked === undefined && project.mode === 'standard' && slotVar && repo?.fleet && !(project.vars?.[slotVar] ?? '').trim()) return { dispatched: false, why: '', agent: null }
  const settled = await settledConnect(store, project, by, inRun)
  if (settled.refusal) return { dispatched: false, why: settled.refusal, agent: null, ...(settled.waits ? { waits: settled.waits } : {}) }
  try {
    const res = await connectOnce(project, slotVar, settled.text, () => dispatchProjectSession(project, 'worktree', connectWorktreePrompt(store, project, settled.text), {
      agent: connectAgentName(project.key),
      model: CONNECT_MODEL,
    }))
    if (res.live) return res.live.why ? { dispatched: false, ...res.live } : { dispatched: true, ...res.live, told: true }
    return { dispatched: true, why: '', agent: res.started.agent }
  } catch (err: any) {
    const text = String(err?.statusMessage || err?.message || err).trim().slice(0, 300)
    return { dispatched: false, why: `the connect session could not start: ${text}`, agent: null }
  }
}

/** Send a connect session that is out the slot a waiting run has settled on since (server/utils/slotGate.ts). Something other than this run's wait started it (a session of its own is never sent another slot), so it still asks in its pane. null = none is out, or the slot can't be switched now. */
export async function tellSettledSlot(store: Store, project: Project, by?: SlotSettler): Promise<ToldConnect | null> {
  const settled = await settledConnect(store, project, by)
  return settled.refusal ? null : tellConnectSession(project, repoSlotVar(store, project.repo), settled.text)
}

/**
 * The Variables editor's connect (TICK-1307): when the PATCH set or changed
 * the codebase's slot variable (the one its worktree guide names) and the
 * project has an integration branch, dispatch the connect session. null when
 * there was nothing to connect: no slot variable changed, no branch yet (a
 * cut connects it), or a record-only project. Never throws — like the cut, the
 * save stands either way.
 */
export async function connectOnSlotChange(store: Store, project: Project, before: ProjectVars | null | undefined): Promise<CutConnectAnswer | null> {
  if (isRecordOnlyMode(project.mode) || !project.integrationBranch.trim()) return null
  const path = projectRepoPath(project)
  const repo = path ? findKnownRepo(store, path) : undefined
  if (!slotVarChanged(before, project.vars, guideSlotVar(repo?.worktreeGuide?.body))) return null
  return connectChosenSlot(store, project)
}

/**
 * Why a slot just chosen must not be connected now: the project's run is on,
 * and the connect session would move its integration branch under the run's
 * sessions and sweeps. null = connect. A run still held on its slot
 * (TICK-1308) has dispatched nothing — connecting is what it waits for.
 */
export function slotConnectRefusal(project: Pick<Project, 'key' | 'auto'>): string | null {
  if (project.auto?.enabled && !project.auto.slotGate) {
    return `${project.key}'s run is on, and the connect session would move its integration branch under it — press Connect worktree once the run ends`
  }
  return null
}

/**
 * A slot was chosen for a project whose branch is cut: connect it there. The
 * one entry every path that sets the slot goes through — the Variables editor
 * (connectOnSlotChange), Move on (server/utils/graphs.ts) and the plan's
 * readying step (assignSlot) — so the rules on the project's run hold for all
 * of them. Called right after the save that set the slot, on the same `store`.
 *
 * A project whose run is on is not moved under it: the answer says so, and
 * Connect worktree is the way once the run ends. A run still waiting for a slot
 * goes into this one, whatever its gate held for the old. When something is in
 * the way there (`waits`), it keeps no connect on its gate: its own check waits
 * for that to go and then starts the session (holdForSlot). Any other failure
 * is kept there, and is not tried again by itself.
 */
export async function connectChosenSlot(store: Store, project: Project): Promise<CutConnectAnswer> {
  const refusal = slotConnectRefusal(project)
  if (refusal) return { dispatched: false, why: refusal, agent: null }
  const gate = project.auto?.enabled ? project.auto.slotGate : null
  if (!gate) return connectAfterCut(store, project, true)

  // Claimed before the dispatch, so the run's own tick never sends a second session.
  const claim = { agent: connectAgentName(project.key).toLowerCase(), at: now(), why: '' }
  project.auto!.slotGate = gateForChosenSlot(gate, claim)
  saveStore(store)
  const answer = await connectAfterCut(store, project, true)
  const later = loadStore()
  const auto = later.projects.find((p) => p.id === project.id)?.auto
  if (auto?.slotGate?.connect?.at === claim.at) {
    const agent = answer.agent ?? claim.agent
    auto.slotGate = answer.waits
      ? { ...auto.slotGate, connect: null }
      : {
          ...auto.slotGate,
          connect: { ...claim, agent, ...(answer.dispatched ? { sent: auto.slotGate.settled } : {}), why: answer.dispatched ? '' : answer.why || 'the connect session was not started' },
          spent: (auto.slotGate.spent ?? []).filter((a) => a !== agent),
        }
    saveStore(later)
  }
  if (!answer.waits) return answer
  const then = answer.waits === 'run' ? `${project.key}'s run waits for that one to end, then connects by itself` : `sort that out and ${project.key}'s run connects by itself`
  return { ...answer, why: `${answer.why} — ${then}` }
}
