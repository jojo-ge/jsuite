// Give a build one of its codebase's slots, on the server. The slot rules —
// what a slot is, free / idle / held, how a value names one — are
// app/utils/fleetSlots.ts, read through readSlots (./slotReads.ts); this checks
// the value names a slot, sets it as the project's slot variable and connects
// the worktree.
//
// It knows nothing of who asked: the plan's readying step
// (server/utils/planReady.ts, POST …/ticket-plan/ready/slot) calls it for a
// build that starts now, and the integration-branch card for the slot picked
// with the cut. Move on into a later build (server/utils/graphs.ts)
// doesn't: it sets the variable against the slots its briefing just read and
// connects a branch already cut itself (TICK-1307). Both set it through
// setSlotVar, the one rule for putting a named slot into a project's
// variables, and connect through connectChosenSlot (refused while the run is on).
import { findSlot, unknownSlotProblem, type SlotChoice } from '../../app/utils/fleetSlots'
import { mergeProjectVars, projectVarKeyProblem } from '../../app/utils/projectVars'
import type { Project, Store } from './store'
import { connectChosenSlot } from './cutConnect'
import { readSlots } from './slotReads'

export interface AssignedSlot {
  /** The variable set, and the value stored in it ('1', not 'slot-1'). */
  slotVar: string
  value: string
}

/**
 * Set the slot `value` names — by value, environment id or name, held or
 * not — as `project`'s `choice.slotVar`, stored as the worktree guide reads
 * it ('1', not 'slot-1'). Mutates `project` (vars and updatedAt); the caller
 * saves. Reads nothing and throws nothing: a value that names no slot of
 * `choice`, or a variable the project can't hold, is the `problem`, and the
 * project is left as it was. The caller decides what a problem is — a 400
 * (assignSlot) or a warning flag (Move on).
 */
export function setSlotVar(
  project: Pick<Project, 'vars' | 'updatedAt'>,
  choice: SlotChoice,
  value: string,
): { slot: AssignedSlot; problem: '' } | { slot: null; problem: string } {
  const pick = findSlot(choice, value)
  const problem = unknownSlotProblem(choice, value)
  if (!pick || problem) return { slot: null, problem: problem || 'no slot named' }
  const merged = mergeProjectVars(project.vars, { [choice.slotVar]: pick.value })
  if (merged.problems.length) return { slot: null, problem: merged.problems[0]! }
  project.vars = merged.vars
  project.updatedAt = now()
  return { slot: { slotVar: choice.slotVar, value: pick.value }, problem: '' }
}

export interface SlotConnect {
  dispatched: boolean
  why: string
}

/**
 * Set `value` as `project`'s `slotVar` and, with `connect`, connect its
 * integration branch to a worktree through the cut-and-connect path.
 *
 * The value must name a slot of the project's codebase (readSlots: never its
 * main checkout, nor one reserved) — by value, environment id or name; a held
 * one is allowed, a human may pick one deliberately — and is stored as the
 * worktree guide reads it. The fleet is read first; the store is loaded after it (the read runs the codebase's
 * command, and others save meanwhile), the variable merged into the
 * project's vars and saved before the connect. `connect` is null when not
 * asked; asked with no integration branch, it says so rather than dispatching.
 *
 * 400: no slotVar, a bad variable name, one the worktree guide doesn't read
 * the slot from, or a value that names no slot; 409: the codebase has no slots
 * to pick from (readSlots' `why`, with `noFleetHint` appended, the caller's
 * word on what to do instead), or the project is gone.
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

  const read = await readSlots(target.repo)
  if (read.slotVar && read.slotVar !== slotVar) throw createError({ statusCode: 400, statusMessage: `the worktree guide reads the slot from ${read.slotVar}, not ${slotVar}` })
  const store = loadStore()
  const choice = read.choose(store, { exclude: target.key })
  if (!choice) {
    const hint = opts.noFleetHint?.trim()
    throw createError({ statusCode: 409, statusMessage: `${read.why}${hint ? ` — ${hint}` : ''}` })
  }
  // Checked before the project is looked up, so a value that names no slot is
  // a 400 whether or not the project is still there.
  const unknown = unknownSlotProblem(choice, value)
  if (unknown) throw createError({ statusCode: 400, statusMessage: unknown })

  const project = store.projects.find((p) => p.id === target.id)
  if (!project) throw createError({ statusCode: 409, statusMessage: `${target.key} is gone` })
  const { slot, problem } = setSlotVar(project, choice, value)
  if (!slot) throw createError({ statusCode: 400, statusMessage: problem })
  saveStore(store)

  let connect: SlotConnect | null = null
  if (opts.connect) {
    if (!project.integrationBranch.trim()) connect = { dispatched: false, why: `${project.key} has no integration branch to connect` }
    else {
      const answer = await connectChosenSlot(store, project)
      connect = { dispatched: answer.dispatched, why: answer.why }
    }
  }
  return { slot, connect }
}
