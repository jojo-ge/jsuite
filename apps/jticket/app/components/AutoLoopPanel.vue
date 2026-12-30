<script setup lang="ts">
// Auto mode's strip, above the project page's tabs while the jButton is on:
// which loop, which phase, what it's waiting on, why it paused — and the "Stop
// at the end of next loop" button. Finished loops live in the Loops tab
// (<AutoLoopHistory>). When auto mode is off it shows only how the last
// run ended (if there was one). Everything reads project.auto, which the
// server's loop keeps current; nothing here advances the loop.
import type { LocalPr, Project, Ticket } from '~/composables/useTracker'
import { localStamp } from '~/composables/useTracker'
import { AUTO_PHASES, FINAL_REVIEW, FINAL_REVIEWERS, FINAL_REVIEW_PHASES, NO_PR_RETRIES, OUTCOME_WORD_LIMIT, REPORT_PHASE, STALL_NUDGE_MS, autoPending, effectiveOrchestration, inFlight, orchestratedKeys, pauseClearsItself, pauseTitle, reviewFixes, type AutoLoop } from '~/utils/autoLoop'
import { outcomeDocOf } from '~/utils/graphs'
import { holdTickets } from '~/utils/hitlHold'
import { PLAN_MODELS, PLAN_STEP_LABELS, runnerLabel, soloTickets, stepShape } from '~/utils/runPlan'
import { asideView, pastLastStepText } from '~/utils/setAside'
import { takenInView } from '~/utils/takenIn'
import { endedWithText } from '~/utils/stillToWalk'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const { prs, docs, tickets: allTickets } = useTracker()
const { busy, requestStop, retry, turnOff, continueGate } = useAutoLoop()

const auto = computed<AutoLoop | null>(() => props.project.auto ?? null)
const on = computed(() => !!auto.value?.enabled)

// A clock for "running for 12m" — minute resolution is plenty.
const clock = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => (clock.value = Date.now()), 30_000)
})
onBeforeUnmount(() => clearInterval(timer))
function since(iso: string) {
  const ms = clock.value - new Date(iso).getTime()
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now'
  const m = Math.floor(ms / 60_000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

// The loop's stepper — or a run plan's steps — or, once the project is
// finished, its one last phase.
const plan = computed(() => (auto.value?.phase === 'reporting' ? null : auto.value?.plan ?? null))
const phases = computed(() => {
  if (auto.value?.phase === 'reporting') return [REPORT_PHASE]
  // A finished build's final review has its own six phases.
  if (auto.value?.final) return FINAL_REVIEW_PHASES
  if (plan.value) return plan.value.steps.map((s) => ({ phase: s.id, label: PLAN_STEP_LABELS[s.kind] }))
  return AUTO_PHASES
})
const phaseIndex = computed(() =>
  plan.value ? auto.value!.cursor : phases.value.findIndex((p) => p.phase === auto.value?.phase),
)
// Past its last step a plan has no step in progress: it takes up what it set aside, or waits for the answer (lastStretch).
const pastLastStep = computed(() => !!plan.value && auto.value!.cursor >= plan.value.steps.length)
const planStepNo = computed(() => (!plan.value ? '' : pastLastStep.value ? 'After the last step' : `Step ${auto.value!.cursor + 1}`))
// What the plan set aside behind a HITL ticket, in the words the Run setup tab and the Running card use (asideView).
const aside = computed(() => asideView(auto.value, holdTickets(props.project.mode, props.tickets, allTickets.value, props.project.share)))
const reviewStep = computed(() => {
  const s = plan.value?.steps[auto.value!.cursor]
  return s?.kind === 'review' ? s : null
})
const reviewers = computed(() => {
  const s = plan.value?.steps[auto.value!.cursor]
  return s?.kind === 'review' ? s.reviewers : 2
})

const outcomeDoc = computed(() => outcomeDocOf(docs.value, props.project.id))

const byKey = computed(() => new Map(props.tickets.map((t) => [t.key, t])))
const prByKey = computed(() => new Map(prs.value.map((p: LocalPr) => [p.key, p])))

const pending = computed(() => {
  const a = auto.value
  if (!a) return { tickets: [] as Ticket[], prs: [] as LocalPr[] }
  const p = autoPending(a)
  return {
    tickets: p.tickets.map((k) => byKey.value.get(k)).filter((t): t is Ticket => !!t),
    prs: p.prs.map((k) => prByKey.value.get(k)).filter((x): x is LocalPr => !!x),
  }
})

// A run plan's implement step runs its own-agent tickets as a queue: the
// sessions it may run at once (stepShape), the ones running, and the ones
// still waiting for a session (in the step's order).
const soloQueue = computed(() => {
  const a = auto.value
  const step = plan.value?.steps[a?.cursor ?? -1]
  if (!a || a.phase !== 'implementing' || !step || step.kind !== 'implement') return null
  const shape = stepShape(step)
  const solo = shape.solo.filter((k) => a.tickets.includes(k))
  const done = (k: string) => {
    const t = byKey.value.get(k)
    return !t || ticketDone(t)
  }
  const running = solo.filter((k) => a.dispatched[k] && !done(k))
  // A ticket waiting on the human is not in the queue: no session is coming for it.
  const waiting = solo.filter((k) => !a.dispatched[k] && !done(k) && !humanKeys.value.has(k))
  return { slots: shape.soloSlots, running, waiting }
})
const queuedKeys = computed(() => new Set(soloQueue.value?.waiting ?? []))
// The tickets the step in progress took in (outsideBlockers): marked on their chips, and said in one sentence.
const takenIn = computed(() => takenInView(auto.value))
const takenInKeys = computed(() => new Set(takenIn.value?.tickets ?? []))
const queueText = (q: NonNullable<typeof soloQueue.value>) => `${q.running.length} of ${q.slots} own-agent session${q.slots === 1 ? '' : 's'} running${q.waiting.length ? `, ${q.waiting.length} queued (${q.waiting.join(', ')})` : ''}`

const phaseText = computed(() => {
  const a = auto.value
  if (!a) return ''
  // (A leftover count from before a ticket was reopened doesn't say "finished" over a ticket waiting on the human.)
  if ((a.phase === 'implementing' || a.phase === 'fixing' || a.phase === 'arch-fixing') && a.prChecks > 0 && !needsYou.value) {
    return `Every ticket is finished but no PR has shown up — looking again (${a.prChecks} of ${NO_PR_RETRIES + 1} looks) before skipping the merge.`
  }
  if ((a.phase === 'merging' || a.phase === 'merging-fixes' || a.phase === 'arch-merging') && a.mergeDispatchedAt && !a.mergeReportedAt) {
    const n = a.prs.length
    // Inside an implement step: the sweep lands what the step took in, and the step goes on.
    if (a.landing && takenIn.value) return `${planStepNo.value}: ${takenIn.value.text} The step goes on when the sweep reports back.`
    if (a.gateSweep && a.endSweep && !a.plan && !a.final) return "Gate sweep on Sonnet 5.6 high — PRs landed on the branch with no full gate run since, and nothing is left to merge, so the codebase's full gate runs once on the tip before the loop ends."
    if (a.gateSweep && a.endSweep) return "Gate sweep on Sonnet 5.6 high — the run ends on a branch with PRs landed and no full gate run since, so the codebase's full gate runs once on it before the run ships; the run ends when the sweep reports back."
    if (a.gateSweep) return "Gate sweep on Sonnet 5.6 high — the review filed nothing to fix, so the codebase's full gate runs once on the reviewed tip before the run ships; moves on when the sweep reports back."
    const check =
      a.mergeVerify === 'light'
        ? "a light check of the merged tip (lint, typecheck, the PRs' own tests)"
        : a.mergeVerify === 'failed'
          ? 'only the suites that failed on the red tip, plus lint and typecheck'
          : "the codebase's full gate on the merged tip"
    return `Merge sweep on Sonnet 5.6 high — landing ${n} ${a.phase === 'arch-merging' ? 'architectural fix ' : a.phase === 'merging-fixes' ? 'fix ' : ''}PR${n === 1 ? '' : 's'}, then ${check}; moves on when the sweep reports back.`
  }
  const o = effectiveOrchestration(a)
  const model = PLAN_MODELS[o.model].label
  if ((a.phase === 'implementing' || a.phase === 'fixing') && o.mode === 'orchestrated') {
    const keys = a.phase === 'implementing' ? a.tickets : a.fixTickets
    const orch = orchestratedKeys(a, keys)
    const solo = keys.length - orch.length
    const n = orch.length
    const what = a.phase === 'implementing' ? `${n} ${plan.value ? '' : 'frontier '}ticket${n === 1 ? '' : 's'}` : `${n} agreed finding${n === 1 ? '' : 's'}`
    const at = plan.value ? `${planStepNo.value}: ` : ''
    const q = soloQueue.value
    const beside = solo ? ` ${solo} other${solo === 1 ? '' : 's'} run as their own agents beside it${q ? ` — ${queueText(q)}` : ''}.` : ''
    // A slot with no session yet counts for nothing: its tickets wait for the human, or it is about to be dispatched.
    const started = a.orchestrators.filter((x) => x.dispatchedAt).length
    if (!started) return `${at}Starting ${o.orchestrators > 1 ? `${o.orchestrators} Fable 5.2 orchestrators` : 'a Fable 5.2 orchestrator'} for ${what}.${beside}`
    const who = started > 1 ? `${started} Fable 5.2 orchestrators are` : 'A Fable 5.2 orchestrator is'
    const cap = started > 1 ? `${flying.value.length} of ${o.budget * started} in flight (${o.budget} each)` : `${flying.value.length} of ${o.budget} in flight`
    return `${at}${who} working ${what} through ${model} subagents at ${o.effort} effort — ${cap}, each spec-checked before it's done.${beside}`
  }
  // Strays: AFK tickets filed into the project while the run went on, picked up as fixing work (strayTickets).
  const findings = reviewFixes(a, a.fixTickets).length
  const strays = a.fixTickets.filter((k) => a.strays.includes(k))
  // …and finished tickets the round only lands: a stray waits for their code (straysToLand), or an earlier round was cut short.
  const landing = a.fixTickets.filter((k) => a.takenUp.includes(k))
  const landingText = landing.length ? `landing the pull request of ${landing.join(', ')} first` : ''
  const strayText = `${strays.length ? ` — with ${strays.join(', ')}, filed while the run went on` : ''}${landingText ? ` — ${landingText}` : ''}`
  // …or the work the plan set aside behind a HITL ticket, taken up again after its last step (takeUp): asideView's sentence.
  if (a.phase === 'fixing' && a.strayRound && aside.value?.state === 'running') {
    return `${aside.value.text}${strays.length ? ` With ${strays.join(', ')}, filed into the project while it ran.` : ''}`
  }
  if (a.phase === 'fixing' && a.strayRound) return `Before the run ends: ${[strays.length ? `fixing ${strays.join(', ')}, filed into the project while it ran` : '', landingText].filter(Boolean).join('; ')}; then a merge sweep.`
  // The final review: the whole branch against its base, before the run ends and pushes.
  if (a.final) {
    const n = findings
    switch (a.phase) {
      case 'arch-reviewing':
        return a.reviewKey
          ? `The build is finished. Final review: the architectural & technical reviewer (${runnerLabel(FINAL_REVIEW.arch)}) is reading the whole branch against its base; its architectural findings come back as tickets, then get fixed and merged before the regular reviewers run.`
          : 'The build is finished — starting its final review: the whole branch against its base, the architectural pass first.'
      case 'arch-fixing':
        return `Final review: fixing ${n} architectural finding${n === 1 ? '' : 's'} — mandatory — before the regular reviewers run.`
      case 'arch-merging':
        return 'Final review: merge sweep landing the architectural fixes; then the regular reviewers read the result.'
      case 'reviewing':
        return a.reviewKey
          ? `Final review: ${FINAL_REVIEWERS} reviewers (${runnerLabel({ model: FINAL_REVIEW.model, effort: FINAL_REVIEW.effort })}) are reading the whole branch against its base${a.archReviewKey ? ', architectural fixes included' : ''}; findings they all raise come back as tickets, then get fixed and merged before the push.`
          : 'Final review: starting the reviewers on the whole branch against its base.'
      case 'fixing':
        return `Final review: fixing ${n} finding${n === 1 ? '' : 's'}${strayText}; a finding left for you stays open and holds nothing. Then the run ends and the branch is pushed.`
      case 'merging-fixes':
        return 'Final review: merge sweep landing the fixes; then the run ends and the branch is pushed.'
    }
  }
  if (plan.value) {
    const n = a.tickets.length
    switch (a.phase) {
      case 'idle':
        return pastLastStep.value ? pastLastStepText(aside.value) : 'Between steps — starting the next one.'
      case 'implementing': {
        const q = soloQueue.value
        return `${planStepNo.value}: implementing ${n} ticket${n === 1 ? '' : 's'}, each as its own agent${q && (q.waiting.length || n > q.slots) ? ` — ${queueText(q)}` : ''}${a.lastSliceDoc ? ` — every session read ${a.lastSliceDoc} first` : ''}.`
      }
      case 'slice-reporting':
        return `${planStepNo.value}: an Opus 5.6 session is writing the slice report — facts only, what the last slice built and decided — for this step's agents to read first.`
      case 'arch-reviewing':
        return a.reviewKey
          ? `${planStepNo.value}: the architectural & technical reviewer (${reviewStep.value?.review.arch ? runnerLabel(reviewStep.value.review.arch) : 'Opus 5.6 high'}) is reading the changes since this step's checkpoint; its architectural findings come back as tickets, then get fixed and merged before the regular reviewers run.`
          : `${planStepNo.value}: starting the architectural review of the changes since this step's checkpoint.`
      case 'arch-fixing':
        return `${planStepNo.value}: fixing ${a.fixTickets.length} architectural finding${a.fixTickets.length === 1 ? '' : 's'} — mandatory — before the regular reviewers run.`
      case 'arch-merging':
        return `${planStepNo.value}: merge sweep landing the architectural fixes; then the regular reviewers read the result.`
      case 'reviewing':
        return a.reviewKey
          ? `${planStepNo.value}: ${reviewers.value} reviewers (${reviewStep.value ? runnerLabel({ model: reviewStep.value.review.model, effort: reviewStep.value.review.effort }) : 'Opus 5.6 medium'}) are reading the changes since this step's checkpoint${a.archReviewKey ? ', architectural fixes included' : ''}; findings they all raise come back as tickets, then get fixed and merged.`
          : `${planStepNo.value}: starting a review of the changes since this step's checkpoint.`
      case 'gate': {
        const note = plan.value.steps[a.cursor]?.note
        return `${planStepNo.value}: gate — press Continue when you're ready.${note ? ` ${note}` : ''}`
      }
    }
  }
  switch (a.phase) {
    case 'idle':
      return 'Between loops — picking up the next frontier.'
    case 'implementing':
      return `Implementing ${a.tickets.length} frontier ticket${a.tickets.length === 1 ? '' : 's'} on ${model}.`
    case 'merging':
      return `Merge sweep on Sonnet 5.6 high — landing ${a.prs.length} PR${a.prs.length === 1 ? '' : 's'}.`
    case 'reviewing':
      return a.reviewKey
        ? 'Two Opus 5.6 reviewers are reading this loop\'s changes; agreed findings come back as tickets.'
        : 'Starting a review of this loop\'s changes.'
    case 'fixing':
      return `Fixing ${findings} finding${findings === 1 ? '' : 's'} both reviewers agreed on${strayText}.`
    case 'merging-fixes':
      return `Merge sweep on Sonnet 5.6 high — landing ${a.prs.length} fix PR${a.prs.length === 1 ? '' : 's'}.`
    case 'reporting':
      return a.reportedAt
        ? `Outcome report ${a.reportDoc} is in — finishing up.`
        : `Every ticket is finished. An Opus 5.6 session is writing the project's outcome report (≤${OUTCOME_WORD_LIMIT} words: what was built and how it works).`
  }
  return ''
})

const ticketDone = (t: Ticket) => t.status === 'done' || t.status === 'merged'

// The HITL tickets that hold the run: it waits on them and never dispatches them,
// so the strip says so loudly and carries their launcher (useHitlLauncher).
const { wait: needsYou, rows: humanRows, unlaunched, herdrUp, herdrDown, launching, launch, focusTab, unpause } = useHitlLauncher(() => props.project, () => props.tickets)
const humanKeys = computed(() => new Set(needsYou.value?.tickets ?? []))
// The plain loop paused on them between loops — the banner tells the pause, so its own alert isn't shown too.
const waitsBetweenLoops = computed(() => !!needsYou.value && auto.value?.paused?.reason === 'waiting-human')
const needsYouTitle = computed(() => {
  const w = needsYou.value
  if (!w) return ''
  const hitl = humanRows.value.filter((r) => !r.pausedOnly).length
  const paused = humanRows.value.length - hitl
  const what = [hitl ? `${hitl} HITL ticket${hitl === 1 ? '' : 's'}` : '', paused ? `${paused} paused ticket${paused === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')
  const where = auto.value?.final ? 'The final review' : pastLastStep.value ? 'The run, past its last step,' : plan.value ? planStepNo.value : `Loop ${auto.value?.loop ?? ''}`.trim()
  return w.only ? `${where} is waiting on you — ${what}` : `${where} needs you — ${what}`
})
const needsYouText = computed(() => {
  const w = needsYou.value
  if (!w) return ''
  const hitl = humanRows.value.some((r) => !r.pausedOnly)
  // Between loops: the pause itself says what waits behind them.
  if (waitsBetweenLoops.value) return `${auto.value!.paused!.detail}. Launch ${w.tickets.length === 1 ? 'it' : 'each'} into a herdr tab of its own and work it there.${herdrDown.value ? ' herdr isn\'t running — start it to launch.' : ''}`
  const rest = w.only ? `Nothing else is left in this ${plan.value ? 'step' : 'phase'}: the run stands still until ${w.tickets.length === 1 ? 'it is' : 'they are'} done.` : 'Its other tickets are still running; the run moves on once these are done too.'
  if (!hitl) return `Paused by hand — unpause and the run dispatches ${w.tickets.length === 1 ? 'it' : 'them'}. ${rest}`
  return `The run never starts a HITL ticket itself. Launch ${w.tickets.length === 1 ? 'it' : 'each'} into a herdr tab of its own and work it there. ${rest}${herdrDown.value ? ' herdr isn\'t running — start it to launch.' : ''}`
})

// Orchestrated mode: the tickets its orchestrator has claimed and not finished.
const flying = computed(() => {
  const a = auto.value
  if (!a) return []
  return inFlight(a, { tickets: props.tickets.map((t) => ({ key: t.key, status: t.status, frontier: false, hitl: false, blockers: [], claimed: !!t.assignee })) })
})

// The watchdog's view of the orchestrators — as stallOf, per session; the first stalled one is reported.
const orchestratorStall = computed(() => {
  const a = auto.value
  if (!a || effectiveOrchestration(a).mode !== 'orchestrated' || (a.phase !== 'implementing' && a.phase !== 'fixing')) return null
  const i = a.orchestrators.findIndex((o) => o.watch.stoppedSince)
  const w = a.orchestrators[i]?.watch
  if (!w) return null
  const who = a.orchestrators.length > 1 ? `Orchestrator ${i + 1}` : 'The orchestrator'
  return w.nudgedAt
    ? `${who} stopped with tickets open; the loop checked in with it ${since(w.nudgedAt)} ago and asks again every ${STALL_NUDGE_MS / 60_000}m — it may be waiting on a subagent's checks. Only a session that is gone gets replaced.`
    : `${who} stopped ${since(w.stoppedSince)} ago with tickets still open — the loop checks in with it after ${STALL_NUDGE_MS / 60_000}m.`
})

// The watchdog's view of a pending ticket: its session stopped with the
// ticket open, or already checked in with (it chooses: wait on, or close out).
function stallOf(t: Ticket): { icon: string; hint: string } | null {
  const w = auto.value?.watch[t.key]
  if (ticketDone(t) || !w?.stoppedSince) return null
  if (w.background) return { icon: 'i-lucide-hourglass', hint: `Its session stopped ${since(w.stoppedSince)} ago to wait for a background task it started — the loop leaves it alone until that ends.` }
  if (w.nudgedAt) {
    return {
      icon: 'i-lucide-alarm-clock',
      hint: `Its session stopped with ${t.key} open; the loop checked in with it ${since(w.nudgedAt)} ago${(w.checkIns ?? 0) > 1 ? ` (${w.checkIns} times since it last made progress)` : ''} and asks again every ${STALL_NUDGE_MS / 60_000}m — it may be waiting on its own checks. The loop only closes a ticket whose session is gone.`,
    }
  }
  return { icon: 'i-lucide-hourglass', hint: `Its session stopped ${since(w.stoppedSince)} ago with ${t.key} still open — the loop checks in with it after ${STALL_NUDGE_MS / 60_000}m.` }
}
const prDone = (p: LocalPr) => p.status === 'merged' || p.status === 'closed'

const endedText = computed(() => {
  const e = auto.value?.ended
  if (!e) return ''
  const when = localStamp(e.at)
  // It went past the human's tickets nothing waits behind: with one open when it came to end, no outcome report is written.
  const { work, report } = endedWithText(e.hitl ?? [], props.tickets, !!outcomeDoc.value)
  // A run that ended on its final review may leave findings for the human open.
  if (e.reason === 'complete' && auto.value?.history.at(-1)?.final) return `Auto mode finished — the build's final review ran, and what it could fix is merged (${when}).${report}`
  if (e.reason === 'complete') return `Auto mode finished — no ${work} work left (${when}).${report}`
  if (e.reason === 'stopped') return `Auto mode stopped at the end of a ${auto.value?.history.at(-1)?.plan ? 'plan step' : 'loop'}, as asked (${when}).`
  if (e.reason === 'plan-finished') return `The run plan finished (${when}) — open tickets remain; plan the next run in the Run setup tab.`
  return `Auto mode was turned off (${when}).`
})

// Every run that ends itself pushes the integration branch and opens its
// roll-up PR (server/utils/rollupPr.ts); a run turned off by hand doesn't.
const shipped = computed(() => (auto.value?.ended ? (auto.value.shipped ?? null) : null))
const shippedText = computed(() => {
  const s = shipped.value
  if (!s) return ''
  // Refused, its why already says how to ship it anyway.
  if (s.refused) return `The branch was not pushed: ${s.why}.`
  if (!s.ok) return `The branch was not pushed: ${s.why} — the Pull requests tab's roll-up PR button tries again.`
  if (!s.url) return `Pushed ${s.branch}; no pull request was opened (${s.why}).`
  return `${s.created ? `Pushed ${s.branch} and opened its roll-up PR.` : `Pushed ${s.branch} to its open roll-up PR.`}${s.sectionError ? ` Its Still to walk section was not written: ${s.sectionError}.` : ''}`
})

async function turnOffNow() {
  if (!window.confirm('Turn auto mode off now, mid-loop? Sessions already running in herdr carry on; the loop stops driving them.')) return
  await turnOff(props.project).catch(() => {})
}
</script>

<template>
  <section v-if="on && auto" class="mb-6 rounded-lg border px-4 py-3" :class="needsYou ? 'border-warning bg-warning/5 ring-2 ring-warning/40' : 'border-success/40 bg-success/5'">
    <!-- The strip: which loop, the phase stepper, and the stop controls -->
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-infinity" class="size-4" :class="needsYou ? 'text-warning' : 'text-success'" />
        <h2 class="text-sm font-semibold">
          <template v-if="auto.final">Final review</template>
          <template v-else-if="plan && pastLastStep">Run plan · after its last step</template>
          <template v-else-if="plan">Run plan · step {{ auto.cursor + 1 }} of {{ plan.steps.length }}</template>
          <template v-else>Loop {{ auto.loop }}</template>
        </h2>
        <UBadge v-if="auto.paused" color="warning" variant="subtle" size="sm">
          {{ auto.paused.reason === 'waiting-human' ? 'waiting on you' : auto.paused.reason === 'waiting-slot' ? 'waiting for the slot' : 'paused' }}
        </UBadge>
        <UBadge v-else-if="needsYou" color="warning" variant="solid" size="sm" icon="i-lucide-hand">waiting on you</UBadge>
      </div>

      <ol class="flex flex-wrap items-center gap-1 text-xs">
        <template v-for="(p, i) in phases" :key="p.phase">
          <li
            class="rounded-full px-2 py-0.5"
            :title="plan ? `Step ${i + 1}` : undefined"
            :class="
              i === phaseIndex
                ? 'bg-success text-inverted font-medium'
                : i < phaseIndex
                  ? 'bg-success/15 text-success'
                  : 'bg-elevated text-muted'
            "
          >
            {{ p.label }}
          </li>
          <UIcon v-if="i < phases.length - 1" name="i-lucide-chevron-right" class="size-3 text-dimmed" />
        </template>
      </ol>
      <span v-if="auto.phase !== 'idle'" class="text-xs text-muted">{{ since(auto.phaseStartedAt) }}</span>

      <div class="ml-auto flex items-center gap-1">
        <!-- Stop is moot once the project is finished and only its final review and report are left -->
        <UButton
          v-if="auto.phase === 'gate'"
          size="xs"
          color="success"
          icon="i-lucide-play"
          :loading="busy === 'continue'"
          @click="continueGate(project).catch(() => {})"
        >
          Continue
        </UButton>
        <UButton
          v-if="auto.phase !== 'reporting' && !auto.final && !auto.stopRequested"
          size="xs"
          color="warning"
          variant="soft"
          icon="i-lucide-octagon-pause"
          :loading="busy === 'stop'"
          @click="requestStop(project, true).catch(() => {})"
        >
          {{ plan ? 'Stop after this step' : 'Stop at the end of next loop' }}
        </UButton>
        <template v-else-if="auto.phase !== 'reporting' && !auto.final">
          <UTooltip
            :text="plan ? 'Auto mode turns off once the step in progress is finished; the rest of the plan stays in Run setup.' : 'Auto mode turns off once this loop\'s fixes are merged (or after the outcome report, if this loop finishes the project).'"
          >
            <UBadge color="warning" variant="subtle" icon="i-lucide-octagon-pause">
              {{ pastLastStep ? 'Stopping' : plan ? `Stopping after step ${auto.cursor + 1}` : `Stopping after loop ${auto.loop}` }}
            </UBadge>
          </UTooltip>
          <UButton size="xs" color="neutral" variant="soft" :loading="busy === 'stop'" @click="requestStop(project, false).catch(() => {})">
            Keep going
          </UButton>
        </template>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-power"
          :loading="busy === 'off'"
          @click="turnOffNow"
        >
          Turn off now
        </UButton>
      </div>
    </div>

    <!-- What the phase is doing, and what it's waiting on -->
    <div class="mt-2 flex flex-wrap items-center gap-1.5">
      <p class="mr-1 text-sm text-muted">{{ phaseText }}</p>
      <UTooltip v-if="orchestratorStall" :text="orchestratorStall">
        <UIcon name="i-lucide-alarm-clock" class="size-4 text-warning" />
      </UTooltip>
      <NuxtLink
        v-for="t in pending.tickets"
        :key="t.key"
        :to="`/tickets/${t.key}`"
        class="inline-flex items-center gap-1 rounded-md border border-default px-2 py-0.5 text-xs hover:bg-elevated"
        :class="ticketDone(t) && 'opacity-60'"
      >
        <UIcon
          :name="ticketDone(t) ? 'i-lucide-circle-check' : humanKeys.has(t.key) ? 'i-lucide-hand' : queuedKeys.has(t.key) ? 'i-lucide-list-ordered' : t.status === 'in_progress' || flying.includes(t.key) ? 'i-lucide-loader-circle' : 'i-lucide-circle-dashed'"
          :class="[ticketDone(t) ? 'text-success' : humanKeys.has(t.key) ? 'text-warning' : queuedKeys.has(t.key) ? 'text-amber-500' : 'text-muted', !ticketDone(t) && !humanKeys.has(t.key) && !queuedKeys.has(t.key) && (t.status === 'in_progress' || flying.includes(t.key)) && 'animate-spin']"
          class="size-3.5"
          :title="humanKeys.has(t.key) ? 'Waiting on you' : queuedKeys.has(t.key) ? 'Queued — starts as a session frees' : undefined"
        />
        <span class="font-mono">{{ t.key }}</span>
        <span class="max-w-48 truncate text-muted">{{ t.title }}</span>
        <span v-if="takenInKeys.has(t.key)" class="rounded bg-info/10 px-1 text-[10px] text-info" data-testid="auto-taken-in-chip" :title="`Not in the plan: taken into this step because ${takenIn!.blocks[t.key]!.join(', ')} waited behind it`">taken in</span>
        <UTooltip v-if="stallOf(t)" :text="stallOf(t)!.hint">
          <UIcon :name="stallOf(t)!.icon" class="size-3.5 text-warning" />
        </UTooltip>
      </NuxtLink>
      <span
        v-for="p in pending.prs"
        :key="p.key"
        class="inline-flex items-center gap-1 rounded-md border border-default px-2 py-0.5 text-xs"
        :class="prDone(p) && 'opacity-60'"
      >
        <UIcon
          :name="prDone(p) ? 'i-lucide-git-merge' : p.status === 'conflicted' ? 'i-lucide-git-pull-request-closed' : 'i-lucide-git-pull-request'"
          :class="prDone(p) ? 'text-success' : p.status === 'conflicted' ? 'text-error' : 'text-muted'"
          class="size-3.5"
        />
        <span class="font-mono">{{ p.key }}</span>
        <span class="text-muted">{{ p.status }}</span>
      </span>
      <NuxtLink
        v-if="auto.reviewKey"
        :to="reviewPath(auto.reviewKey)"
        class="text-xs text-primary hover:underline"
      >
        This {{ plan ? 'step' : 'loop' }}'s review
      </NuxtLink>
    </div>

    <!-- What the step in progress took in: the tickets outside it that its own waited behind -->
    <p v-if="takenIn && auto.phase === 'implementing'" class="mt-2 flex items-start gap-1.5 text-xs text-muted" data-testid="auto-taken-in">
      <UIcon name="i-lucide-corner-down-right" class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ takenIn.text }}</span>
    </p>
    <!-- A run plan's set-aside work: the HITL ticket and what waits behind it (the wait itself is the banner below) -->
    <p v-if="aside && aside.state !== 'running' && !waitsBetweenLoops" class="mt-2 flex items-start gap-1.5 text-xs text-muted" data-testid="auto-aside">
      <UIcon name="i-lucide-corner-down-right" class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ aside.text }}</span>
    </p>

    <!-- The run is waiting on the human's own tickets: say so loudly, and launch them from here -->
    <div v-if="needsYou" class="mt-3 rounded-md border border-warning bg-warning/10 px-3 py-2.5" role="alert">
      <div class="flex flex-wrap items-center gap-2">
        <UIcon name="i-lucide-hand" class="size-5 shrink-0 text-warning" />
        <p class="text-sm font-semibold">{{ needsYouTitle }}</p>
        <UButton
          v-if="unlaunched.length > 1"
          class="ml-auto"
          size="xs"
          color="warning"
          icon="i-lucide-terminal"
          :loading="launching === 'all'"
          :disabled="!herdrUp || !!launching"
          @click="launch()"
        >
          Launch all {{ unlaunched.length }} in herdr
        </UButton>
      </div>
      <p class="mt-0.5 text-xs text-muted">{{ needsYouText }}</p>
      <ul class="mt-2 flex flex-col gap-1">
        <li v-for="r in humanRows" :key="r.ticket.key" class="flex items-center gap-2 text-sm">
          <NuxtLink :to="`/tickets/${r.ticket.key}`" class="font-mono text-xs text-muted hover:underline">{{ r.ticket.key }}</NuxtLink>
          <span class="min-w-0 flex-1 truncate">{{ r.ticket.title }}</span>
          <UBadge v-if="r.pausedOnly" color="warning" variant="outline" size="xs">paused</UBadge>
          <HitlLaunchButton :row="r" :herdr-up="herdrUp" :launching="launching" @launch="launch([r.ticket.key])" @focus="focusTab(r.tab!)" @unpause="unpause(r.ticket)" />
        </li>
      </ul>
    </div>

    <!-- A pause, and the way out of it -->
    <UAlert
      v-if="auto.paused && !waitsBetweenLoops"
      class="mt-3"
      :color="pauseClearsItself(auto.paused.reason) ? 'info' : 'warning'"
      variant="subtle"
      :icon="auto.paused.reason === 'waiting-human' ? 'i-lucide-hand' : auto.paused.reason === 'waiting-slot' ? 'i-lucide-plug' : 'i-lucide-circle-pause'"
      :title="pauseTitle(auto.paused.reason)"
      :description="auto.paused.detail"
    >
      <template v-if="!pauseClearsItself(auto.paused.reason) || auto.paused.reason === 'waiting-slot'" #actions>
        <UButton size="xs" icon="i-lucide-rotate-ccw" :loading="busy === 'retry'" @click="retry(project).catch(() => {})">
          {{ auto.paused.reason === 'waiting-slot' ? 'Start anyway' : 'Retry step' }}
        </UButton>
      </template>
    </UAlert>
  </section>

  <p v-else-if="endedText" class="mb-6 flex flex-wrap items-center gap-2 text-xs text-muted">
    <UIcon name="i-lucide-infinity" class="size-4" />
    {{ endedText }}
    <NuxtLink v-if="auto?.ended?.reason === 'complete' && outcomeDoc" :to="`/docs/${outcomeDoc.key}`" class="text-primary hover:underline">
      Outcome report {{ outcomeDoc.key }}
    </NuxtLink>
    <span v-if="shippedText" :class="shipped?.ok ? '' : 'text-warning'">{{ shippedText }}</span>
    <a v-if="shipped?.url" :href="shipped.url" target="_blank" rel="noopener" class="text-primary hover:underline">Open pull request</a>
  </p>
</template>
