// The run journal: what happened in an auto-mode run, as a list of events
// derived from two consecutive saves of a project's loop state (AutoLoop).
//
// The engine keeps only the present — `paused`, `watch`, `mergeReport` are
// overwritten as the run moves on — so nudges, pauses and replacements are
// gone by the time anyone asks how the run went. Nothing in the engine calls
// this: the store's save path diffs the state it is about to write against
// the state it last wrote (server/utils/runJournal.ts), so every writer —
// the loop, the API routes, a session reporting back — is covered by one
// rule, and an engine change can't forget to log.
//
// Pure: two states in, events out. See tests/runJournal.test.ts.
import { SWEEP_LEVEL_LABELS, awaitedAgent, awaitedJob, phaseJob, reviewFixes, type AutoLoop, type AutoOrchestrator, type PlanStepRecord } from './autoLoop'
import { groupRunnerOf, runnerOf, type RunPlan, type Runner, type TicketPrediction } from './runPlan'

export type RunEventKind =
  | 'run-started'
  /** Why is `detail`; `data.hitl` names the HITL tickets still open, which the run went past (a review's advisory notes left out). */
  | 'run-ended'
  | 'loop-started'
  | 'loop-finished'
  /**
   * A finished build's final review — the whole branch against its base —
   * began (`data.base`) or ended (`data`: its reviews, the fix tickets it
   * filed, the tip it left, `ms`). Every event in between carries a phase of
   * its own, `final-…` (journalPhase).
   */
  | 'final-review-started'
  | 'final-review-finished'
  /** The loop moved to another phase; `data.from`, `data.ms` = time in the phase left. */
  | 'phase'
  /** A run plan's step finished or was skipped — `data` is its record. */
  | 'step-finished'
  /** A ticket's own session was handed to herdr. */
  | 'dispatched'
  /** Its agent was seen stopped with the ticket still open (it may yet recover). */
  | 'ticket-stopped'
  /** The watchdog prompted a stopped session to finish. */
  | 'nudged'
  /** The watchdog interrupted a working session that had gone silent, and told it to continue. */
  | 'unstuck'
  /** The watchdog closed the ticket itself. */
  | 'forced'
  | 'orchestrator-dispatched'
  /** A fresh orchestrator took over a slot whose session stalled or died. */
  | 'orchestrator-replaced'
  | 'orchestrator-nudged'
  /**
   * The session a merge, review or report phase waited on died with nothing
   * reported, and the loop dispatched it again by itself (jobStep) — `data.job`
   * names it, `data.why` how it was seen dead, `data.agent` who it ran as.
   */
  | 'job-retried'
  | 'paused'
  /**
   * A pause cleared (Retry step, or the HITL ticket it waited on closed);
   * `data.ms` = how long it stood. `data.lateReport` = the job whose report
   * (a review: its verdict) landed after the run had given up on it, and cleared the pause itself.
   */
  | 'resumed'
  | 'gate-passed'
  /**
   * The run stands still on the human: nothing of the step can move but its
   * HITL tickets (auto.hitlWait, hitlStandstill) — `data.tickets`, also named
   * in `detail`. Written again when a ticket joins the wait.
   */
  | 'hitl-waiting'
  /** The standstill ended (the HITL tickets done, or something else could move); `data.ms` = how long it stood. */
  | 'hitl-answered'
  | 'stop-requested'
  /**
   * The run picked up AFK tickets filed into the project while it ran, outside
   * its lists (strayTickets) — `data.tickets`, also named in `detail` — as one
   * more fixing round, rather than ship with them still todo.
   */
  | 'strays-picked-up'
  /**
   * A run plan set tickets aside (auto.aside): each waits behind an open HITL
   * ticket, or for a finished blocker's PR to land, so the run goes past it — `data.tickets`, also named in `detail`,
   * and `data.behind`: ticket → what it waits behind ([] = the HITL ticket
   * itself). A continued run says it again for what it carries over.
   */
  | 'tickets-set-aside'
  /**
   * A run plan, past its last step, took work up again (auto.takenUp, takeUp):
   * set-aside tickets their answer freed, or an answered ticket whose PR lands
   * first — `data.tickets`, also named in `detail` — in a round of their own.
   * Or any run took in a finished ticket whose PR it lands before a stray that
   * waits for that code (pickUpStrays).
   */
  | 'tickets-taken-up'
  /**
   * A run plan's implement step took tickets in (auto.takenIn, outsideBlockers):
   * open AFK tickets of the project, outside the step, that its tickets waited
   * behind — added to the step and run there. `data.tickets`, also named in
   * `detail`, `data.blocks`: ticket → the step's tickets it was taken in for,
   * and `stepId`. A continued run says it again for what it carries over.
   * (The other result — a blocker the run can't start — is a `paused` event
   * with reason `blocked-outside`.)
   */
  | 'tickets-taken-in'
  | 'merge-dispatched'
  /** The sweep reported back; `data.unmerged` lists what it couldn't land. */
  | 'merge-reported'
  /** Every ticket finished with no PR to merge — the loop looked again. */
  | 'no-pr-look'
  | 'review-requested'
  /** A review's agreed findings became fix tickets. */
  | 'fix-tickets-filed'
  | 'slice-dispatched'
  | 'slice-reported'
  | 'report-dispatched'
  | 'report-reported'
  /** The run's end pushed the integration branch and opened (or found) its roll-up PR; `data.ok` false = it couldn't, `data.why`. */
  | 'run-shipped'
  /** The run's end pushed nothing: the tip's last merge report is not green (shipBlocker) — `detail` names the check; `data.tipGate` is the report. */
  | 'ship-refused'

export interface RunEvent {
  at: string
  kind: RunEventKind
  /** The loop (1-based) and phase the run was in once the change landed. */
  loop: number
  phase: string
  /** Run plan: the step in progress (index and id); -1 / '' for the plain loop. */
  step: number
  stepId: string
  /** The ticket the event is about ('' when it's about the run). */
  ticket: string
  /** 1-based orchestrator slot, 0 when not about one. */
  orchestrator: number
  /** One line for a human: the pause's detail, why a run ended, what was unmerged. */
  detail: string
  data?: Record<string, unknown>
}

const msBetween = (from: string, to: string): number | null => {
  const a = Date.parse(from)
  const b = Date.parse(to)
  return from && to && Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, b - a) : null
}

/** A value that was set, or set to something else, between the two saves. */
const stamped = (before: string | null | undefined, after: string | null | undefined): after is string => !!after && after !== (before ?? '')

const added = (before: readonly string[] | undefined, after: readonly string[]): string[] => {
  const had = new Set(before ?? [])
  return after.filter((k) => !had.has(k))
}

/**
 * The phase as the journal names it: the final review's phases are its own —
 * `final-arch-reviewing`, `final-reviewing`, `final-fixing`, … — so its time
 * and events are never read as a loop's or a plan step's review.
 */
export function journalPhase(auto: Pick<AutoLoop, 'phase' | 'final'>): string {
  return auto.final ? `final-${auto.phase}` : auto.phase
}

function runKind(auto: AutoLoop): 'plan' | 'once' | 'loop' | 'research' | 'figure-out' {
  return auto.queue ?? (auto.plan ? 'plan' : auto.once ? 'once' : 'loop')
}

/** What a run plan intended for one ticket — frozen into `run-started`, since the plan can be edited afterwards. */
export interface PlannedTicket {
  stepId: string
  model: string
  effort: string
  /** In an orchestrator's group (its subagents run on the model above), not its own agent. */
  orchestrated: boolean
  /** The builder's bet — null on a plan built by hand, or by a builder that left it out. */
  prediction: TicketPrediction | null
}

/** Every implement-step ticket of `plan`, with who was to run it and what was expected of it. */
export function plannedTickets(plan: RunPlan | null, fallback: Runner): Record<string, PlannedTicket> {
  const out: Record<string, PlannedTicket> = {}
  for (const step of plan?.steps ?? []) {
    if (step.kind !== 'implement') continue
    for (const key of step.tickets) {
      const orchestrated = step.groups.some((g) => g.includes(key))
      const runner = orchestrated ? groupRunnerOf(step, key, fallback) : runnerOf(step, key, fallback)
      out[key] = { stepId: step.id, model: runner.model, effort: runner.effort, orchestrated, prediction: step.predictions?.[key] ?? null }
    }
  }
  return out
}

function stepRecordData(r: PlanStepRecord): Record<string, unknown> {
  return {
    stepId: r.stepId,
    kind: r.kind,
    skipped: r.skipped,
    tickets: r.tickets,
    fixTickets: r.fixTickets,
    strays: r.strays ?? [],
    aside: r.aside ?? [],
    takenIn: r.takenIn ?? [],
    prs: r.prs,
    reviewKey: r.reviewKey,
    archReviewKey: r.archReviewKey ?? null,
    forced: r.forced ?? [],
    sliceDoc: r.sliceDoc ?? '',
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    ms: msBetween(r.startedAt, r.endedAt),
  }
}

/**
 * The events between two saves of one project's loop state. `before` is null
 * when the project had no loop state yet. `at` is the time of the save.
 *
 * Only additions count: a run that starts or ends resets most of the state,
 * and a reset is not an event — `run-started` / `run-ended` say it.
 */
export function journalEvents(before: AutoLoop | null, after: AutoLoop | null, at: string): RunEvent[] {
  if (!after) return []
  const wasOn = !!before?.enabled
  const isOn = after.enabled
  if (!wasOn && !isOn) return []

  const out: RunEvent[] = []
  const stepOf = (s: AutoLoop) => (s.plan ? { step: s.cursor, stepId: s.plan.steps[s.cursor]?.id ?? '' } : { step: -1, stepId: '' })
  const ev = (kind: RunEventKind, patch: Partial<RunEvent> = {}, of: AutoLoop = after) => {
    out.push({ at, kind, loop: of.loop, phase: journalPhase(of), ...stepOf(of), ticket: '', orchestrator: 0, detail: '', ...patch })
  }
  // The final review ended in this save: its record is the build's `finalReview`, newly written.
  // (Stamped from the state it ended in — `after` is already the report, or off.)
  const finalEnded = (b: AutoLoop | null) => {
    const f = after.finalReview
    if (!b?.final || !f || f.endedAt === b.finalReview?.endedAt) return
    ev('final-review-finished', { detail: [f.archReviewKey, f.reviewKey].filter(Boolean).join(', '), data: { base: f.base, tip: f.tip, reviewKey: f.reviewKey, archReviewKey: f.archReviewKey, fixTickets: f.fixTickets, startedAt: f.startedAt, endedAt: f.endedAt, ms: msBetween(f.startedAt, f.endedAt) } }, b)
  }

  // ── The run ends: the state was reset, so describe it from `before`. ──
  if (wasOn && !isOn) {
    const last = after.history.at(-1)
    const prev = before!.history.at(-1)
    // A plan run's steps are folded into its history record as it ends.
    // (A final review's record is not a loop: `final-review-finished` says it.)
    if (last && !last.final && (last.startedAt !== prev?.startedAt || last.endedAt !== prev?.endedAt)) {
      ev('loop-finished', { loop: last.loop, data: { tickets: last.tickets, fixTickets: last.fixTickets, strays: last.strays ?? [], forced: last.forced ?? [], reviewKey: last.reviewKey, startedAt: last.startedAt, endedAt: last.endedAt, ms: msBetween(last.startedAt, last.endedAt) } }, before!)
    }
    finalEnded(before)
    // The push that ended it (rollupPr.ts) lands in the same save as the end — or its refusal, with why.
    if (after.shipped?.refused) {
      ev('ship-refused', { detail: after.shipped.why, data: { branch: after.shipped.branch, why: after.shipped.why, tipGate: after.tipGate } }, before!)
    } else if (after.shipped) {
      const s = after.shipped
      ev('run-shipped', { detail: s.ok ? s.url || s.why : s.why, data: { ok: s.ok, branch: s.branch, base: s.base, url: s.url, created: s.created, why: s.why } }, before!)
    }
    ev(
      'run-ended',
      {
        detail: after.ended?.reason ?? '',
        data: { reason: after.ended?.reason ?? '', pausedAs: before!.paused?.reason ?? '', pausedDetail: before!.paused?.detail ?? '', resumable: !!after.resume, phaseAtEnd: journalPhase(before!), hitl: after.ended?.hitl ?? [] },
      },
      before!,
    )
    return out
  }

  // ── The run starts. ──
  const started = !wasOn && isOn
  if (started) {
    ev('run-started', {
      detail: runKind(after),
      data: {
        kind: runKind(after),
        orchestration: after.orchestration,
        only: after.only,
        // A queue run starts already in its one phase, over a set fixed here.
        ...(after.queue ? { tickets: after.tickets } : {}),
        planSteps: after.plan?.steps.map((s) => ({ id: s.id, kind: s.kind })) ?? [],
        planned: plannedTickets(after.plan, after.orchestration),
        // A plan picked up where the last run stopped starts past step 1 with records carried over.
        resumedAt: after.plan && after.cursor > 0 ? after.cursor : 0,
      },
    })
  }
  const b: AutoLoop | null = started ? null : before

  // ── Loops and phases. ──
  // The engine stamps loopStartedAt as a loop's first phase begins (startLoop) —
  // a fresh state's own stamp, while still idle, is the run starting, not a loop.
  // The final review begins on a fresh state too, and so does the outcome report after it (or after a plan): neither is a loop.
  const finalStarted = !!after.final && !b?.final
  if (b && !finalStarted && after.phase !== 'idle' && after.phase !== 'reporting' && stamped(b.loopStartedAt, after.loopStartedAt)) ev('loop-started', { data: { tickets: after.tickets, baseSha: after.baseSha } })
  const lastRec = after.history.at(-1)
  const prevRec = b?.history.at(-1)
  if (b && lastRec && !lastRec.final && (lastRec.startedAt !== prevRec?.startedAt || lastRec.endedAt !== prevRec?.endedAt)) {
    // A plan handing over to its final review: the record is the plan's, not the review's first phase's.
    ev('loop-finished', { loop: lastRec.loop, data: { tickets: lastRec.tickets, fixTickets: lastRec.fixTickets, strays: lastRec.strays ?? [], forced: lastRec.forced ?? [], reviewKey: lastRec.reviewKey, startedAt: lastRec.startedAt, endedAt: lastRec.endedAt, ms: msBetween(lastRec.startedAt, lastRec.endedAt) } }, finalStarted ? b : after)
  }
  if (finalStarted) ev('final-review-started', { detail: after.final!.base, data: { base: after.final!.base, after: after.final!.after, report: after.final!.report } })
  finalEnded(b)
  const [from, to] = [b ? journalPhase(b) : '', journalPhase(after)]
  if (b && from !== to) ev('phase', { detail: `${from} → ${to}`, data: { from, to, ms: msBetween(b.phaseStartedAt, at) } })

  // ── Run plan steps (a resumed run's carried-over records are not news). ──
  if (b) {
    for (const r of after.planLog.slice(b.planLog.length)) ev('step-finished', { stepId: r.stepId, detail: r.skipped ? `skipped: ${r.skipped}` : r.kind, data: stepRecordData(r) })
  }

  // ── Ticket sessions and their watchdog. ──
  for (const [key, when] of Object.entries(after.dispatched)) {
    if (stamped(b?.dispatched[key], when)) ev('dispatched', { ticket: key, data: { agent: after.agents[key] ?? '' } })
  }
  for (const [key, w] of Object.entries(after.watch)) {
    const was = b?.watch[key]
    // Its background task ending restarts the clock of a stop already told.
    if (stamped(was?.stoppedSince, w.stoppedSince) && !(was?.stoppedSince && was.background)) ev('ticket-stopped', { ticket: key })
    if (stamped(was?.nudgedAt, w.nudgedAt)) ev('nudged', { ticket: key, data: { stoppedMs: msBetween(w.stoppedSince, w.nudgedAt), checkIns: w.checkIns ?? 0 } })
    if (stamped(was?.unstuckAt, w.unstuckAt)) ev('unstuck', { ticket: key })
  }
  for (const key of added(b?.forced, after.forced)) ev('forced', { ticket: key })

  // ── Orchestrators: a slot dispatched again is a replacement. ──
  after.orchestrators.forEach((o: AutoOrchestrator, i) => {
    const was = b?.orchestrators[i]
    if (stamped(was?.dispatchedAt, o.dispatchedAt)) {
      ev(o.runs > 1 ? 'orchestrator-replaced' : 'orchestrator-dispatched', { orchestrator: i + 1, data: { runs: o.runs, tickets: o.tickets, agent: o.agent } })
    }
    if (stamped(was?.watch.nudgedAt, o.watch.nudgedAt)) ev('orchestrator-nudged', { orchestrator: i + 1, data: { tickets: o.tickets } })
  })

  // ── The one session a phase waits on, dispatched again. ──
  const retry = after.jobWatch
  if (b && retry && stamped(b.jobWatch?.retriedAt, retry.retriedAt)) {
    const job = awaitedJob(b) ?? ''
    ev('job-retried', { detail: `${job}: ${retry.why}`, data: { job, why: retry.why, agent: awaitedAgent(b), ...(job === 'review' ? { reviewKey: b.reviewKey } : {}) } })
  }

  // ── Pauses. ──
  const wasPaused = b?.paused ?? null
  if (after.paused && (wasPaused?.reason !== after.paused.reason || wasPaused.detail !== after.paused.detail)) {
    ev('paused', { detail: after.paused.detail, data: { reason: after.paused.reason } })
  }
  if (b && wasPaused && !after.paused) {
    // What the stalled job was waited on for came in, and the tick cleared the pause (resumeStalled). Retry step restarts the phase's clock as well, and turning the run off ends the phase.
    const late = wasPaused.reason === 'phase-stalled' && after.enabled && after.phase === b.phase && after.phaseStartedAt === b.phaseStartedAt ? phaseJob(b.phase) : null
    ev('resumed', { detail: late ? `${wasPaused.reason} — cleared by the late ${late}` : wasPaused.reason, data: { reason: wasPaused.reason, ms: msBetween(wasPaused.at, at), ...(late ? { lateReport: late } : {}) } })
  }
  if (b && !b.gatePassed && after.gatePassed) ev('gate-passed', { data: { ms: msBetween(after.phaseStartedAt, at) } })
  // ── Standing still on the human's tickets. ──
  const wasWaiting = b?.hitlWait ?? null
  if (after.hitlWait && added(wasWaiting?.tickets, after.hitlWait.tickets).length) {
    ev('hitl-waiting', { detail: after.hitlWait.tickets.join(', '), data: { tickets: after.hitlWait.tickets, since: after.hitlWait.since } })
  }
  if (wasWaiting && !after.hitlWait) ev('hitl-answered', { detail: wasWaiting.tickets.join(', '), data: { tickets: wasWaiting.tickets, ms: msBetween(wasWaiting.since, at) } })
  if (!b?.stopRequested && after.stopRequested) ev('stop-requested')

  // ── Merges. ──
  if (stamped(b?.mergeDispatchedAt, after.mergeDispatchedAt)) ev('merge-dispatched', { detail: after.gateSweep ? (after.endSweep ? `gate sweep — full gate on the tip the ${after.plan || after.final ? 'run' : 'loop'} ends on` : 'gate sweep — full gate on the reviewed tip') : after.mergeVerify && after.mergeVerify !== 'full' ? SWEEP_LEVEL_LABELS[after.mergeVerify] : '', data: { prs: after.prs, verify: after.mergeVerify || 'full', ...(after.gateSweep ? { gate: true } : {}) } })
  if (stamped(b?.mergeReportedAt, after.mergeReportedAt)) {
    const unmerged = after.mergeReport?.unmerged ?? []
    const verify = after.mergeReport?.verify ?? null
    const flakes = verify?.flakes ?? 0
    const said = [unmerged.map((u) => `${u.pr}: ${u.reason}`).join('; '), verify ? `tip ${verify.status}${verify.scope === 'light' ? ' (light check)' : ''}${flakes ? ` with ${flakes} flake${flakes === 1 ? '' : 's'}` : ''}${verify.summary ? ` — ${verify.summary}` : ''}` : ''].filter(Boolean).join(' · ')
    ev('merge-reported', { detail: said.slice(0, 500), data: { unmerged, verify, flakes, ungated: after.ungated, ms: msBetween(after.mergeDispatchedAt, after.mergeReportedAt) } })
  }
  if (b && after.prChecks > b.prChecks) ev('no-pr-look', { data: { look: after.prChecks } })

  // ── Reviews and what they filed. ──
  const finalTag = after.final ? { final: true } : {}
  if (stamped(b?.archReviewKey, after.archReviewKey)) ev('review-requested', { detail: after.archReviewKey, data: { reviewKey: after.archReviewKey, pass: 'architecture', ...finalTag } })
  if (stamped(b?.reviewKey, after.reviewKey)) ev('review-requested', { detail: after.reviewKey, data: { reviewKey: after.reviewKey, pass: 'consensus', ...finalTag } })
  const strays = added(b?.strays, after.strays)
  if (strays.length) ev('strays-picked-up', { detail: strays.join(', '), data: { tickets: strays, ...finalTag } })
  // ── A run plan's work behind a HITL ticket: set aside, and taken up again after its last step. ──
  const aside = added(Object.keys(b?.aside ?? {}), Object.keys(after.aside ?? {}))
  if (aside.length) ev('tickets-set-aside', { detail: aside.join(', '), data: { tickets: aside, behind: Object.fromEntries(aside.map((k) => [k, after.aside[k]])) } })
  // ── A step took in the tickets that blocked it. ──
  const takenIn = added(Object.keys(b?.takenIn ?? {}), Object.keys(after.takenIn ?? {}))
  if (takenIn.length) ev('tickets-taken-in', { detail: takenIn.join(', '), data: { tickets: takenIn, blocks: Object.fromEntries(takenIn.map((k) => [k, after.takenIn[k]])) } })
  const takenUp = added(b?.takenUp, after.takenUp ?? [])
  if (takenUp.length) ev('tickets-taken-up', { detail: takenUp.join(', '), data: { tickets: takenUp } })
  const archFixes = added(b?.archTickets, after.archTickets)
  if (archFixes.length) ev('fix-tickets-filed', { detail: archFixes.join(', '), data: { tickets: archFixes, reviewKey: after.archReviewKey, pass: 'architecture', ...finalTag } })
  // A stray joining the fix list was filed by a session, not by the review: strays-picked-up names it.
  const fixes = reviewFixes(after, added(b?.fixTickets, after.fixTickets))
  // A round that went back for a red tip (tipRounds moved) names it: those tickets came from the merge sweep's tip check, not only a review.
  const tipRound = (after.tipRounds ?? 0) > (b?.tipRounds ?? 0)
  if (fixes.length) ev('fix-tickets-filed', { detail: fixes.join(', '), data: { tickets: fixes, reviewKey: after.reviewKey, pass: 'consensus', ...(tipRound ? { tip: true } : {}), ...finalTag } })

  // ── Slice and outcome reports. ──
  if (stamped(b?.sliceDispatchedAt, after.sliceDispatchedAt)) ev('slice-dispatched')
  if (stamped(b?.slicedAt, after.slicedAt)) ev('slice-reported', { detail: after.sliceDoc, data: { doc: after.sliceDoc, ms: msBetween(after.sliceDispatchedAt, after.slicedAt) } })
  if (stamped(b?.reportDispatchedAt, after.reportDispatchedAt)) ev('report-dispatched')
  if (stamped(b?.reportedAt, after.reportedAt)) ev('report-reported', { detail: after.reportDoc, data: { doc: after.reportDoc, ms: msBetween(after.reportDispatchedAt, after.reportedAt) } })

  return out
}

/** One event as it sits in the journal file: stamped with whose run it was. */
export interface JournalLine extends RunEvent {
  /** `<PROJ-key>@<run start>` — stable for the whole run, across restarts. */
  runId: string
  projectId: string
  projectKey: string
  repo: string
}

/** `PROJ-3@20261108T100000Z` — safe in a URL path and a file name. */
export function newRunId(projectKey: string, startedAt: string): string {
  return `${projectKey}@${startedAt.replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '')}`
}

/** A run as the journal tells it: its events, and where it stands. */
export interface JournalRun {
  runId: string
  projectId: string
  projectKey: string
  repo: string
  kind: string
  startedAt: string
  /** '' while it is still running (or the server died mid-run). */
  endedAt: string
  endReason: string
  events: JournalLine[]
}

/** Group journal lines into runs, oldest first. */
export function journalRuns(lines: JournalLine[]): JournalRun[] {
  const runs = new Map<string, JournalRun>()
  for (const l of lines) {
    let run = runs.get(l.runId)
    if (!run) {
      run = { runId: l.runId, projectId: l.projectId, projectKey: l.projectKey, repo: l.repo, kind: '', startedAt: l.at, endedAt: '', endReason: '', events: [] }
      runs.set(l.runId, run)
    }
    run.events.push(l)
    if (l.kind === 'run-started') {
      run.startedAt = l.at
      run.kind = l.detail
    }
    if (l.kind === 'run-ended') {
      run.endedAt = l.at
      run.endReason = l.detail
    }
  }
  return [...runs.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

/** How many of each kind — the run's shape at a glance. */
export function eventCounts(events: RunEvent[]): Partial<Record<RunEventKind, number>> {
  const out: Partial<Record<RunEventKind, number>> = {}
  for (const e of events) out[e.kind] = (out[e.kind] ?? 0) + 1
  return out
}
