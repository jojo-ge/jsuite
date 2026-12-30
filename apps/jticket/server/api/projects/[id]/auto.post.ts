// The jButton: turn auto mode on or off, ask it to stop at the end of the
// loop in progress, or retry a paused step.
//
// Body: { enabled?: boolean, stopRequested?: boolean, retry?: boolean,
//         once?: boolean, tickets?: string[] }
//   enabled: true   — start looping (409 with the reason when the project
//                     can't: not a build or PR review project, no repo, no
//                     integration branch, shared with us by someone else,
//                     already on, or a /jrunplan build in progress). On a PR
//                     review project the loop fixes the review's findings on
//                     the local mirror of the PR head (never pushed): 409
//                     with no pull request yet or while its review is out,
//                     and its open in-scope findings still labelled HITL
//                     become AFK first (releaseReviewFindings)
//     once          — with enabled: true, run one loop and then turn off (the
//                     board's "Run as loop")
//     tickets       — with enabled: true, limit the first loop to these keys;
//                     409 unless at least one is an AFK frontier ticket (HITL
//                     and off-frontier picks are dropped)
//     orchestration — with enabled: true, { mode: 'sessions' | 'orchestrated',
//                     budget: 1…4 } — how implementing / fixing dispatch;
//                     kept for later runs. Left out = the last run's setting
//     plan          — with enabled: true, walk the project's Run setup plan
//                     (project.runPlan) step by step instead of looping; 409
//                     with the problems when it can't run as built
//     resume        — with plan: true, pick the plan up where the last run
//                     stopped (project.auto.resume — Continue plan) instead of
//                     at step 1: the steps that run finished stay finished,
//                     its checkpoints and slice report carry over, and only
//                     the steps from there on are validated (409 with the
//                     problems) — a blocker the stopped run had set aside, or
//                     that is or waits behind an open HITL ticket, is none:
//                     the run sets the ticket it blocks aside too. 409 when there is
//                     nothing to continue
//   enabled: false  — off now; sessions already running in herdr carry on
//   stopRequested   — true = finish the loop in progress, then turn off;
//                     false = keep going after all
//   retry           — clear a pause and re-run the step it stopped on; on a
//                     run held for its slot ('waiting-slot') it is Start
//                     anyway: the slot check is skipped (TICK-1308)
//   continue        — run plan: pass the gate step in progress
//
// Returns the project's loop state. The loop itself is advanced by
// server/plugins/autoLoop.ts; enabling nudges the first tick straight away.
import { coerceOrchestration, resumeHasWork, resumePlanRun, type PlanResumeStart } from '../../../../app/utils/autoLoop'
import { PLAN_STEP_LABELS } from '../../../../app/utils/runPlan'
import { waitsOnHuman } from '../../../../app/utils/prompts'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body =
    (await readBody<{
      enabled?: unknown
      stopRequested?: unknown
      retry?: unknown
      once?: unknown
      tickets?: unknown
      orchestration?: unknown
      plan?: unknown
      resume?: unknown
      continue?: unknown
    }>(event)) ?? {}
  // Read before the synchronous load → save: a verdict that landed while the run stood paused is applied, not asked for again.
  const reviewIn = body.retry === true ? await reviewInFor(findByRef(loadStore().projects, id)) : null
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  // Already on: a second Start (a double click, two tabs) must not restart or
  // re-shape the run — it's refused rather than silently absorbed.
  if (body.enabled === true && project.auto?.enabled) {
    throw createError({ statusCode: 409, statusMessage: `auto mode is already on for ${project.key}${project.auto.plan ? ' — its run plan is running' : ''}` })
  }
  const enabling = body.enabled === true && !project.auto?.enabled
  if (enabling) {
    const blocked = autoModeBlocker(store, project)
    if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
    if (project.runPlanBuild) throw createError({ statusCode: 409, statusMessage: `Fable 5.2 is still building ${project.key}'s run plan — wait for it, or cancel the build in Run setup` })
  }

  // A run plan: the Run setup tab's, runnable as built — from the top, or
  // (resume) from where the last run stopped. Continuing re-checks only the
  // steps still to run: the finished ones' tickets have moved on since, and
  // that is exactly what used to stop a stopped plan from starting again.
  const plan = enabling && body.plan === true ? project.runPlan : undefined
  let resumeAt: PlanResumeStart | undefined
  if (enabling && body.plan === true) {
    if (!plan?.steps.length) throw createError({ statusCode: 409, statusMessage: `${project.key} has no run plan — build one in the Run setup tab first` })
    if (body.resume === true) {
      const resume = project.auto?.resume
      if (!resume) throw createError({ statusCode: 409, statusMessage: `${project.key}'s plan has nothing to continue — Start plan runs it from the top` })
      resumeAt = resumePlanRun(resume, plan)
      // Every step ran, but work it set aside is still the run's: Continue plan goes on past the last step, taking it up or waiting for its answer.
      if (!resumeHasWork(resumeAt, plan)) {
        throw createError({ statusCode: 409, statusMessage: `every step of ${project.key}'s plan already ran — Start plan runs it again from the top` })
      }
    }
    const problems = runPlanProblems(store, project, plan, resumeAt?.cursor ?? 0, resumeAt?.aside, resumeAt?.takenIn)
    if (problems.length) throw createError({ statusCode: 409, statusMessage: problems.map((p) => p.message).join(' '), data: { problems } })
    if (!resumeAt && !plan.steps.some((s) => s.kind === 'implement')) {
      throw createError({ statusCode: 409, statusMessage: `the plan has no ${PLAN_STEP_LABELS.implement} step — nothing would run` })
    }
  }

  // A review project's findings were filed HITL while its board held only
  // records: starting the loop there hands the in-scope ones to agents.
  if (enabling) releaseReviewFindings(store, project)

  // The picks a one-loop run is limited to — only the ones the loop could take.
  let only: string[] | undefined
  if (enabling && Array.isArray(body.tickets)) {
    const asked = new Set(body.tickets.filter((k): k is string => typeof k === 'string'))
    only = store.tickets
      .filter((t) => t.projectId === project.id && asked.has(t.key))
      .filter((t) => ticketIsFrontier(t, store.tickets, project.share) && !waitsOnHuman(project.mode, t))
      .map((t) => t.key)
    if (asked.size && !only.length) {
      throw createError({ statusCode: 409, statusMessage: `none of ${[...asked].join(', ')} is an AFK ticket on ${project.key}'s frontier — the loop only runs those` })
    }
  }

  // Stop and retry only mean something to a running loop; don't mint loop
  // state on a project that never had one.
  if (!enabling && !project.auto?.enabled) {
    if (body.enabled === false) return project.auto ?? null
    throw createError({ statusCode: 409, statusMessage: `auto mode is off for ${project.key} — press the jButton first` })
  }

  const auto = setAutoMode(store, project, {
    enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
    stopRequested: typeof body.stopRequested === 'boolean' ? body.stopRequested : undefined,
    retry: body.retry === true,
    reviewIn,
    once: enabling && body.once === true,
    only,
    orchestration: enabling ? (coerceOrchestration(body.orchestration) ?? undefined) : undefined,
    plan: plan ?? undefined,
    resumeAt,
    continueGate: body.continue === true,
  })
  saveStore(store)

  if (enabling || body.retry === true || body.continue === true) void advanceAutoLoop(project.id)
  return auto
})
