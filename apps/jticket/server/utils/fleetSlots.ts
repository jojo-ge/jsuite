// Give a build one of its codebase's slots, on the server. The slot rules —
// what a slot is, free / idle / held, how a value names one — are
// app/utils/fleetSlots.ts; this reads the fleet, checks the value names a
// slot, sets it as the project's slot variable and connects the worktree.
//
// It knows nothing of who asked: the plan's readying step
// (server/utils/planReady.ts, POST …/ticket-plan/ready/slot) calls it for a
// build that starts now. Move on into a later build (server/utils/graphs.ts)
// doesn't: it sets the variable itself, against the slots its briefing just
// read, and connects nothing.
import { findSlot, slotCandidates, unknownSlotProblem, type SlotProject } from '../../app/utils/fleetSlots'
import { mergeProjectVars, projectVarKeyProblem } from '../../app/utils/projectVars'
import type { Project, Store } from './store'
import { connectAfterCut } from './cutConnect'

/** A codebase's projects as the slot rules read them: each one's key, whether it is done, and its variables — the reservations. */
export function slotProjects(store: Pick<Store, 'projects'>, repo: string): SlotProject[] {
  return store.projects.filter((p) => p.repo === repo).map((p) => ({ key: p.key, done: !!p.doneAt, vars: p.vars ?? null }))
}

export interface AssignedSlot {
  /** The variable set, and the value stored in it ('1', not 'slot-1'). */
  slotVar: string
  value: string
}

export interface SlotConnect {
  dispatched: boolean
  why: string
}

/**
 * Set `value` as `project`'s `slotVar` and, with `connect`, connect its
 * integration branch to a worktree through the cut-and-connect path.
 *
 * The value must name a slot of the project's codebase — by value,
 * environment id or name; a held one is allowed, a human may pick one
 * deliberately — and is stored as the worktree guide reads it. The fleet is
 * read first; the store is loaded after it (the read runs the codebase's
 * command, and others save meanwhile), the variable merged into the
 * project's vars and saved before the connect. `connect` is null when not
 * asked; asked with no integration branch, it says so rather than dispatching.
 *
 * 400: no slotVar, a bad variable name, or a value that names no slot; 409:
 * the codebase has no fleet record (jTicket knows none of its slots —
 * `noFleetHint` is appended, the caller's word on what to do instead), or
 * the project is gone.
 */
export async function assignSlot(
  target: Pick<Project, 'id' | 'key' | 'repo'>,
  opts: { slotVar: string; value: string; connect: boolean; noFleetHint?: string },
): Promise<{ slot: AssignedSlot; connect: SlotConnect | null }> {
  const slotVar = opts.slotVar.trim()
  if (!slotVar) throw createError({ statusCode: 400, statusMessage: 'slotVar names the project variable the worktree guide reads the slot from' })
  const varProblem = projectVarKeyProblem(slotVar)
  if (varProblem) throw createError({ statusCode: 400, statusMessage: varProblem })
  const value = opts.value.trim()
  if (!value) throw createError({ statusCode: 400, statusMessage: 'value names the slot to set' })

  const fleet = await getFleet(resolveRepoDir(target.repo))
  if (fleet.source !== 'contract') {
    const hint = opts.noFleetHint?.trim()
    throw createError({ statusCode: 409, statusMessage: `the codebase has no fleet record, so jTicket knows none of its slots${hint ? ` — ${hint}` : ''}` })
  }
  const choice = slotCandidates(fleet.environments, [], slotVar)
  const unknown = unknownSlotProblem(choice, value)
  if (unknown) throw createError({ statusCode: 400, statusMessage: unknown })
  // Stored as the guide reads it ('1', not 'slot-1'), whichever way it was named.
  const slotValue = findSlot(choice, value)!.value

  const store = loadStore()
  const project = store.projects.find((p) => p.id === target.id)
  if (!project) throw createError({ statusCode: 409, statusMessage: `${target.key} is gone` })
  const merged = mergeProjectVars(project.vars, { [slotVar]: slotValue })
  if (merged.problems.length) throw createError({ statusCode: 400, statusMessage: merged.problems[0] })
  project.vars = merged.vars
  project.updatedAt = now()
  saveStore(store)

  let connect: SlotConnect | null = null
  if (opts.connect) {
    if (!project.integrationBranch.trim()) connect = { dispatched: false, why: `${project.key} has no integration branch to connect` }
    else {
      const answer = await connectAfterCut(store, project, true)
      connect = { dispatched: answer.dispatched, why: answer.why }
    }
  }
  return { slot: { slotVar, value: slotValue }, connect }
}
