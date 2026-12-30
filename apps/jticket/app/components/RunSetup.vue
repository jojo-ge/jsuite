<script setup lang="ts">
// Run setup — the project page's tab for building a run plan by hand
// (~/utils/runPlan.ts) and for watching it run. Two panes, drawn from
// ~/utils/runSetupView.ts. On the left the whole plan: where it is, its
// buttons, and every step as one short row. On the right ONE step in full —
// its tickets with who runs each, what the plan's builder predicted and why,
// what a merge lands and how it checks the tip, what a review reads and what
// came of it. The right pane follows the run to the step in progress until a
// step is picked; the Steps / Graph toggle swaps it for the whole plan as a
// pipeline (RunPlanGraph). Every edit is behind a modal. Adding an implement
// step is a three-step wizard — pick the tickets, say who runs each (its own
// agent, or an orchestrator with others — model and effort per agent),
// confirm — and confirm puts it on the plan. Merge / review / gate steps have
// a small modal each; a step's Edit button reopens its modal to edit, move or
// remove it. Started, the plan is walked by auto mode's engine (the jButton
// turns on and <AutoLoopPanel> shows the step in progress); the steps it has
// started are locked and show what they did — the slice report their
// sessions read, their reviews, the fixes they filed. A step the run is
// waiting on the human for (its HITL tickets — never dispatched by the engine)
// says so in both panes and carries their Launch buttons (useHitlLauncher).
// Every edit saves straight away (PUT …/run-plan); a half-built draft is
// fine, and the problems that would stop it running show on the steps.
// Started, the plan is locked whole — Unlock & stop ends the run. A run that
// ended early leaves where it got to (auto.resume): Continue plan picks the
// plan up at that step, its finished steps shown done, and only the steps
// from there on are checked — Start from the top is the other button. The Build
// button hands the whole job to one Fable 5.2 session (`/jrunplan`): while
// it works (project.runPlanBuild) the tab is read-only too.
import type { Project, Ticket } from '~/utils/tracker'
import type { GraphTicketInfo } from '~/utils/runPlanGraph'
import {
  ARCH_DEFAULT,
  DEFAULT_DISPATCH,
  EFFORTS,
  PLAN_MODELS,
  PLAN_MODEL_KEYS,
  BUDGET_MIN,
  GROUP_MIN,
  STEP_BUDGET_MAX,
  STEP_ORCHESTRATORS_MAX,
  STEP_SESSIONS_MAX,
  stepShape,
  stepShapeLabel,
  PLAN_REVIEWERS_MAX,
  PLAN_REVIEWERS_MIN,
  REVIEW_DEFAULT,
  MERGE_VERIFY_DEFAULT,
  MERGE_VERIFY_LABELS,
  MERGE_VERIFY_WHY_MAX,
  coerceRunPlan,
  implementSummary,
  mergeVerifyFloor,
  mergeVerifyFloorNote,
  newPlanStep,
  reviewBaseOptions,
  reviewSummary,
  runnerLabel,
  stepGroupEntries,
  type Effort,
  type MergeVerify,
  type PlanModel,
  type PlanStep,
  type PlanStepKind,
  type PlanTicket,
  type RunPlan,
  type Runner,
  coerceVerifyCeiling,
} from '~/utils/runPlan'
import { SWEEP_LEVEL_LABELS } from '~/utils/autoLoop'
import { holdTickets } from '~/utils/hitlHold'
import { asideView } from '~/utils/setAside'
import { asideTicketText, minutesText, planRunState, runHolds, runSetupView, setupProblems, stepsTakenIn, takenInKeys, type RunSetupStep, type RunSetupStepState, type RunSetupTicket, type RunSetupTicketInput, type RunSetupTicketState } from '~/utils/runSetupView'

const props = defineProps<{ project: Project; tickets: Ticket[]; allTickets: Ticket[] }>()
// The codebase's cap on every check (Codebase settings → Verification): 'light' makes every merge light.
const { codebaseOf } = useCodebase()
const ceiling = computed(() => coerceVerifyCeiling(codebaseOf(props.project)?.verifyCeiling))
const { busy, startPlan, resumePlan, turnOff, continueGate } = useAutoLoop()
const { refresh } = useTracker()
const { openEditTicket } = useTrackerModals()
const toast = useToast()

const STEP_ICONS: Record<PlanStepKind, string> = {
  implement: 'i-lucide-hammer',
  merge: 'i-lucide-git-merge',
  review: 'i-lucide-scan-eye',
  gate: 'i-lucide-hand',
}

// ── The draft ──────────────────────────────────────────────────────────────
// A local copy the modals edit; saved on every confirm. The server's copy
// (project.runPlan, over /api/stream) replaces it whenever no save is pending.
const empty = (): RunPlan => ({ steps: [] })
const draft = ref<RunPlan>(coerceRunPlan(structuredClone(toRaw(props.project.runPlan))) ?? empty())
let saving = 0
watch(
  () => props.project.runPlan,
  (plan) => {
    if (!saving) draft.value = coerceRunPlan(structuredClone(toRaw(plan))) ?? empty()
  },
  { deep: true },
)
async function save() {
  saving++
  try {
    await $fetch(`/api/projects/${props.project.id}/run-plan`, { method: 'PUT', body: draft.value })
  } catch (err: any) {
    toast.add({
      title: 'Run setup',
      description: String(err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? err),
      icon: 'i-lucide-triangle-alert',
      color: 'error',
    })
    draft.value = coerceRunPlan(structuredClone(toRaw(props.project.runPlan))) ?? empty()
  } finally {
    saving = 0
    await refresh()
  }
}

// ── Running state ──────────────────────────────────────────────────────────
const auto = computed(() => props.project.auto ?? null)
// Where the run is in the draft (planRunState): walking it, or stopped with a
// step to continue at — matched by step id, so edits since the stop are
// allowed for (utils/autoLoop.ts resumePlanRun).
const run = computed(() => planRunState(auto.value, draft.value))
const planRunning = computed(() => run.value.planRunning)
const loopRunning = computed(() => run.value.loopRunning)
// A /jrunplan session is writing the plan — it owns the draft until it reports back.
const building = computed(() => !!props.project.runPlanBuild)
// The plan can be edited: not running (locked whole), not being built.
const editable = computed(() => !planRunning.value && !building.value)
// A stopped run, and where the draft would pick it up.
const resume = computed(() => (!auto.value?.enabled && auto.value?.resume) || null)
const resumeStart = computed(() => run.value.resumeStart)
// Continue has something to do: a stopped run, and a step left after where it got to.
const canResume = computed(() => run.value.canResume)
// Steps the running plan has started (finished, skipped, or in progress) are
// locked. Stopped, the steps the run finished aren't locked — but they're not
// re-checked either: Continue skips them, and their tickets have moved on.
const frozen = computed(() => run.value.frozen)
const locked = (i: number) => !editable.value || (planRunning.value && i < frozen.value)
// The HITL tickets that hold the run, and the running step's paused ones: the
// engine waits on them and never starts them, so the step says it is waiting on the human and launches them.
const { wait: needsYou, rows: humanRows, rowOf: humanRow, unlaunched, herdrUp, herdrDown, launching, launch, focusTab, unpause } = useHitlLauncher(() => props.project, () => props.tickets)
// Past the last step there is no step to stand at: the run waits there for the answer to what it set aside.
const pastLast = computed(() => run.value.pastLast)
const needsYouAt = computed(() => (planRunning.value && needsYou.value && !pastLast.value ? auto.value!.cursor : -1))
const needsYouPast = computed(() => planRunning.value && pastLast.value && !!needsYou.value)
// The plan's set-aside work, in the words the strip and the Running card use (asideView).
// The project's tickets as the HITL rule reads them.
const ruleTickets = computed(() => holdTickets(props.project.mode, props.tickets, props.allTickets, props.project.share))
const asideNow = computed(() => asideView(auto.value, ruleTickets.value))
// The gate the run is standing at.
const atGate = (i: number) => planRunning.value && auto.value!.cursor === i && auto.value!.phase === 'gate'

// ── Steps or graph ─────────────────────────────────────────────────────────
// The right pane two ways: one step in full ('board' — the stored value
// predates the two panes), or the whole plan as a graph (RunPlanGraph: ticket
// cards, orchestrator boxes, review brackets, blocker arrows). Remembered per
// browser.
const view = ref<'board' | 'graph'>('board')
const VIEW_KEY = 'jticket:run-setup:view'
onMounted(() => {
  try {
    if (localStorage.getItem(VIEW_KEY) === 'graph') view.value = 'graph'
  } catch {}
})
watch(view, (v) => {
  try {
    localStorage.setItem(VIEW_KEY, v)
  } catch {}
})
const graphInfo = computed<Record<string, GraphTicketInfo>>(() => {
  const mine = new Set(props.tickets.map((t) => t.id))
  const outside = [...new Set(props.tickets.flatMap((t) => t.blockedBy))].filter((id) => !mine.has(id))
  const rows = [...props.tickets, ...outside.map((id) => byId.value.get(id)).filter((t): t is Ticket => !!t)]
  return Object.fromEntries(
    rows.map((t) => [
      t.key,
      { key: t.key, title: t.title, hitl: waitsOnHuman(props.project.mode, t), paused: isPaused(t), finished: isFinished(t.status), blockedBy: t.blockedBy.map((id) => byId.value.get(id)?.key).filter((k): k is string => !!k) },
    ]),
  )
})
const GRAPH_COLOR: Record<RunSetupStepState, 'success' | 'info' | 'neutral' | 'warning'> = { done: 'success', skipped: 'neutral', running: 'info', next: 'info', paused: 'warning', you: 'warning', resume: 'warning', todo: 'neutral' }
const graphStates = computed(() => planView.value.steps.map((s) => (s.stateLabel ? { label: s.stateLabel, color: GRAPH_COLOR[s.state] } : null)))
const graphFinalState = computed(() => (planView.value.final?.state === 'running' ? { label: planView.value.final.stateLabel, color: 'info' as const } : null))
const graphRecords = computed(() => planView.value.steps.map((s) => s.record ?? undefined))
const graphSliceDocs = computed(() => planView.value.steps.map((s) => s.sliceDoc))
const graphTakenIn = computed(() => stepsTakenIn(planView.value))
function editAt(i: number) {
  const step = draft.value.steps[i]
  if (!step) return
  pickedId.value = step.id
  startEdit(step, i)
}
function openKey(key: string) {
  const t = byKey.value.get(key)
  if (t) openEditTicket(t)
}

// ── Tickets ────────────────────────────────────────────────────────────────
const byKey = computed(() => new Map(props.allTickets.map((t) => [t.key, t])))
const byId = computed(() => new Map(props.allTickets.map((t) => [t.id, t])))
const placed = computed(() => new Map(draft.value.steps.flatMap((s, i) => s.tickets.map((k) => [k, i] as const))))
const openTickets = computed(() =>
  props.tickets
    .filter((t) => !isFinished(t.status))
    .sort((a, b) => Number(a.key.split('-').pop()) - Number(b.key.split('-').pop())),
)
const unplaced = computed(() => openTickets.value.filter((t) => !placed.value.has(t.key)))
const openBlockers = (t: Ticket) => openBlockersOf(t, props.allTickets)
const planTickets = computed<PlanTicket[]>(() => {
  const mine = new Set(props.tickets.map((t) => t.id))
  const outside = [...new Set(props.tickets.flatMap((t) => t.blockedBy))].filter((id) => !mine.has(id))
  return [...props.tickets, ...outside.map((id) => byId.value.get(id)).filter((t): t is Ticket => !!t)].map((t) => ({
    key: t.key,
    status: t.status,
    // As the server reads it (planTickets): a contract's decisions are settled before the first step.
    blockedBy: t.blockedBy.flatMap((id) => { const b = byId.value.get(id); return b && !isDecisionsTicket(b) ? [b.key] : [] }),
  }))
})
const problems = computed(() => setupProblems(draft.value, run.value, planTickets.value, ruleTickets.value))
const runHeld = computed(() => runHolds(auto.value, run.value, ruleTickets.value))
const problemsOf = (id: string) => problems.value.filter((p) => p.stepId === id)
const problemsForTicket = (key: string) => problems.value.filter((p) => p.message.startsWith(`${key} `))
const planWide = computed(() => problems.value.filter((p) => !p.stepId))

// What a step's agents run as. A step always carries its own dispatch once
// the wizard has touched it; an older one falls back to the run's setting.
const runDefault = computed(() => auto.value?.orchestration ?? DEFAULT_DISPATCH)
const groupEntries = (s: PlanStep) => stepGroupEntries(s, runDefault.value)

// ── What the two panes draw ────────────────────────────────────────────────
// A minute clock for "12m so far".
const clock = ref(Date.now())
let tick: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  tick = setInterval(() => (clock.value = Date.now()), 30_000)
})
onBeforeUnmount(() => clearInterval(tick))
// …and the tickets the run's steps took in, which no step of the plan names (runTakenIn, a finished step's record).
const tookIn = computed(() => takenInKeys(auto.value, run.value))
const viewTickets = computed<RunSetupTicketInput[]>(() =>
  [...new Set([...draft.value.steps.flatMap((s) => s.tickets), ...tookIn.value])].flatMap((k) => {
    const t = byKey.value.get(k)
    return t ? [{ key: t.key, title: t.title, status: t.status, hitl: heldFromAgents(props.project.mode, t), pickedUpAt: t.pickedUpAt, completedAt: t.completedAt, blockers: openBlockers(t).map((b) => b.key) }] : []
  }),
)
const planView = computed(() => runSetupView({ plan: draft.value, auto: auto.value, tickets: viewTickets.value, problems: problems.value, wait: needsYou.value, runDefault: runDefault.value, now: clock.value, ceiling: ceiling.value, aside: asideNow.value }))

// The step on the right: the one picked, else the one the run is in (or would
// continue at), else the first. Picking nothing follows the run.
const pickedId = ref('')
const selected = computed<RunSetupStep | null>(() => planView.value.steps.find((s) => s.id === pickedId.value) ?? planView.value.steps[planView.value.cursor] ?? (pastLast.value ? planView.value.steps.at(-1) : planView.value.steps[0]) ?? null)
const following = computed(() => !planView.value.steps.some((s) => s.id === pickedId.value))
function showStep(i: number) {
  const s = planView.value.steps[i]
  if (!s) return
  // Picking the step the run is in is the same as following it.
  pickedId.value = i === planView.value.cursor ? '' : s.id
  view.value = 'board'
}
const neighbour = (by: -1 | 1) => (selected.value ? (planView.value.steps[selected.value.index + by] ?? null) : null)

const STATE_TONE: Record<RunSetupStepState, { dot: string; text: string }> = {
  done: { dot: 'bg-success', text: 'text-success' },
  skipped: { dot: 'bg-neutral-400', text: 'text-dimmed' },
  running: { dot: 'bg-info', text: 'text-info' },
  next: { dot: 'bg-info/50', text: 'text-info' },
  paused: { dot: 'bg-warning', text: 'text-warning' },
  you: { dot: 'bg-warning', text: 'text-warning' },
  resume: { dot: 'bg-warning', text: 'text-warning' },
  todo: { dot: 'bg-neutral-300', text: 'text-muted' },
}
const TICKET_STATE: Record<RunSetupTicketState, { icon: string; tone: string; label: string }> = {
  done: { icon: 'i-lucide-circle-check', tone: 'text-success', label: 'done' },
  running: { icon: 'i-lucide-loader-circle', tone: 'text-info', label: 'in progress' },
  stalled: { icon: 'i-lucide-alarm-clock', tone: 'text-warning', label: 'session stopped — the run checks in with it' },
  queued: { icon: 'i-lucide-list-ordered', tone: 'text-amber-600', label: 'queued' },
  you: { icon: 'i-lucide-hand', tone: 'text-warning', label: 'waiting on you' },
  aside: { icon: 'i-lucide-corner-down-right', tone: 'text-warning', label: 'set aside' },
  todo: { icon: 'i-lucide-circle-dashed', tone: 'text-dimmed', label: 'to do' },
}
const ticketStateText = (t: RunSetupTicket) => (t.state === 'aside' ? asideTicketText(t, pausedOnly(t.key)) : TICKET_STATE[t.state].label)
const MODEL_TONE: Record<PlanModel, string> = {
  fable: 'bg-violet-500/15 text-violet-600 dark:text-violet-300',
  opus: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  sonnet: 'bg-teal-500/15 text-teal-700 dark:text-teal-300',
  haiku: 'bg-neutral-500/15 text-neutral-600 dark:text-neutral-300',
}
const RISK_TONE = { low: 'text-success', medium: 'text-warning', high: 'text-error' } as const

// A step row's time: what it took, else what it is predicted to take.
const rowTime = (s: RunSetupStep) => (s.took != null ? minutesText(s.took) : s.est != null ? `≈${minutesText(s.est)}` : '')
const ticketTime = (t: RunSetupTicket) => {
  const predicted = t.est != null ? `predicted ${minutesText(t.est)}` : 'no prediction'
  if (t.state === 'done') return t.actual != null ? `took ${minutesText(t.actual)} · ${predicted}` : predicted
  if (t.elapsed != null) return `${minutesText(t.elapsed)} so far · ${predicted}`
  return predicted
}
// Paused by hand and not HITL: the run dispatches it itself once unpaused.
const pausedOnly = (key: string) => {
  const t = byKey.value.get(key)
  return !!t && !waitsOnHuman(props.project.mode, t)
}
// The selected implement step's tickets, by who runs them: its own agents in queue order, then each orchestrator's.
const sections = computed(() => {
  const s = selected.value
  if (!s || s.kind !== 'implement') return []
  const queueHint = !s.soloSlots
    ? `none can run beside ${s.groups.length} orchestrators`
    : s.solo.length > s.soloSlots
      ? `${s.soloSlots} at once, in this order — at most ${STEP_SESSIONS_MAX} sessions run at once in a step (an orchestrator counts as one); the rest start as sessions free`
      : 'all start when the step does'
  return [
    ...(s.solo.length ? [{ title: 'Own agent each', hint: queueHint, error: !s.soloSlots, icon: 'i-lucide-user-round', queue: true, tickets: s.solo }] : []),
    ...s.groups.map((g) => ({ title: `Orchestrator ${g.n}`, hint: `Fable 5.2 working these through ${g.runnerText} subagents, ${g.budget} in flight`, error: false, icon: 'i-lucide-bot', queue: false, tickets: g.tickets })),
  ]
})
// The implement steps a review reads.
const reads = computed(() => {
  const s = selected.value
  if (!s?.review) return []
  return planView.value.steps.filter((x) => x.index > s.review!.fromStep && x.index < s.index && x.kind === 'implement')
})

// ── The modal ──────────────────────────────────────────────────────────────
const open = ref(false)
const editing = ref<PlanStep | null>(null) // null = adding
const kind = ref<PlanStepKind>('implement')
const wizard = ref(0) // implement: 0 tickets, 1 who runs each, 2 confirm
const picked = ref<string[]>([])
const search = ref('')
const model = ref<PlanModel>(DEFAULT_DISPATCH.model)
const effort = ref<Effort>(DEFAULT_DISPATCH.effort)
const budget = ref(DEFAULT_DISPATCH.budget)
const groups = ref<string[][]>([])
// One per group, aligned with `groups`: the orchestrator's own model/effort for its subagents (null = the step's).
const groupRunners = ref<Array<Runner | null>>([])
const runners = ref<Record<string, Runner>>({})
const reviewers = ref(PLAN_REVIEWERS_MIN)
const base = ref('')
const review = ref({ ...REVIEW_DEFAULT, arch: null as Runner | null })
const note = ref('')
const verify = ref<MergeVerify>(MERGE_VERIFY_DEFAULT)
const verifyWhy = ref('')
const position = ref(0)

function reset() {
  wizard.value = 0
  picked.value = []
  search.value = ''
  model.value = DEFAULT_DISPATCH.model
  effort.value = DEFAULT_DISPATCH.effort
  budget.value = DEFAULT_DISPATCH.budget
  groups.value = []
  groupRunners.value = []
  runners.value = {}
  reviewers.value = PLAN_REVIEWERS_MIN
  base.value = ''
  review.value = { ...REVIEW_DEFAULT, arch: null }
  note.value = ''
  verify.value = MERGE_VERIFY_DEFAULT
  verifyWhy.value = ''
}
function startAdd(k: PlanStepKind) {
  reset()
  editing.value = null
  kind.value = k
  position.value = draft.value.steps.length
  if (k === 'merge') {
    const step = newPlanStep(draft.value, 'merge')
    draft.value.steps.push(step)
    pickedId.value = step.id
    void save()
    return
  }
  open.value = true
}
function startEdit(step: PlanStep, i: number) {
  if (locked(i)) return
  reset()
  editing.value = step
  kind.value = step.kind
  position.value = i
  picked.value = [...step.tickets]
  const d = step.dispatch ?? runDefault.value
  model.value = d.model
  effort.value = d.effort
  budget.value = d.budget
  const entries = groupEntries(step)
  groups.value = entries.map((e) => [...e.tickets])
  groupRunners.value = entries.map((e) => (e.runner.model === d.model && e.runner.effort === d.effort ? null : { ...e.runner }))
  runners.value = { ...step.runners }
  reviewers.value = step.reviewers
  base.value = step.base
  review.value = { ...step.review, arch: step.review.arch ? { ...step.review.arch } : null }
  note.value = step.note
  verify.value = step.verify
  verifyWhy.value = step.verifyWhy
  wizard.value = step.kind === 'implement' ? 2 : 0
  open.value = true
}

// Wizard 1 · tickets: the open tickets not placed in another step.
const choices = computed(() => {
  const s = search.value.trim().toLowerCase()
  return openTickets.value
    .filter((t) => {
      const at = placed.value.get(t.key)
      return at === undefined || (editing.value && draft.value.steps[at]?.id === editing.value.id)
    })
    .filter((t) => !s || t.key.toLowerCase().includes(s) || t.title.toLowerCase().includes(s))
})
const togglePick = (k: string, on: boolean) => {
  picked.value = on ? [...new Set([...picked.value, k])] : picked.value.filter((x) => x !== k)
}
// Where a blocker sits, from the new step's point of view.
function blockerWhere(b: Ticket): { label: string; color: 'success' | 'info' | 'error' | 'warning' } {
  if (isFinished(b.status)) return { label: 'done', color: 'success' }
  const i = placed.value.get(b.key)
  if (i !== undefined && !(editing.value && draft.value.steps[i]?.id === editing.value.id)) return { label: `step ${i + 1}`, color: i < position.value ? 'info' : 'error' }
  if (picked.value.includes(b.key)) return { label: 'this step', color: 'error' }
  if (!props.tickets.some((t) => t.id === b.id)) return { label: 'other project', color: 'warning' }
  return { label: 'not in plan', color: 'error' }
}

// Wizard 2 · who runs each: `groups` = the orchestrators' tickets; a picked
// ticket in no group runs as its own agent, on `runners[k]` or the step's model/effort.
// Groups and their runners move together: dropping an emptied group drops its runner.
function setGroups(next: Array<{ tickets: string[]; runner: Runner | null }>) {
  const kept = next.filter((e) => e.tickets.length)
  groups.value = kept.map((e) => e.tickets)
  groupRunners.value = kept.map((e) => e.runner)
}
const groupPairs = () => groups.value.map((g, i) => ({ tickets: [...g], runner: groupRunners.value[i] ?? null }))
watch(picked, (keys) => {
  setGroups(groupPairs().map((e) => ({ ...e, tickets: e.tickets.filter((k) => keys.includes(k)) })))
  for (const k of Object.keys(runners.value)) if (!keys.includes(k)) delete runners.value[k]
})
const solos = computed(() => picked.value.filter((k) => !groups.value.some((g) => g.includes(k))))
// The queue: `picked` is the step's ticket order — own agents start in it, as sessions allow.
function moveTicket(k: string, by: -1 | 1) {
  const i = picked.value.indexOf(k)
  const j = i + by
  if (i < 0 || j < 0 || j >= picked.value.length) return
  const next = [...picked.value]
  next.splice(i, 1)
  next.splice(j, 0, k)
  picked.value = next
}
const liveGroups = computed(() => groups.value.filter((g) => g.length).length)
const builtShape = computed(() => stepShape({ tickets: picked.value, groups: groups.value }))
const soloPlace = (k: string) => solos.value.indexOf(k) + 1
const soloQueued = (k: string) => soloPlace(k) > builtShape.value.soloSlots
const runnerIdOf = (k: string): string => {
  const gi = groups.value.findIndex((g) => g.includes(k))
  return gi < 0 ? 'solo' : String(gi)
}
function setRunnerId(k: string, v: string) {
  const next = groupPairs().map((e) => ({ ...e, tickets: e.tickets.filter((x) => x !== k) }))
  if (v !== 'solo') {
    const gi = Number(v)
    while (next.length <= gi) next.push({ tickets: [], runner: null })
    next[gi]!.tickets.push(k)
    delete runners.value[k]
  }
  setGroups(next)
}
// An orchestrator group's own runner — shown as the step's until changed; set back to the step's = cleared.
const groupRunnerFor = (gi: number): Runner => groupRunners.value[gi] ?? { model: model.value, effort: effort.value }
function setGroupRunner(gi: number, patch: Partial<Runner>) {
  const next = { ...groupRunnerFor(gi), ...patch }
  const list = groups.value.map((_, i) => groupRunners.value[i] ?? null)
  list[gi] = next.model === model.value && next.effort === effort.value ? null : next
  groupRunners.value = list
}
// Two orchestrators run alone: with both boxes filled, "its own agent" is off the menu.
const runnerItems = computed(() => [
  { label: 'Its own agent', value: 'solo', disabled: liveGroups.value >= STEP_ORCHESTRATORS_MAX },
  ...groups.value.map((g, i) => ({ label: `Orchestrator ${i + 1} (${g.length})`, value: String(i) })),
  ...(groups.value.length < STEP_ORCHESTRATORS_MAX ? [{ label: `+ New orchestrator ${groups.value.length + 1}`, value: String(groups.value.length) }] : []),
])
const soloOf = (k: string): Runner => runners.value[k] ?? { model: model.value, effort: effort.value }
function setSolo(k: string, patch: Partial<Runner>) {
  const next = { ...soloOf(k), ...patch }
  if (next.model === model.value && next.effort === effort.value) delete runners.value[k]
  else runners.value[k] = next
}
const modelItems = PLAN_MODEL_KEYS.map((m) => ({ label: PLAN_MODELS[m].label, value: m }))
const effortItems = EFFORTS.map((e) => ({ label: e, value: e }))
// Never 1: an orchestrator running one subagent at a time costs more than the work (BUDGET_MIN).
const budgetItems = Array.from({ length: STEP_BUDGET_MAX - BUDGET_MIN + 1 }, (_, i) => ({ label: String(BUDGET_MIN + i), value: BUDGET_MIN + i }))
const reviewerItems = Array.from({ length: PLAN_REVIEWERS_MAX - PLAN_REVIEWERS_MIN + 1 }, (_, i) => ({ label: `${PLAN_REVIEWERS_MIN + i} reviewers`, value: PLAN_REVIEWERS_MIN + i }))

// What the step would be, as built so far — and the plan with it in, validated.
const built = computed<PlanStep>(() => {
  const stepBase = editing.value ?? newPlanStep(draft.value, kind.value)
  const orch = groups.value.filter((g) => g.length)
  const implement = kind.value === 'implement'
  return {
    ...stepBase,
    kind: kind.value,
    tickets: implement ? [...picked.value] : [],
    dispatch: implement ? { mode: orch.length ? 'orchestrated' : 'sessions', model: model.value, effort: effort.value, budget: budget.value, orchestrators: Math.max(1, orch.length) } : null,
    groups: implement ? orch.map((g) => [...g]) : [],
    groupRunners: implement ? orch.map((_, i) => groupRunners.value[i] ?? null) : [],
    runners: implement ? Object.fromEntries(Object.entries(runners.value).filter(([k]) => solos.value.includes(k))) : {},
    reviewers: kind.value === 'review' ? reviewers.value : stepBase.reviewers,
    base: kind.value === 'review' ? base.value : '',
    review: kind.value === 'review' ? { ...review.value, arch: review.value.arch ? { ...review.value.arch } : null } : stepBase.review,
    note: kind.value === 'gate' ? note.value.trim() : '',
    verify: kind.value === 'merge' ? verify.value : MERGE_VERIFY_DEFAULT,
    verifyWhy: kind.value === 'merge' ? verifyWhy.value.trim().slice(0, MERGE_VERIFY_WHY_MAX) : '',
  }
})
const previewPlan = computed<RunPlan>(() => {
  const steps = draft.value.steps.filter((s) => s.id !== editing.value?.id)
  steps.splice(Math.min(position.value, steps.length), 0, built.value)
  return { steps }
})
// Where the merge being edited would sit: on the floor it runs a level whatever is picked — light right before a review, and as the plan's last merge.
const previewFloor = computed(() => mergeVerifyFloor(previewPlan.value, previewPlan.value.steps.findIndex((s) => s.id === built.value.id), ceiling.value))
const previewFloorNote = computed(() => mergeVerifyFloorNote(previewFloor.value))
// The floor is always light, so it overrides only a full pick.
const previewFloorOverrides = computed(() => !!previewFloor.value && verify.value !== 'light')
const verifyItems: Array<{ value: MergeVerify; label: string; hint: string }> = [
  { value: 'full', label: 'Full gate', hint: "The codebase's whole pre-PR gate on the merged tip — every suite." },
  { value: 'light', label: 'Light check', hint: "Lint, typecheck and the merged PRs' own tests, filtered down — no whole suite. The full gate runs later in the run." },
]
const previewProblems = computed(() => setupProblems(previewPlan.value, run.value, planTickets.value, ruleTickets.value).filter((p) => p.stepId === built.value.id))
const summary = computed(() => (kind.value === 'implement' ? implementSummary(built.value, runDefault.value) : reviewSummary(built.value)))
const builtShapeLabel = computed(() => stepShapeLabel(built.value, runDefault.value))
const positionItems = computed(() => {
  const n = draft.value.steps.filter((s) => s.id !== editing.value?.id).length
  return Array.from({ length: n - frozen.value + 1 }, (_, i) => frozen.value + i).map((i) => ({ label: i === 0 ? 'first' : i === n ? 'last' : `after step ${i}`, value: i }))
})
const readsSliceAt = (pos: number) => previewPlan.value.steps.slice(0, pos).some((s) => s.kind === 'implement')

async function confirm() {
  // The step just added or edited is the one to look at.
  pickedId.value = built.value.id
  draft.value = previewPlan.value
  open.value = false
  await save()
}
async function removeEditing() {
  if (!editing.value) return
  const gone = editing.value
  draft.value.steps = draft.value.steps.filter((s) => s.id !== gone.id)
  for (const s of draft.value.steps) if (s.base === gone.id) s.base = ''
  open.value = false
  await save()
}
async function clearPlan() {
  if (!window.confirm('Clear the whole plan?')) return
  draft.value = empty()
  await save()
}

// ── Building with an agent ─────────────────────────────────────────────────
// One Fable 5.2 session reads the project and writes the plan (POST
// …/run-plan/build → /jrunplan in herdr). It replaces whatever is drafted.
const buildBusy = ref<'' | 'build' | 'cancel'>('')
const buildBlocker = computed(() => {
  if (!props.project.repo) return 'This project has no repo — set one first; the builder reads its code.'
  if (loopRunning.value) return 'The jButton loop is running — turn it off first.'
  return ''
})
async function buildWithAgent() {
  if (buildBlocker.value || !editable.value) return
  const n = draft.value.steps.length
  if (n && !window.confirm(`Replace the current plan (${n} step${n === 1 ? '' : 's'}) with one Fable 5.2 builds? It reads the project, its docs, every open ticket and the code, then writes the plan here.`)) return
  buildBusy.value = 'build'
  try {
    await $fetch(`/api/projects/${props.project.id}/run-plan/build`, { method: 'POST', body: {} })
    toast.add({ title: 'Run setup', description: 'Fable 5.2 is building the plan in herdr — this tab is read-only until it reports back.', icon: 'i-lucide-wand-sparkles' })
  } catch (err: any) {
    toast.add({ title: 'Run setup', description: String(err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? err), icon: 'i-lucide-triangle-alert', color: 'error' })
  } finally {
    buildBusy.value = ''
    await refresh()
  }
}
async function cancelBuild() {
  if (!window.confirm('Cancel the build? Its herdr pane is closed; whatever it saved so far stays as the draft.')) return
  buildBusy.value = 'cancel'
  try {
    await $fetch(`/api/projects/${props.project.id}/run-plan/build`, { method: 'DELETE' })
  } catch (err: any) {
    toast.add({ title: 'Run setup', description: String(err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? err), icon: 'i-lucide-triangle-alert', color: 'error' })
  } finally {
    buildBusy.value = ''
    await refresh()
  }
}

// ── Unlocking ──────────────────────────────────────────────────────────────
// A running plan is locked whole. Unlocking it IS stopping the run (auto
// turns off now; sessions already in herdr carry on) — the strip's "Stop
// after this step" is the gentler way out.
async function unlockAndStop() {
  const n = (auto.value?.cursor ?? 0) + 1
  if (!window.confirm(`Unlock ${props.project.key}'s plan? That stops the run now — step ${n} is abandoned (sessions already running in herdr carry on), and Continue plan picks it up again from step ${n}. To finish the step first, use "Stop after this step" on the strip above.`)) return
  await turnOff(props.project).catch(() => {})
}
const canNext = computed(() => (wizard.value === 0 ? picked.value.length > 0 : true))
const title = computed(() => {
  const what = editing.value ? `Edit step ${position.value + 1}` : 'Add a step'
  if (kind.value !== 'implement') return `${what} · ${kind.value}`
  return `${what} · implement · ${['1 of 3 — pick the tickets', '2 of 3 — who runs each', '3 of 3 — confirm'][wizard.value]}`
})

// ── Starting ───────────────────────────────────────────────────────────────
// With a stopped run to continue, Continue plan is the main button and
// `problems` covers only the steps from there on; Start from the top is
// checked whole by the server (its 409 comes back as a toast).
const startBlocker = computed(() => {
  const p = props.project
  if (!p.repo) return 'This project has no repo — set one first.'
  if (!p.integrationBranch) return 'Cut an integration branch first (the Branch button) — merges land on it.'
  if (loopRunning.value) return 'The jButton loop is running — turn it off to run a plan instead.'
  if (!canResume.value && !draft.value.steps.some((s) => s.kind === 'implement')) return 'Add an implement step — nothing would run.'
  if (problems.value.length) return 'Fix the problems on the steps first.'
  return ''
})
const resumeLabel = computed(() => (!canResume.value ? 'Continue plan' : pastLast.value ? 'Continue plan · set-aside work' : `Continue plan · step ${resumeStart.value!.cursor + 1}`))
const resumeHint = computed(() =>
  !canResume.value
    ? ''
    : pastLast.value
      ? `Pick the plan up where the run stopped ${stoppedAgo.value}: every step stays done, and the run finishes what it set aside${planView.value.aside ? ` — ${planView.value.aside.tickets.join(', ')}` : ''}, then ends with the final review and the push; the plan locks until the run ends`
      : `Pick the plan up where the run stopped ${stoppedAgo.value}: steps ${resumeStart.value!.cursor} and before stay done, step ${resumeStart.value!.cursor + 1} runs next; the plan locks until the run ends`,
)
const stoppedAgo = computed(() => (resume.value?.stoppedAt ? new Date(resume.value.stoppedAt).toLocaleString() : ''))
async function start() {
  if (startBlocker.value) return
  const n = draft.value.steps.length
  const again = canResume.value ? ` The stopped run is forgotten: steps it already finished run again (finished tickets are skipped, reviews are not).` : ''
  if (!window.confirm(`Run ${props.project.key}'s plan — ${n} step${n === 1 ? '' : 's'}, top to bottom? Hand dispatch of AFK tickets is off while it runs.${again}`)) return
  await startPlan(props.project).catch(() => {})
}
async function resumeRun() {
  if (startBlocker.value || !canResume.value) return
  const { cursor } = resumeStart.value!
  const left = draft.value.steps.length - cursor
  if (pastLast.value) {
    if (!window.confirm(`Continue ${props.project.key}'s plan past its last step? Every step stays done; the run finishes ${planView.value.aside?.tickets.join(', ') || 'what it set aside'} — waiting for the HITL ticket that holds it, when one still does — then ends with the final review and the push. Hand dispatch of AFK tickets is off while it runs.`)) return
    await resumePlan(props.project).catch(() => {})
    return
  }
  if (!window.confirm(`Continue ${props.project.key}'s plan from step ${cursor + 1} — ${left} step${left === 1 ? '' : 's'} left? The steps before it stay done; its checkpoints carry over. Hand dispatch of AFK tickets is off while it runs.`)) return
  await resumePlan(props.project).catch(() => {})
}
</script>

<template>
  <section class="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
    <!-- Left: the whole plan — where it is, its buttons, every step as one row -->
    <aside class="rounded-lg border border-default lg:sticky lg:top-4">
      <div class="border-b border-default p-3">
        <div class="flex items-center gap-2">
          <p class="text-xs font-medium uppercase tracking-wide text-muted">Run plan</p>
          <UTooltip v-if="planRunning" text="Locked while it runs"><UIcon name="i-lucide-lock" class="size-3.5 text-dimmed" /></UTooltip>
          <div class="ml-auto flex overflow-hidden rounded-md border border-default text-xs" role="tablist" aria-label="Steps or graph">
            <button type="button" role="tab" class="flex items-center gap-1 px-2 py-0.5" :class="view === 'board' ? 'bg-elevated font-medium' : 'text-muted hover:bg-elevated/50'" :aria-selected="view === 'board'" @click="view = 'board'"><UIcon name="i-lucide-layout-list" class="size-3.5" /> Steps</button>
            <button type="button" role="tab" class="flex items-center gap-1 px-2 py-0.5" :class="view === 'graph' ? 'bg-elevated font-medium' : 'text-muted hover:bg-elevated/50'" :aria-selected="view === 'graph'" @click="view = 'graph'"><UIcon name="i-lucide-git-fork" class="size-3.5" /> Graph</button>
          </div>
        </div>
        <p class="mt-1.5 text-sm">{{ building ? 'Fable 5.2 is building the plan — read-only until it reports back.' : planView.status }}</p>
        <template v-if="planView.totals.tickets">
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated">
            <div class="h-full rounded-full bg-success transition-all" :style="{ width: `${(planView.totals.done / planView.totals.tickets) * 100}%` }" />
          </div>
          <p class="mt-1 text-xs text-muted">{{ planView.totals.done }} of {{ planView.totals.tickets }} tickets done</p>
        </template>
        <button v-if="needsYouAt >= 0" type="button" class="mt-2 flex w-full items-center gap-1.5 rounded-md border border-warning bg-warning/10 px-2 py-1 text-left text-xs font-medium" @click="showStep(needsYouAt)">
          <UIcon name="i-lucide-hand" class="size-3.5 shrink-0 text-warning" />Step {{ needsYouAt + 1 }} {{ needsYou!.only ? 'is waiting on you' : 'needs you' }}
        </button>
        <!-- past the last step: the run waits for the answer to what it set aside, and launches from here -->
        <div v-if="needsYouPast" class="mt-2 rounded-md border border-warning bg-warning/10 px-2 py-1.5" role="alert" data-testid="run-setup-aside-wait">
          <p class="flex items-center gap-1.5 text-xs font-medium"><UIcon name="i-lucide-hand" class="size-3.5 shrink-0 text-warning" />Every step is done — the run {{ needsYou!.only ? 'is waiting on you' : 'needs you' }}</p>
          <p v-if="planView.aside" class="mt-1 text-xs text-muted">{{ planView.aside.line }}</p>
          <p v-if="herdrDown" class="mt-1 text-xs text-warning">herdr isn't running — start it to launch.</p>
          <ul class="mt-1.5 flex flex-col gap-1">
            <li v-for="r in humanRows" :key="r.ticket.key" class="flex items-center gap-1.5 text-xs">
              <NuxtLink :to="`/tickets/${r.ticket.key}`" class="font-mono text-muted hover:underline">{{ r.ticket.key }}</NuxtLink>
              <span class="min-w-0 flex-1 truncate">{{ r.ticket.title }}</span>
              <HitlLaunchButton :row="r" :herdr-up="herdrUp" :launching="launching" @launch="launch([r.ticket.key])" @focus="focusTab(r.tab!)" @unpause="unpause(r.ticket)" />
            </li>
          </ul>
        </div>

        <!-- running: the one way to edit is to stop -->
        <UTooltip v-if="planRunning" text="Stops the run now and unlocks the plan. To finish the step in progress first, use Stop after this step on the strip above.">
          <UButton block class="mt-3" icon="i-lucide-lock-open" color="warning" variant="soft" size="sm" :loading="busy === 'off'" @click="unlockAndStop">Unlock &amp; stop</UButton>
        </UTooltip>
        <!-- building: the agent owns the draft -->
        <template v-else-if="building">
          <UButton block class="mt-3" icon="i-lucide-x" color="neutral" variant="soft" size="sm" :loading="buildBusy === 'cancel'" @click="cancelBuild">Cancel build</UButton>
          <p class="mt-1.5 text-xs text-muted">since {{ new Date(project.runPlanBuild!.startedAt).toLocaleTimeString() }} · pane {{ project.runPlanBuild!.agent }}</p>
        </template>
        <template v-else>
          <UTooltip v-if="canResume" :text="startBlocker || resumeHint">
            <UButton block class="mt-3" icon="i-lucide-step-forward" color="success" size="sm" :loading="busy === 'resume'" :disabled="!!startBlocker || !!busy || !!buildBusy" @click="resumeRun">{{ resumeLabel }}</UButton>
          </UTooltip>
          <UTooltip v-else :text="startBlocker || 'Start the plan — the jButton turns on and walks it; the plan locks until the run ends, and the run ends by pushing the branch and opening its roll-up PR'">
            <UButton block class="mt-3" icon="i-lucide-play" color="success" size="sm" :loading="busy === 'plan'" :disabled="!!startBlocker || !!busy || !!buildBusy" @click="start">Start plan</UButton>
          </UTooltip>
          <p v-if="startBlocker" class="mt-1.5 text-xs text-warning">{{ startBlocker }}</p>
          <div class="-mx-1.5 mt-1.5 flex flex-wrap">
            <UTooltip v-if="canResume" :text="startBlocker || `Start the plan again from step 1 — the run stopped ${stoppedAgo} is forgotten`">
              <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-rotate-ccw" :loading="busy === 'plan'" :disabled="!!startBlocker || !!busy || !!buildBusy" @click="start">Start from the top</UButton>
            </UTooltip>
            <UTooltip :text="buildBlocker || 'One Fable 5.2 session (high effort) reads the project, its docs, every open ticket and the code, and writes the plan — who runs what, on which model and effort, with merges and reviews where they belong. It adds no gate: that is yours to add'">
              <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-wand-sparkles" :loading="buildBusy === 'build'" :disabled="!!buildBlocker || !!busy" @click="buildWithAgent">Build with Fable</UButton>
            </UTooltip>
            <UButton v-if="draft.steps.length" size="xs" variant="ghost" color="neutral" icon="i-lucide-eraser" @click="clearPlan">Clear</UButton>
          </div>
        </template>
      </div>

      <!-- every step, one row -->
      <ol class="max-h-[60vh] overflow-y-auto p-1.5">
        <li v-for="s in planView.steps" :key="s.id">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md border-l-2 px-2 text-left"
            :class="[
              view === 'board' && selected?.id === s.id ? 'border-primary bg-elevated' : 'border-transparent hover:bg-elevated/50',
              s.kind === 'implement' || s.kind === 'review' ? 'py-1.5 text-sm' : 'py-1 text-xs text-muted',
            ]"
            :aria-current="view === 'board' && selected?.id === s.id ? 'step' : undefined"
            @click="showStep(s.index)"
          >
            <span class="w-4 shrink-0 text-right text-[11px] tabular-nums text-dimmed">{{ s.index + 1 }}</span>
            <UIcon v-if="s.state === 'done'" name="i-lucide-check" class="size-3.5 shrink-0 text-success" />
            <UIcon v-else-if="s.state === 'running'" name="i-lucide-loader-circle" class="size-3.5 shrink-0 animate-spin text-info" />
            <UIcon v-else-if="s.state === 'you' || s.state === 'paused'" name="i-lucide-hand" class="size-3.5 shrink-0 text-warning" />
            <UIcon v-else-if="s.state === 'resume'" name="i-lucide-step-forward" class="size-3.5 shrink-0 text-warning" />
            <UIcon v-else :name="STEP_ICONS[s.kind]" class="size-3.5 shrink-0" :class="s.state === 'next' ? 'text-info' : 'text-dimmed'" />
            <span class="min-w-0 flex-1 truncate" :class="[(s.state === 'done' || s.state === 'skipped') && 'text-muted', (s.kind === 'implement' || s.kind === 'review') && s.state !== 'done' && s.state !== 'skipped' && 'font-medium']">{{ s.title }}</span>
            <UIcon v-if="s.problems.length && !locked(s.index)" name="i-lucide-triangle-alert" class="size-3.5 shrink-0 text-error" />
            <span class="shrink-0 text-[11px] tabular-nums text-dimmed">{{ rowTime(s) }}</span>
          </button>
        </li>
        <!-- the work set aside behind a HITL ticket: after the last step, before the final review -->
        <li v-if="planView.aside" class="mt-1 border-t border-dashed border-default pt-1" data-testid="run-setup-aside">
          <div class="flex w-full items-center gap-2 px-2 py-1.5 text-sm" :title="planView.aside.line">
            <span class="w-4 shrink-0" />
            <UIcon v-if="planView.aside.state === 'running'" name="i-lucide-loader-circle" class="size-3.5 shrink-0 animate-spin text-info" />
            <UIcon v-else :name="planView.aside.state === 'waiting' ? 'i-lucide-hand' : 'i-lucide-corner-down-right'" class="size-3.5 shrink-0 text-warning" />
            <span class="min-w-0 flex-1 truncate" :class="planView.aside.state === 'steps' ? 'text-muted' : 'font-medium'">{{ planView.aside.title }}</span>
            <span class="shrink-0 text-[11px] text-dimmed">{{ planView.aside.stateLabel }}</span>
          </div>
          <p class="px-2 pb-1 pl-8 text-[11px] leading-snug text-dimmed">{{ planView.aside.line }}</p>
        </li>
        <!-- the engine's final review: after the last step, not a step of the plan -->
        <li v-if="planView.final" class="mt-1 border-t border-dashed border-default pt-1">
          <div class="flex w-full items-center gap-2 px-2 py-1.5 text-sm" :title="`Final review — ${planView.final.line}. ${planView.final.reviewers} × ${planView.final.runnerText}, architectural pass ${planView.final.archText}.`">
            <span class="w-4 shrink-0" />
            <UIcon v-if="planView.final.state === 'running'" name="i-lucide-loader-circle" class="size-3.5 shrink-0 animate-spin text-info" />
            <UIcon v-else :name="STEP_ICONS.review" class="size-3.5 shrink-0 text-dimmed" />
            <span class="min-w-0 flex-1 truncate text-muted">{{ planView.final.title }}</span>
            <span class="shrink-0 text-[11px] text-dimmed">{{ planView.final.stateLabel || 'engine' }}</span>
          </div>
          <p class="px-2 pb-1 pl-8 text-[11px] leading-snug text-dimmed">{{ planView.final.reviewers }} × {{ planView.final.runnerText }}, architectural pass first ({{ planView.final.archText }}) — {{ planView.final.line }}.</p>
        </li>
        <li v-if="!planView.steps.length" class="px-2 py-6 text-center text-xs text-muted">No steps yet.</li>
      </ol>

      <!-- Add — the only way a step gets on the plan -->
      <div v-if="editable" class="flex flex-wrap items-center gap-1 border-t border-default p-2">
        <UButton size="xs" :icon="STEP_ICONS.implement" @click="startAdd('implement')">Add implement step</UButton>
        <UButton size="xs" variant="soft" color="neutral" :icon="STEP_ICONS.merge" @click="startAdd('merge')">Merge</UButton>
        <UButton size="xs" variant="soft" color="neutral" :icon="STEP_ICONS.review" @click="startAdd('review')">Review</UButton>
        <UButton size="xs" variant="soft" color="neutral" :icon="STEP_ICONS.gate" @click="startAdd('gate')">Gate</UButton>
      </div>

      <!-- open tickets the plan leaves out -->
      <div v-if="unplaced.length" class="border-t border-default p-3">
        <p class="text-xs font-medium text-warning">{{ unplaced.length }} open ticket{{ unplaced.length === 1 ? '' : 's' }} not in the plan</p>
        <ul class="mt-1 max-h-32 overflow-y-auto">
          <li v-for="t in unplaced" :key="t.id" class="flex items-center gap-1.5 py-0.5 text-xs">
            <button type="button" class="shrink-0 font-mono text-muted hover:underline" @click="openEditTicket(t)">{{ t.key }}</button>
            <span class="min-w-0 truncate text-muted">{{ t.title }}</span>
          </li>
        </ul>
      </div>
    </aside>

    <!-- Right: one step in full — or the whole plan as a graph -->
    <div class="min-w-0">
      <UAlert v-if="planWide.length && editable" class="mb-4" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :description="planWide.map((p) => p.message).join(' ')" />
      <p v-if="building" class="mb-4 flex items-center justify-center gap-2 rounded-lg border border-dashed border-primary/40 px-4 py-4 text-center text-sm text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-primary" /> Fable 5.2 is reading the project and writing the plan in herdr; the steps appear here as it saves them.
      </p>

      <!-- The graph: every step, ticket, orchestrator box, review range and blocker arrow at once -->
      <div v-if="view === 'graph' && draft.steps.length" class="w-full">
        <RunPlanGraph
          :plan="draft"
          :info="graphInfo"
          :run-default="runDefault"
          :states="graphStates"
          :records="graphRecords"
          :slice-docs="graphSliceDocs"
          :final-state="graphFinalState"
          :ceiling="ceiling"
          :held="runHeld"
          :taken-in="graphTakenIn"
          :editable="editable"
          @edit="editAt"
          @open="openKey"
        />
        <ul v-if="problems.length && editable" class="mt-2 text-xs text-error">
          <li v-for="(p, n) in problems" :key="n">⚠ {{ p.message }}</li>
        </ul>
      </div>

      <!-- One step -->
      <article v-else-if="selected">
        <div class="flex flex-wrap items-start gap-3">
          <div class="min-w-0 flex-1">
            <p class="flex flex-wrap items-center gap-2 text-xs text-muted">
              Step {{ selected.index + 1 }} of {{ planView.steps.length }}
              <span v-if="selected.stateLabel" class="flex items-center gap-1 font-medium" :class="STATE_TONE[selected.state].text"><span class="size-1.5 rounded-full" :class="STATE_TONE[selected.state].dot" />{{ selected.stateLabel }}</span>
              <button v-if="!following && planView.cursor >= 0 && planView.cursor < planView.steps.length" type="button" class="underline decoration-dotted underline-offset-2 hover:text-default" @click="pickedId = ''">back to step {{ planView.cursor + 1 }}</button>
            </p>
            <h2 class="mt-0.5 flex items-center gap-2 text-xl font-semibold"><UIcon :name="STEP_ICONS[selected.kind]" class="size-5 shrink-0 text-muted" />{{ selected.title }}</h2>
            <p class="mt-1 text-sm text-muted">{{ selected.line }}</p>
          </div>
          <UButton v-if="!locked(selected.index)" size="xs" color="neutral" variant="soft" icon="i-lucide-pencil" @click="startEdit(selected.step, selected.index)">Edit step</UButton>
        </div>

        <!-- the run is waiting on the human here: say so, and launch from here -->
        <div v-if="selected.index === needsYouAt" class="mt-4 rounded-md border border-warning bg-warning/10 px-3 py-2.5" role="alert">
          <div class="flex flex-wrap items-center gap-2">
            <UIcon name="i-lucide-hand" class="size-4 shrink-0 text-warning" />
            <p class="min-w-0 flex-1 text-sm">
              <span class="font-medium">{{ needsYou!.only ? 'This step is waiting on you.' : 'This step needs you.' }}</span>
              <span class="text-xs text-muted">
                The run never starts {{ needsYou!.tickets.join(', ') }} itself — launch {{ needsYou!.tickets.length === 1 ? 'it' : 'each' }} into a herdr tab of its own and work it there; the run carries on when {{ needsYou!.tickets.length === 1 ? 'it is' : 'they are' }} done.
                <span v-if="herdrDown" class="text-warning">herdr isn't running — start it to launch.</span>
              </span>
            </p>
            <UButton v-if="unlaunched.length > 1" size="xs" color="warning" icon="i-lucide-terminal" :loading="launching === 'all'" :disabled="!herdrUp || !!launching" @click="launch()">Launch all {{ unlaunched.length }} in herdr</UButton>
          </div>
          <!-- a step with no ticket rows of its own (a review's fixes): the launcher's rows go here -->
          <ul v-if="selected.kind !== 'implement'" class="mt-1.5 flex flex-col gap-1">
            <li v-for="r in humanRows" :key="r.ticket.key" class="flex items-center gap-1.5 text-sm">
              <NuxtLink :to="`/tickets/${r.ticket.key}`" class="font-mono text-xs text-muted hover:underline">{{ r.ticket.key }}</NuxtLink>
              <span class="min-w-0 flex-1 truncate">{{ r.ticket.title }}</span>
              <HitlLaunchButton :row="r" :herdr-up="herdrUp" :launching="launching" @launch="launch([r.ticket.key])" @focus="focusTab(r.tab!)" @unpause="unpause(r.ticket)" />
            </li>
          </ul>
        </div>

        <!-- the step's numbers -->
        <dl v-if="selected.kind !== 'gate'" class="mt-4 flex flex-wrap gap-x-8 gap-y-2 border-y border-default py-3 text-sm">
          <div v-if="selected.sessions"><dt class="text-xs text-muted">Sessions at once</dt><dd class="font-medium tabular-nums">{{ selected.sessions }}</dd></div>
          <div v-if="selected.kind === 'implement'"><dt class="text-xs text-muted">Predicted</dt><dd class="font-medium tabular-nums">{{ selected.est != null ? `≈${minutesText(selected.est)}` : '—' }}</dd></div>
          <div v-if="selected.took != null"><dt class="text-xs text-muted">{{ selected.state === 'done' || selected.state === 'skipped' ? 'Took' : 'Running for' }}</dt><dd class="font-medium tabular-nums">{{ minutesText(selected.took) }}</dd></div>
          <div v-if="selected.readsSlice">
            <dt class="text-xs text-muted">Reads first</dt>
            <dd class="font-medium">the slice report <NuxtLink v-if="selected.sliceDoc" :to="`/docs/${selected.sliceDoc}`" class="font-mono text-primary hover:underline">{{ selected.sliceDoc }} ↗</NuxtLink><span v-else class="font-normal text-muted">(written just before the step, Opus 5.6 medium, facts only)</span></dd>
          </div>
          <div v-if="selected.merge"><dt class="text-xs text-muted">Tip check</dt><dd class="font-medium">{{ MERGE_VERIFY_LABELS[selected.merge.level] }}</dd></div>
          <div v-if="selected.merge?.tip"><dt class="text-xs text-muted">Result</dt><dd class="font-medium" :class="selected.merge.tip.status === 'red' ? 'text-error' : selected.merge.tip.status === 'green' ? 'text-success' : ''">tip {{ selected.merge.tip.status }} · {{ SWEEP_LEVEL_LABELS[selected.merge.tip.scope] }}</dd></div>
          <div v-if="selected.review"><dt class="text-xs text-muted">Reviewers</dt><dd class="font-medium">{{ selected.review.reviewers }} × {{ selected.review.runnerText }}</dd></div>
          <div v-if="selected.review?.archText"><dt class="text-xs text-muted">Architectural pass first</dt><dd class="font-medium">{{ selected.review.archText }}</dd></div>
        </dl>

        <ul v-if="selected.problems.length && !locked(selected.index)" class="mt-3 rounded-md border border-error/40 bg-error/5 px-3 py-2 text-sm text-error">
          <li v-for="(m, n) in selected.problems" :key="n">⚠ {{ m }}</li>
        </ul>

        <!-- implement: its own agents in queue order, then each orchestrator's tickets -->
        <div v-for="sec in sections" :key="sec.title" class="mt-5">
          <h3 class="flex flex-wrap items-center gap-x-1.5 text-sm font-semibold"><UIcon :name="sec.icon" class="size-4 text-primary" />{{ sec.title }} <span class="font-normal" :class="sec.error ? 'text-error' : 'text-muted'">— {{ sec.hint }}</span></h3>
          <ul class="mt-2 divide-y divide-default rounded-lg border border-default">
            <li v-for="t in sec.tickets" :key="t.key" class="flex gap-3 px-3 py-2.5" :class="t.waits && t.state === 'todo' && 'bg-elevated/30'">
              <span class="flex w-5 shrink-0 flex-col items-center gap-1 pt-0.5">
                <UTooltip :text="ticketStateText(t)"><UIcon :name="TICKET_STATE[t.state].icon" class="size-4" :class="[TICKET_STATE[t.state].tone, t.state === 'running' && 'animate-spin']" /></UTooltip>
                <span v-if="sec.queue" class="text-[10px] tabular-nums" :class="t.waits ? 'text-amber-600' : 'text-dimmed'">{{ t.place }}</span>
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-sm"><NuxtLink :to="`/tickets/${t.key}`" class="mr-1.5 font-mono text-xs text-muted hover:underline">{{ t.key }}</NuxtLink><span class="font-medium" :class="t.state === 'done' && 'text-muted'">{{ t.title }}</span></p>
                <p class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                  <span :class="TICKET_STATE[t.state].tone">{{ ticketStateText(t) }}</span>
                  <span>· {{ ticketTime(t) }}</span>
                  <template v-if="t.prediction"><span>· {{ t.prediction.weight }}</span><span :class="RISK_TONE[t.prediction.risk]">· {{ t.prediction.risk }} risk</span></template>
                  <span v-if="t.waits && t.state !== 'done'" class="text-amber-600">· starts as a session frees</span>
                  <span v-if="t.blockers.length">· after {{ t.blockers.join(', ') }}</span>
                </p>
                <p v-if="t.takenIn" class="mt-1 text-xs leading-relaxed text-muted" data-testid="run-setup-taken-in">Not in the plan: the run took it into this step because {{ t.blocks.length ? t.blocks.join(', ') : 'a ticket of it' }} {{ t.blocks.length > 1 ? 'wait' : 'waits' }} behind it. Its pull request lands inside this step.</p>
                <p v-if="t.prediction?.why" class="mt-1 text-xs leading-relaxed text-muted">{{ t.prediction.why }}</p>
                <template v-if="!locked(selected.index)"><p v-for="(m, n) in t.problems" :key="n" class="mt-1 text-xs text-error">⚠ {{ m }}</p></template>
              </div>
              <div class="flex shrink-0 flex-col items-end gap-1">
                <span v-if="!t.group" class="rounded px-1.5 py-0.5 text-[11px]" :class="MODEL_TONE[t.runner.model]">{{ t.runnerText }}</span>
                <HitlLaunchButton v-if="selected.index === needsYouAt && humanRow(t.key)" :row="humanRow(t.key)!" :herdr-up="herdrUp" :launching="launching" @launch="launch([t.key])" @focus="focusTab(humanRow(t.key)!.tab!)" @unpause="unpause(humanRow(t.key)!.ticket)" />
                <UBadge v-else-if="t.hitl && t.state !== 'done'" color="warning" variant="subtle" size="xs">{{ pausedOnly(t.key) ? 'paused · the run waits' : 'HITL · for you' }}</UBadge>
                <UBadge v-if="t.takenIn" color="info" variant="subtle" size="xs" data-testid="run-setup-taken-in-badge">taken in</UBadge>
              </div>
            </li>
          </ul>
        </div>
        <p v-if="selected.kind === 'implement' && !selected.tickets.length" class="mt-5 text-sm text-dimmed">No tickets in this step.</p>
        <p v-if="selected.record?.forced?.length" class="mt-3 text-xs text-warning">Closed by the watchdog: {{ selected.record.forced.join(', ') }}</p>

        <!-- merge: what lands, then the check on the merged tip and why it is that level -->
        <div v-if="selected.merge" class="mt-5 grid gap-5 sm:grid-cols-2">
          <div>
            <h3 class="text-sm font-semibold">Lands</h3>
            <ul v-if="selected.merge.lands.length" class="mt-2 space-y-1">
              <li v-for="k in selected.merge.lands" :key="k" class="flex items-center gap-2 text-sm"><NuxtLink :to="`/tickets/${k}`" class="shrink-0 font-mono text-xs text-muted hover:underline">{{ k }}</NuxtLink><span class="min-w-0 truncate">{{ byKey.get(k)?.title }}</span></li>
            </ul>
            <p v-else class="mt-2 text-sm text-muted">Every open PR the plan's tickets have so far. Skipped when there is none.</p>
          </div>
          <div>
            <h3 class="text-sm font-semibold">Then checks the merged tip</h3>
            <p class="mt-2 text-sm text-muted">{{ selected.merge.level === 'light' ? (ceiling === 'light' ? "Light check: lint, typecheck and the merged PRs' own tests, filtered down — no whole suite, at this merge or any other." : "Light check: lint, typecheck and the merged PRs' own tests, filtered down — no whole suite. The full gate runs later in the run.") : "Full gate: the codebase's whole pre-PR gate on the merged tip — every suite." }}</p>
            <p v-if="selected.merge.asked !== selected.merge.level && selected.merge.floorNote" class="mt-1.5 text-sm text-warning">Set to {{ MERGE_VERIFY_LABELS[selected.merge.asked] }}, but — {{ selected.merge.floorNote }}</p>
            <p v-else-if="selected.merge.floorNote && ceiling !== 'light'" class="mt-1.5 text-sm text-muted">{{ selected.merge.floorNote }}</p>
            <p v-if="selected.merge.why && selected.merge.asked === selected.merge.level" class="mt-1.5 border-l-2 border-default pl-2 text-sm">{{ selected.merge.why }}</p>
          </div>
        </div>

        <!-- review: what it reads, and what came of it -->
        <div v-if="selected.review" class="mt-5 grid gap-5 sm:grid-cols-2">
          <div>
            <h3 class="text-sm font-semibold">Reads</h3>
            <p class="mt-1 text-xs text-muted">{{ selected.review.range }}</p>
            <ul class="mt-2 space-y-1">
              <li v-for="r in reads" :key="r.id" class="text-sm"><button type="button" class="text-primary hover:underline" @click="showStep(r.index)">Step {{ r.index + 1 }}</button> <span class="font-mono text-xs text-muted">{{ r.tickets.map((t) => t.key).join(' ') }}</span></li>
            </ul>
          </div>
          <div>
            <h3 class="text-sm font-semibold">What comes of it</h3>
            <p class="mt-2 text-sm text-muted">
              <template v-if="selected.review.archText">The architectural reviewer goes first: its architectural findings must be fixed and merged before the others read. Then findings</template><template v-else>Findings</template>
              every reviewer raises are filed as tickets, fixed and merged — all inside this step.
            </p>
            <p v-if="selected.review.archReviewKey || selected.review.reviewKey || selected.review.fixTickets.length" class="mt-2 flex flex-wrap gap-x-3 text-sm">
              <NuxtLink v-if="selected.review.archReviewKey" :to="reviewPath(selected.review.archReviewKey)" class="text-primary hover:underline">architectural review ↗</NuxtLink>
              <NuxtLink v-if="selected.review.reviewKey" :to="reviewPath(selected.review.reviewKey)" class="text-primary hover:underline">review room ↗</NuxtLink>
              <span v-if="selected.review.fixTickets.length">filed: {{ selected.review.fixTickets.join(', ') }}</span>
            </p>
          </div>
        </div>

        <!-- gate -->
        <div v-if="selected.kind === 'gate'" class="mt-5 rounded-lg border border-default p-4">
          <p class="text-sm">{{ selected.note || 'The run stops here until you press Continue.' }}</p>
          <UButton v-if="atGate(selected.index)" class="mt-3" size="sm" color="success" icon="i-lucide-play" :loading="busy === 'continue'" @click="continueGate(project).catch(() => {})">Continue</UButton>
        </div>

        <!-- the steps either side -->
        <div class="mt-8 flex items-center justify-between gap-4 border-t border-default pt-3 text-sm">
          <button v-if="neighbour(-1)" type="button" class="min-w-0 truncate text-muted hover:text-default" @click="showStep(selected.index - 1)">← {{ selected.index }} · {{ neighbour(-1)!.title }}</button><span v-else />
          <button v-if="neighbour(1)" type="button" class="min-w-0 truncate text-muted hover:text-default" @click="showStep(selected.index + 1)">{{ selected.index + 2 }} · {{ neighbour(1)!.title }} →</button>
        </div>
      </article>

      <p v-else-if="!building" class="rounded-lg border border-dashed border-default px-4 py-12 text-center text-sm text-muted">No steps yet. Add the first one on the left — or let Fable 5.2 build the plan.</p>
    </div>

    <!-- The modal -->
    <UModal v-model:open="open" :title="title" :ui="{ content: 'sm:max-w-3xl' }">
      <template #body>
        <!-- implement wizard -->
        <template v-if="kind === 'implement'">
          <div class="mb-3 flex items-center gap-2 text-xs">
            <template v-for="(label, n) in ['Tickets', 'Who runs each', 'Confirm']" :key="n">
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-full px-2.5 py-1"
                :class="wizard === n ? 'bg-primary text-inverted' : n < wizard ? 'bg-primary/15 text-primary' : 'bg-elevated text-muted'"
                :disabled="n > wizard && !canNext"
                @click="n <= wizard || canNext ? (wizard = n) : null"
              >
                <span class="flex size-4 items-center justify-center rounded-full bg-white/20 text-[10px]">{{ n + 1 }}</span>{{ label }}
              </button>
              <div v-if="n < 2" class="h-px w-6 bg-default" />
            </template>
          </div>

          <!-- 1 · tickets -->
          <div v-if="wizard === 0" class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <UInput v-model="search" icon="i-lucide-search" size="sm" placeholder="Search open tickets" class="flex-1" />
              <UBadge color="primary" variant="subtle" size="sm">{{ picked.length }} picked</UBadge>
              <UButton v-if="picked.length" size="xs" variant="ghost" color="neutral" @click="picked = []">Clear</UButton>
            </div>
            <ul class="flex max-h-[26rem] flex-col divide-y divide-default overflow-y-auto rounded-md border border-default">
              <li
                v-for="t in choices"
                :key="t.id"
                class="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm hover:bg-elevated/50"
                :class="picked.includes(t.key) && 'bg-primary/5'"
                @click="togglePick(t.key, !picked.includes(t.key))"
              >
                <UCheckbox :model-value="picked.includes(t.key)" class="mt-0.5" @click.stop @update:model-value="(v) => togglePick(t.key, v === true)" />
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <TicketTypeIcon :type="t.type" size="xs" />
                    <button type="button" class="font-mono text-xs text-muted hover:underline" @click.stop="openEditTicket(t)">{{ t.key }}</button>
                    <TicketTags :ticket="t" size="xs" hide-afk />
                    <UBadge v-if="t.status === 'in_progress'" color="info" variant="subtle" size="xs">in progress</UBadge>
                    <UBadge v-if="t.acceptanceCriteria.length" color="neutral" variant="outline" size="xs">{{ t.acceptanceCriteria.length }} AC</UBadge>
                  </div>
                  <p class="font-medium">{{ t.title }}</p>
                  <div v-if="openBlockers(t).length" class="mt-0.5 flex flex-wrap items-center gap-1 text-xs">
                    <span class="text-muted">blocked by</span>
                    <UBadge v-for="b in openBlockers(t)" :key="b.id" :color="blockerWhere(b).color" variant="subtle" size="xs">
                      <span class="font-mono">{{ b.key }}</span>&nbsp;· {{ blockerWhere(b).label }}
                    </UBadge>
                  </div>
                </div>
              </li>
              <li v-if="!choices.length" class="px-3 py-6 text-center text-xs text-muted">No open ticket left to add.</li>
            </ul>
          </div>

          <!-- 2 · who runs each -->
          <div v-else-if="wizard === 1" class="flex flex-col gap-4">
            <div>
              <div class="mb-1.5 flex flex-wrap items-center gap-2">
                <p class="text-xs font-medium uppercase tracking-wide text-muted">Who runs each ticket</p>
                <span class="text-xs text-muted">— its own agent (the default), or an orchestrator that works several through subagents</span>
                <div class="ml-auto flex gap-1">
                  <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-user-round" @click="setGroups([])">All own agents</UButton>
                  <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-bot" @click="setGroups([{ tickets: [...picked], runner: null }])">All in one orchestrator</UButton>
                </div>
              </div>
              <ul class="flex max-h-72 flex-col divide-y divide-default overflow-y-auto rounded-md border border-default">
                <li v-for="(k, n) in picked" :key="k" class="flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm">
                  <span class="flex flex-col -space-y-1">
                    <button type="button" class="text-dimmed hover:text-default disabled:opacity-30" :disabled="n === 0" :aria-label="`Move ${k} up`" @click="moveTicket(k, -1)"><UIcon name="i-lucide-chevron-up" class="size-3.5" /></button>
                    <button type="button" class="text-dimmed hover:text-default disabled:opacity-30" :disabled="n === picked.length - 1" :aria-label="`Move ${k} down`" @click="moveTicket(k, 1)"><UIcon name="i-lucide-chevron-down" class="size-3.5" /></button>
                  </span>
                  <UIcon :name="runnerIdOf(k) === 'solo' ? 'i-lucide-user-round' : 'i-lucide-bot'" class="size-4 shrink-0" :class="runnerIdOf(k) === 'solo' ? 'text-muted' : 'text-primary'" />
                  <span v-if="runnerIdOf(k) === 'solo'" class="rounded px-1 text-[10px] tabular-nums" :class="soloQueued(k) ? 'bg-amber-500/15 text-amber-600' : 'bg-elevated text-dimmed'" :title="soloQueued(k) ? 'Queued — starts as a session frees' : 'Starts when the step does'">{{ soloPlace(k) }}{{ soloQueued(k) ? ' · queued' : '' }}</span>
                  <span class="font-mono text-xs text-muted">{{ k }}</span>
                  <span class="min-w-0 flex-1 truncate">{{ byKey.get(k)?.title }}</span>
                  <template v-if="runnerIdOf(k) === 'solo'">
                    <USelect :model-value="soloOf(k).model" :items="modelItems" size="xs" class="w-28" :aria-label="`${k} model`" @update:model-value="(v: PlanModel) => setSolo(k, { model: v })" />
                    <USelect :model-value="soloOf(k).effort" :items="effortItems" size="xs" class="w-24" :aria-label="`${k} effort`" @update:model-value="(v: Effort) => setSolo(k, { effort: v })" />
                  </template>
                  <USelect :model-value="runnerIdOf(k)" :items="runnerItems" size="xs" class="w-44" :aria-label="`${k} runs as`" @update:model-value="(v: string) => setRunnerId(k, v)" />
                </li>
              </ul>
            </div>
            <div v-if="groups.length" class="rounded-md border border-default px-3 py-2">
              <p class="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">Each orchestrator's subagents</p>
              <div v-for="(g, gi) in groups" :key="gi" class="flex flex-wrap items-center gap-2 py-1 text-sm">
                <UIcon name="i-lucide-bot" class="size-4 text-primary" />
                <span class="min-w-0 flex-1">Orchestrator {{ gi + 1 }} <span class="text-xs text-muted">· {{ g.length }} ticket{{ g.length === 1 ? '' : 's' }}</span></span>
                <USelect :model-value="groupRunnerFor(gi).model" :items="modelItems" size="xs" class="w-28" :aria-label="`Orchestrator ${gi + 1} subagent model`" @update:model-value="(v: PlanModel) => setGroupRunner(gi, { model: v })" />
                <USelect :model-value="groupRunnerFor(gi).effort" :items="effortItems" size="xs" class="w-24" :aria-label="`Orchestrator ${gi + 1} subagent effort`" @update:model-value="(v: Effort) => setGroupRunner(gi, { effort: v })" />
              </div>
              <p class="mt-1 text-xs text-muted">A box of small tickets can run cheap beside a box of heavy ones — each orchestrator (always Fable 5.2) runs its group through subagents on the model and effort set here.</p>
            </div>
            <div class="grid gap-3 sm:grid-cols-3">
              <UFormField label="Default model" :help="groups.length ? 'For any orchestrator or own agent not set above' : 'For any own agent not set above'">
                <USelect v-model="model" :items="modelItems" size="sm" class="w-full" />
              </UFormField>
              <UFormField label="Default effort">
                <USelect v-model="effort" :items="effortItems" size="sm" class="w-full" />
              </UFormField>
              <UFormField v-if="groups.length" label="In flight, per orchestrator" :help="`At most ${STEP_BUDGET_MAX}`">
                <USelect v-model="budget" :items="budgetItems" size="sm" class="w-full" />
              </UFormField>
            </div>
            <div class="rounded-md border px-3 py-2 text-xs" :class="builtShape.orchestrators >= STEP_ORCHESTRATORS_MAX && builtShape.solo.length ? 'border-error/60 bg-error/5' : 'border-default bg-elevated/30'">
              <p class="font-medium">{{ builtShapeLabel }} · {{ builtShape.sessions }} session{{ builtShape.sessions === 1 ? '' : 's' }} at once</p>
              <p class="mt-0.5 text-muted">
                At most {{ STEP_SESSIONS_MAX }} sessions run at once in a step: up to 4 own agents, or 1 orchestrator beside up to 3, or 2 orchestrators alone (each orchestrator works {{ STEP_BUDGET_MAX }} tickets at once, and needs {{ GROUP_MIN }} or more in its group to pay for itself).
                The arrows set the order — own agents past the free sessions start, in that order, as earlier ones finish.
                <span v-if="builtShape.orchestrators >= STEP_ORCHESTRATORS_MAX && builtShape.solo.length" class="text-error">With two orchestrators nothing runs as its own agent: put {{ builtShape.solo.join(', ') }} in a group, or in a step of {{ builtShape.solo.length === 1 ? 'its' : 'their' }} own.</span>
              </p>
            </div>
            <p class="text-xs text-muted">{{ summary }}</p>
          </div>

          <!-- 3 · confirm -->
          <div v-else class="flex flex-col gap-3">
            <div class="rounded-md border border-default px-3 py-2 text-sm">
              <p class="font-medium">{{ summary }}</p>
              <p class="mt-0.5 text-xs text-muted">{{ builtShapeLabel }} · {{ builtShape.sessions }} session{{ builtShape.sessions === 1 ? '' : 's' }} at once</p>
              <div class="mt-2 grid gap-2" :class="groups.length ? 'sm:grid-cols-2' : ''">
                <div v-if="solos.length" class="min-w-0 rounded bg-elevated/40 px-2 py-1.5">
                  <div class="mb-0.5 flex items-center gap-1 text-xs text-muted"><UIcon name="i-lucide-user-round" class="size-3.5" /> Own agent each<span v-if="builtShape.queued.length"> · {{ builtShape.soloSlots }} at once, in this order</span></div>
                  <div v-for="(k, n) in solos" :key="k" class="flex gap-1 text-xs" :class="n >= builtShape.soloSlots && 'opacity-75'">
                    <span class="w-3 shrink-0 text-right tabular-nums" :class="n >= builtShape.soloSlots ? 'text-amber-600' : 'text-dimmed'">{{ n + 1 }}</span>
                    <span class="font-mono text-muted">{{ k }}</span>
                    <span class="min-w-0 flex-1 truncate">{{ byKey.get(k)?.title }}</span>
                    <span class="shrink-0 text-muted">{{ runnerLabel(soloOf(k)) }}</span>
                  </div>
                </div>
                <div v-for="(g, gi) in groups" :key="gi" class="min-w-0 rounded bg-elevated/40 px-2 py-1.5">
                  <div class="mb-0.5 flex items-center gap-1 text-xs text-muted"><UIcon name="i-lucide-bot" class="size-3.5 text-primary" /> Orchestrator {{ gi + 1 }} · {{ runnerLabel(groupRunnerFor(gi)) }} subagents · {{ budget }} in flight</div>
                  <div v-for="k in g" :key="k" class="truncate text-xs"><span class="font-mono text-muted">{{ k }}</span> {{ byKey.get(k)?.title }}</div>
                </div>
              </div>
            </div>
            <UFormField label="Position in the plan">
              <USelect v-model="position" :items="positionItems" size="sm" class="w-48" />
            </UFormField>
            <p v-if="readsSliceAt(position)" class="flex items-center gap-1.5 text-xs text-muted">
              <UIcon name="i-lucide-file-text" class="size-3.5 text-primary" />
              Every agent in this step starts by reading the slice report written just before it (Opus 5.6 medium) — the previous slice's decisions and outcomes, facts only.
            </p>
            <UAlert v-if="previewProblems.length" color="error" variant="subtle" icon="i-lucide-triangle-alert" :description="previewProblems.map((p) => p.message).join(' ')" />
            <UAlert v-else color="success" variant="subtle" icon="i-lucide-check" description="This step fits the plan as it stands." />
          </div>
        </template>

        <!-- review -->
        <div v-else-if="kind === 'review'" class="flex flex-col gap-4">
          <div class="rounded-md border px-3 py-2.5" :class="review.arch ? 'border-primary/50 bg-primary/5' : 'border-default'">
            <div class="flex items-center gap-2">
              <USwitch :model-value="!!review.arch" @update:model-value="(v: boolean) => (review.arch = v ? { ...ARCH_DEFAULT } : null)" />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium">Architectural &amp; technical reviewer first</p>
                <p class="text-xs text-muted">
                  One reviewer (the <span class="font-mono">jarch-review</span> skill) reads the diff for structure — boundaries, abstractions, data flow, debt. Its <strong>architectural</strong> findings are not up for a vote:
                  they become tickets, are fixed and merged, and only then do the regular reviewers read the result, with its report in hand. Its technical findings are filed as advisory HITL tickets, except a proven bug, which is fixed with them.
                </p>
              </div>
            </div>
            <div v-if="review.arch" class="mt-2 grid gap-3 pl-11 sm:grid-cols-2">
              <UFormField label="Model"><USelect v-model="review.arch.model" :items="modelItems" size="sm" class="w-full" /></UFormField>
              <UFormField label="Effort" help="Structure is worth the deeper read — high by default"><USelect v-model="review.arch.effort" :items="effortItems" size="sm" class="w-full" /></UFormField>
            </div>
          </div>
          <div class="rounded-md border border-default px-3 py-2.5">
            <p class="text-sm font-medium">{{ review.arch ? 'Then the' : 'The' }} regular reviewers</p>
            <p class="text-xs text-muted">Read the changes since the checkpoint{{ review.arch ? ', architectural fixes included' : '' }}. Only findings <em>every</em> reviewer raises become tickets, fixed and merged inside this step.</p>
            <div class="mt-2 grid gap-3 sm:grid-cols-3">
              <UFormField label="Reviewers" help="2 to 4"><USelect v-model="reviewers" :items="reviewerItems" size="sm" class="w-full" /></UFormField>
              <UFormField label="Model"><USelect v-model="review.model" :items="modelItems" size="sm" class="w-full" /></UFormField>
              <UFormField label="Effort"><USelect v-model="review.effort" :items="effortItems" size="sm" class="w-full" /></UFormField>
            </div>
          </div>
          <UFormField label="Reviews the changes since">
            <USelect
              :items="reviewBaseOptions(previewPlan, built.id).map((o) => ({ ...o, value: o.value || 'prev' }))"
              :model-value="base || 'prev'"
              size="sm"
              class="w-full max-w-md"
              @update:model-value="(v: string) => (base = v === 'prev' ? '' : v)"
            />
          </UFormField>
          <ol class="flex list-decimal flex-col gap-0.5 pl-5 text-xs text-muted">
            <template v-if="review.arch">
              <li>Architectural &amp; technical review on {{ runnerLabel(review.arch) }}.</li>
              <li>Its architectural findings → tickets → implemented → merged. (Nothing found: straight on.)</li>
            </template>
            <li>{{ reviewers }} reviewers on {{ runnerLabel({ model: review.model, effort: review.effort }) }} read the diff{{ review.arch ? ' with the fixes in' : '' }}; findings they all raise → tickets → implemented → merged.</li>
            <li>The step ends; the next one starts from the merged result.</li>
          </ol>
          <UFormField label="Position in the plan"><USelect v-model="position" :items="positionItems" size="sm" class="w-48" /></UFormField>
          <UAlert v-if="previewProblems.length" color="error" variant="subtle" icon="i-lucide-triangle-alert" :description="previewProblems.map((p) => p.message).join(' ')" />
        </div>

        <!-- gate -->
        <div v-else-if="kind === 'gate'" class="flex flex-col gap-3">
          <UFormField label="What to check before continuing"><UInput v-model="note" size="sm" placeholder="optional" class="w-full" /></UFormField>
          <UFormField label="Position in the plan"><USelect v-model="position" :items="positionItems" size="sm" class="w-48" /></UFormField>
        </div>

        <!-- merge (edit only — adding one needs no modal) -->
        <div v-else class="flex flex-col gap-3">
          <p class="text-sm text-muted">Lands every open PR the plan's tickets have so far on the integration branch (Sonnet 5.6 high sweep), then checks the merged tip. Skipped when there is none.</p>
          <UAlert v-if="ceiling === 'light'" color="info" variant="subtle" icon="i-lucide-feather" :description="mergeVerifyFloorNote('codebase')" />
          <UFormField v-else label="Check on the merged tip">
            <div class="grid gap-2 sm:grid-cols-2">
              <button
                v-for="v in verifyItems"
                :key="v.value"
                type="button"
                class="rounded-md border px-3 py-2 text-left transition"
                :class="verify === v.value ? 'border-primary bg-primary/5 ring-1 ring-primary/40' : 'border-default hover:bg-elevated/50'"
                :aria-pressed="verify === v.value"
                @click="verify = v.value"
              >
                <span class="flex items-center gap-1.5 text-sm font-medium"><UIcon :name="v.value === 'light' ? 'i-lucide-feather' : 'i-lucide-shield-check'" class="size-4" :class="verify === v.value ? 'text-primary' : 'text-muted'" />{{ v.label }}</span>
                <span class="mt-0.5 block text-xs text-muted">{{ v.hint }}</span>
              </button>
            </div>
          </UFormField>
          <UAlert v-if="previewFloorOverrides && ceiling !== 'light'" color="warning" variant="subtle" icon="i-lucide-shield-check" :description="`${previewFloorNote} What you pick here applies once the step moves off that spot.`" />
          <UFormField label="Why this level" hint="optional"><UInput v-model="verifyWhy" size="sm" :maxlength="MERGE_VERIFY_WHY_MAX" placeholder="e.g. one small ticket, nothing shared — the gate runs two steps on" class="w-full" /></UFormField>
          <UFormField label="Position in the plan"><USelect v-model="position" :items="positionItems" size="sm" class="w-48" /></UFormField>
        </div>
      </template>

      <template #footer>
        <div class="flex w-full items-center gap-2">
          <UButton v-if="editing" color="error" variant="ghost" icon="i-lucide-trash-2" @click="removeEditing">Remove step</UButton>
          <div class="ml-auto flex gap-2">
            <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
            <template v-if="kind === 'implement'">
              <UButton v-if="wizard > 0" color="neutral" variant="soft" icon="i-lucide-arrow-left" @click="wizard--">Back</UButton>
              <UButton v-if="wizard < 2" icon="i-lucide-arrow-right" trailing :disabled="!canNext" @click="wizard++">Next</UButton>
              <UButton v-else color="success" icon="i-lucide-check" :disabled="!picked.length" @click="confirm">{{ editing ? 'Save step' : 'Add to the plan' }}</UButton>
            </template>
            <UButton v-else color="success" icon="i-lucide-check" @click="confirm">{{ editing ? 'Save step' : 'Add to the plan' }}</UButton>
          </div>
        </div>
      </template>
    </UModal>
  </section>
</template>
