// The claude models jTicket pins its herdr sessions to. Only the auto loop
// pins — a hand dispatch still runs whatever the claude CLI defaults to.
import { PLAN_MODELS, type PlanModel } from '../../app/utils/runPlan'

/** Auto-loop implementation and fix sessions — the latest Opus. */
export const IMPLEMENT_MODEL = process.env.JTICKET_IMPLEMENT_MODEL?.trim() || 'claude-opus-5-6'

/** Auto-loop merge sweeps — Sonnet 5.6 at high effort: rebasing, POSTing merges, then the check of the merged tip (up to the full gate). */
export const MERGE_MODEL = process.env.JTICKET_MERGE_MODEL?.trim() || 'claude-sonnet-5-6'
export const MERGE_EFFORT = process.env.JTICKET_MERGE_EFFORT?.trim() || 'high'

/** A research run's sessions (Run research) — Opus 5.6 at high effort: each reads sources and judges what they establish. */
export const RESEARCH_MODEL = process.env.JTICKET_RESEARCH_MODEL?.trim() || 'claude-opus-5-6'
export const RESEARCH_EFFORT = process.env.JTICKET_RESEARCH_EFFORT?.trim() || 'high'

/** The auto loop's outcome report — the latest Opus: it reads the project's code and explains it. */
export const REPORT_MODEL = process.env.JTICKET_REPORT_MODEL?.trim() || 'claude-opus-5-6'

/** A run plan's slice reports — Opus at medium effort: facts off a diff and a few docs, nothing to reason out. */
export const SLICE_MODEL = process.env.JTICKET_SLICE_MODEL?.trim() || 'claude-opus-5-6'
export const SLICE_EFFORT = process.env.JTICKET_SLICE_EFFORT?.trim() || 'medium'

/** Orchestrated auto loops — one session per phase that runs the tickets through subagents (Opus unless the run says otherwise). */
export const ORCHESTRATE_MODEL = process.env.JTICKET_ORCHESTRATE_MODEL?.trim() || 'claude-fable-5-2'

/**
 * The CLI model id a run's chosen model pins its sessions to. Opus and Fable
 * go through the env pins above, so JTICKET_*_MODEL still wins for them.
 */
export function modelIdFor(model: PlanModel): string {
  if (model === 'opus') return IMPLEMENT_MODEL
  if (model === 'fable') return ORCHESTRATE_MODEL
  return PLAN_MODELS[model].id
}

/** The Run setup tab's Build button — one Fable 5.2 session at high effort reads the project and writes its run plan. */
export const RUNPLAN_MODEL = process.env.JTICKET_RUNPLAN_MODEL?.trim() || 'claude-fable-5-2'
export const RUNPLAN_EFFORT = process.env.JTICKET_RUNPLAN_EFFORT?.trim() || 'high'

/** The questions before a graph's run — Opus 5.6 at high effort: it judges what words can settle, and recommends an answer to each. */
export const GRAPH_QUESTIONS_MODEL = process.env.JTICKET_GRAPH_QUESTIONS_MODEL?.trim() || 'claude-opus-5-6'
export const GRAPH_QUESTIONS_EFFORT = process.env.JTICKET_GRAPH_QUESTIONS_EFFORT?.trim() || 'high'

/** A contract's decisions — Opus 5.6 at high effort: it finds what a plan left open and says what each answer means for a person. */
export const CONTRACT_MODEL = process.env.JTICKET_CONTRACT_MODEL?.trim() || 'claude-opus-5-6'
export const CONTRACT_EFFORT = process.env.JTICKET_CONTRACT_EFFORT?.trim() || 'high'

/** A plan project's Ticket plan button — Fable 5.2 at high effort: it cuts a whole plan into builds, one per capability — judgment all the way down. */
export const TICKETPLAN_MODEL = process.env.JTICKET_TICKETPLAN_MODEL?.trim() || 'claude-fable-5-2'
export const TICKETPLAN_EFFORT = process.env.JTICKET_TICKETPLAN_EFFORT?.trim() || 'high'

/** A plan's readying session after Approve — Opus 5.6 at medium effort: it writes an ADR per decision doc and amends the build tickets; the git is jTicket's. */
export const PLANREADY_MODEL = process.env.JTICKET_PLANREADY_MODEL?.trim() || 'claude-opus-5-6'
export const PLANREADY_EFFORT = process.env.JTICKET_PLANREADY_EFFORT?.trim() || 'medium'

/** The Diff tab's Build tour — the latest Opus: it reads the whole change and writes 20–40 notes on its logic. */
export const TOUR_MODEL = process.env.JTICKET_TOUR_MODEL?.trim() || 'claude-opus-5-6'

/** The integration branch's connect session (after a cut, or the Connect worktree button) — Sonnet 5.6: it follows the codebase's worktree guide step by step, nothing to design. */
export const CONNECT_MODEL = process.env.JTICKET_CONNECT_MODEL?.trim() || 'claude-sonnet-5-6'

/** A monitor's setup and the Monitors page's Discover — Fable 5.2 at high effort: it explores a codebase's tooling and designs a check that holds up run after run. */
export const MONITOR_SETUP_MODEL = process.env.JTICKET_MONITOR_SETUP_MODEL?.trim() || 'claude-fable-5-2'
export const MONITOR_SETUP_EFFORT = process.env.JTICKET_MONITOR_SETUP_EFFORT?.trim() || 'high'

/** Every monitor run — Opus 5.6 at high effort: it follows the recipe and judges what in the answer matters. */
export const MONITOR_MODEL = process.env.JTICKET_MONITOR_MODEL?.trim() || 'claude-opus-5-6'
export const MONITOR_EFFORT = process.env.JTICKET_MONITOR_EFFORT?.trim() || 'high'

/** A deploy's inspection — Opus 5.6 at high effort: it reads what production says and judges whether each post-deploy check holds. */
export const DEPLOY_INSPECT_MODEL = process.env.JTICKET_DEPLOY_INSPECT_MODEL?.trim() || 'claude-opus-5-6'
export const DEPLOY_INSPECT_EFFORT = process.env.JTICKET_DEPLOY_INSPECT_EFFORT?.trim() || 'high'

/** A deploy's release notes — Opus 5.6 at medium effort: a window of merged work, written up whole. */
export const DEPLOY_NOTES_MODEL = process.env.JTICKET_DEPLOY_NOTES_MODEL?.trim() || 'claude-opus-5-6'
export const DEPLOY_NOTES_EFFORT = process.env.JTICKET_DEPLOY_NOTES_EFFORT?.trim() || 'medium'

/** A done project's retro — the latest Opus at high effort: it reads a project's worth of session digests and the transcripts behind the rough ones. */
export const RETRO_MODEL = process.env.JTICKET_RETRO_MODEL?.trim() || 'claude-opus-5-6'
export const RETRO_EFFORT = process.env.JTICKET_RETRO_EFFORT?.trim() || 'high'

/** A research project's Produce outcome — Opus 5.6 at high effort: it reads every findings document and their sources, and writes or files what the outcome instruction asks for. */
export const RESEARCH_OUTCOME_MODEL = process.env.JTICKET_RESEARCH_OUTCOME_MODEL?.trim() || 'claude-opus-5-6'
export const RESEARCH_OUTCOME_EFFORT = process.env.JTICKET_RESEARCH_OUTCOME_EFFORT?.trim() || 'high'
