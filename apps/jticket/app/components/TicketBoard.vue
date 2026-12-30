<script setup lang="ts">
// A project's tickets, in one of three switchable views:
//   Board  — frontier-first: Frontier, In progress and Next frontier as cards,
//            Blocked + Resolved folded into condensed rows. The default.
//   Digest — every ticket as one dense table row; frontier pinned + tinted.
//   Graph  — the dependency graph (see PlanMap), on every project mode;
//            only a plan project's graph also draws the map body's fog
//            and destination.
// A recap banner (flow-state counts) sits above all three and carries a badge
// that opens the project's body — the map (destination / decisions / fog) or a
// plain description — in a modal, so it never buries the tickets. The page
// around this component owns the project header; this is just the tickets.
import type { Project, ProjectMode, Ticket, TicketBucket } from '~/utils/tracker'

const props = defineProps<{
  tickets: Ticket[]
  allTickets: Ticket[]
  plan?: boolean
  // The project description — the map body on a plan project.
  body?: string
  // The project these tickets belong to. When given, the board grows the
  // hand-off controls: a run-all into herdr, per-card copy/dispatch buttons,
  // and the workspace/tab chips — kickoff happens right here.
  project?: Project | null
  // The page around the board already hosts the description and the hand-off
  // settings (the project page's Overview and Agents tabs), so the banner
  // drops them and keeps only counts, run-all, views and create.
  lean?: boolean
}>()
const emit = defineEmits<{
  'new-ticket': []
  'edit-ticket': [ticket: Ticket]
  'delete-ticket': [ticket: Ticket]
}>()

const { render: renderMd } = useMarkdown()
const renderedBody = computed(() => (props.body?.trim() ? renderMd(props.body) : ''))
const bodyLabel = computed(() => (props.plan ? 'Map — destination, decisions & fog' : 'Description'))
const bodyModalOpen = ref(false)

type ViewMode = 'board' | 'digest' | 'map'
const view = ref<ViewMode>('board')
const viewOptions = [
  { key: 'board' as const, label: 'Board', icon: 'i-lucide-layout-list' },
  { key: 'digest' as const, label: 'Digest', icon: 'i-lucide-table-2' },
  // The graph rendering of the tickets. Labelled "Graph" (not "Map") so "Map"
  // only ever means a plan project's body text.
  { key: 'map' as const, label: 'Graph', icon: 'i-lucide-workflow' },
]

// A plan's Figure-out ticket's decision doc, read in the project's Docs tab
// beside the board — shown on the ticket's row (decisionDocs.ts).
function decisionDocLink(t: Ticket): string {
  const d = t.decisionDoc
  if (!d) return ''
  return props.project ? `/projects/${props.project.key}?tab=docs&doc=${d.docKey}` : `/e/${d.documentKey}`
}

function byKey(a: Ticket, b: Ticket) {
  const n = (k: string) => Number(k.split('-').pop()) || 0
  return n(a.key) - n(b.key)
}

type BucketKey = TicketBucket
// Board groups are not quite buckets: on the board the blocked bucket splits in
// two. `next` is the next frontier — blocked only by tickets running right now,
// so the batch in flight is what will free it — and it earns the same big cards
// as the frontier, because it is the queue directly behind it. What is left is
// waiting on work nobody has started, and keeps the folded Blocked rows.
// Everywhere else (digest, graph, project bars) a next-frontier ticket is still
// just blocked; see isNextFrontier.
// `records` is the board's own group, not a flow state: a plan review
// project's open tickets (isRecordOnly) — the findings its review filed, and
// any note added beside them. They record a plan — nothing to take, run or
// hand off — so they are kept out of the frontier and every run control, and
// shown as cards of their own with no hand-off. A PR review project's
// findings are ordinary frontier tickets: they are fixed locally, from the
// card, Run selected, or a loop.
type GroupKey = BucketKey | 'next' | 'records'
const BUCKET_ORDER: BucketKey[] = ['frontier', 'claimed', 'notTakeable', 'blocked', 'done']
const GROUP_ORDER: GroupKey[] = ['frontier', 'claimed', 'records', 'notTakeable', 'next', 'blocked', 'done']
const CARD_GROUPS: GroupKey[] = ['frontier', 'claimed', 'records', 'next']
const BUCKET_META: Record<GroupKey, { label: string; icon: string; dot: string; text: string; hint: string }> = {
  frontier: { label: 'Frontier', icon: 'i-lucide-flag', dot: 'bg-primary', text: 'text-primary', hint: 'takeable now' },
  claimed: { label: 'In progress', icon: 'i-lucide-loader', dot: 'bg-info', text: 'text-info', hint: 'claimed' },
  // Only ever non-empty on a shared project — the peer's open work and
  // anything frozen mid-transfer. Muted like Blocked: it is not yours to act
  // on, and the card underneath already says whose it is.
  notTakeable: { label: 'Not takeable here', icon: 'i-lucide-user-lock', dot: 'bg-warning', text: 'text-warning', hint: 'the peer’s, or frozen mid-transfer' },
  records: { label: 'Review records', icon: 'i-lucide-scan-search', dot: 'bg-warning', text: 'text-warning', hint: 'what the review found in the plan, and any note beside it — nothing to run (a retired plan review project; the plan reviewing itself files its findings on the plan as decisions)' },
  next: { label: 'Next frontier', icon: 'i-lucide-flag-triangle-right', dot: 'bg-secondary', text: 'text-secondary', hint: 'unblocked by what’s running' },
  blocked: { label: 'Blocked', icon: 'i-lucide-lock', dot: 'bg-error', text: 'text-error', hint: 'waiting on a blocker' },
  done: { label: 'Resolved', icon: 'i-lucide-check', dot: 'bg-success', text: 'text-success', hint: 'decided' },
}

// A monitor run's board has the same record group under its own name.
const MONITOR_RECORDS = { label: 'Findings', icon: 'i-lucide-radar', hint: 'what this run of the monitor found — records, nothing to run' }

// An open ticket of a plan review project (or a monitor run) — a record, never work.
// A plan's ticket-plan drafts (isDraftTicket) aren't on the board at all:
// they live in the plan's Ticket plan tab until approve moves them out.
const isRecord = (t: Ticket) => !isDraftTicket(t) && isRecordOnly(t, props.project?.mode) && !isFinished(t.status)
const records = computed(() => props.tickets.filter(isRecord).sort(byKey))
const bucketed = computed(() => {
  const groups: Record<BucketKey, Ticket[]> = { frontier: [], claimed: [], notTakeable: [], blocked: [], done: [] }
  for (const t of props.tickets) if (!isRecord(t) && !isDraftTicket(t)) groups[bucketOf(t, props.allTickets, props.project)].push(t)
  for (const g of Object.values(groups)) g.sort(byKey)
  return groups
})
// The blocked bucket, split: what the running batch will free, and what it
// won't. The banner and the group headers both count off this split, so the
// numbers on screen always add up to the rows underneath them.
const nextFrontier = computed(() =>
  bucketed.value.blocked.filter((t) => isNextFrontier(t, props.allTickets, props.project)),
)
const stillBlocked = computed(() =>
  bucketed.value.blocked.filter((t) => !isNextFrontier(t, props.allTickets, props.project)),
)
const grouped = computed<Record<GroupKey, Ticket[]>>(() => ({
  ...bucketed.value,
  records: records.value,
  next: nextFrontier.value,
  blocked: stillBlocked.value,
}))
const counts = computed(() => ({
  frontier: bucketed.value.frontier.length,
  claimed: bucketed.value.claimed.length,
  records: records.value.length,
  notTakeable: bucketed.value.notTakeable.length,
  next: nextFrontier.value.length,
  blocked: stillBlocked.value.length,
  done: bucketed.value.done.length,
}))
const boardGroups = computed(() =>
  GROUP_ORDER
    .map((key) => ({ key, ...BUCKET_META[key], ...(key === 'records' && props.project?.mode === 'monitor' ? MONITOR_RECORDS : {}), tickets: grouped.value[key] }))
    .filter((g) => g.tickets.length),
)
const digestRows = computed(() => [
  ...BUCKET_ORDER.filter((key) => key !== 'done').flatMap((key) => bucketed.value[key]),
  ...records.value,
  ...bucketed.value.done,
])

// The Blocked rows, split by the jButton's flow (utils/autoForecast.ts): which
// loop's frontier each one joins, and what no loop reaches. Standard projects
// only — the jButton drives nothing else — so other boards keep one flat list.
interface RowSection { key: string; label: string; icon: string; hint: string; tickets: Ticket[] }
const forecast = computed(() =>
  props.project && mode.value === 'standard' ? autoForecastFor(props.project, props.tickets, props.allTickets) : null,
)
const blockedSections = computed<RowSection[]>(() => {
  const f = forecast.value
  const rows = grouped.value.blocked
  if (!f) return [{ key: 'all', label: '', icon: '', hint: '', tickets: rows }]
  const byLoop = new Map<number, Ticket[]>()
  for (const t of rows) {
    const n = forecastLoopOf(f, t.id)
    byLoop.set(n, [...(byLoop.get(n) ?? []), t])
  }
  const sections: RowSection[] = [...byLoop.keys()]
    .filter((n) => n > 0)
    .sort((a, b) => a - b)
    .map((n) => ({
      key: `loop-${n}`,
      label: `Loop ${n} frontier`,
      icon: 'i-lucide-repeat',
      hint: n === 2 ? 'freed once loop 1 lands' : `freed once loops 1–${n - 1} land`,
      tickets: byLoop.get(n)!,
    }))
  const gated = byLoop.get(0)
  if (gated?.length) {
    sections.push({ key: 'gated', label: 'Needs a human first', icon: 'i-lucide-user', hint: 'HITL, paused, or waiting on one — no loop reaches these', tickets: gated })
  }
  return sections
})
function sectionsOf(g: { key: GroupKey; tickets: Ticket[] }): RowSection[] {
  return g.key === 'blocked' ? blockedSections.value : [{ key: 'all', label: '', icon: '', hint: '', tickets: g.tickets }]
}

const folded = reactive(new Set<GroupKey>(['notTakeable', 'blocked', 'done']))
function toggleFold(key: GroupKey) {
  if (folded.has(key)) folded.delete(key)
  else folded.add(key)
}

function blockersOf(t: Ticket) {
  return t.blockedBy.map((id) => props.allTickets.find((x) => x.id === id)).filter((x): x is Ticket => !!x)
}
function stateOf(t: Ticket): GroupKey {
  return isRecord(t) ? 'records' : bucketOf(t, props.allTickets, props.project)
}

// ── Hand-off + herdr, via useHerdrDispatch ──
// State (prompt target, dispatching, run-all progress) is shared app-wide, so
// a dispatch started on one board shows as busy on every other.
const {
  herdrUp,
  promptTarget,
  commandLabel,
  isCustomPrompt,
  dispatching,
  dispatchTicket,
  runningAll,
  runAllProgress,
  runAll,
  batching,
  runBatch,
  copied,
  copyCommand,
} = useHerdrDispatch()
const { togglePaused } = useTracker()

const mode = computed<ProjectMode>(() => props.project?.mode ?? 'standard')

// ── Picking which frontier tickets run ──
// Run-all fires the whole frontier by default; tick a card's checkbox and it
// fires only the ticked ones. The selection is a filter over the live frontier,
// never a second source of truth: a ticket that leaves the frontier (dispatched,
// claimed, blocked) drops out of the picks on its own, so run-all can never
// dispatch something the board has stopped calling takeable.
const picked = ref(new Set<string>())
const pickedFrontier = computed(() => bucketed.value.frontier.filter((t) => picked.value.has(t.id)))
// Prune ids the frontier no longer holds, so "3 picked" can't outlive its rows.
watch(bucketed, (groups) => {
  if (!picked.value.size) return
  const live = new Set(groups.frontier.map((t) => t.id))
  const kept = new Set([...picked.value].filter((id) => live.has(id)))
  if (kept.size !== picked.value.size) picked.value = kept
})
function pick(t: Ticket, on: boolean) {
  const next = new Set(picked.value)
  if (on) next.add(t.id)
  else next.delete(t.id)
  picked.value = next
}
const allPicked = computed(() => !!counts.value.frontier && pickedFrontier.value.length === counts.value.frontier)
// The header box is tri-state, and Nuxt UI carries that in the model value
// itself ('indeterminate'), not a separate prop.
const pickAllState = computed<boolean | 'indeterminate'>(() =>
  allPicked.value ? true : pickedFrontier.value.length ? 'indeterminate' : false,
)
function pickAll(on: boolean) {
  picked.value = on ? new Set(bucketed.value.frontier.map((t) => t.id)) : new Set()
}

// What run-all would dispatch right now: the picks if there are any, else the
// whole frontier.
const runRows = computed(() => (pickedFrontier.value.length ? pickedFrontier.value : bucketed.value.frontier))
async function runAllFrontier() {
  if (!props.project) return
  await runAll(
    props.project,
    runRows.value.map((ticket) => ({ ticket, mode: mode.value })),
  )
  // A pick is a one-shot batch choice — clear it once the batch has gone, so
  // the next Run all means the whole frontier again and not a stale subset.
  picked.value = new Set()
}

// ── One session — the ticked tickets, one agent, in key order ──
// Not the orchestrator and not run-all: a single claude session in its own tab
// works the picks one after another. The fit is a handful of small tasks or
// decision tickets that don't each need a model spun up — so it only appears
// once two or more cards are ticked (one ticked card is just Run selected).
const batchRows = computed(() => pickedFrontier.value)
const batchHint = computed(() => {
  const n = batchRows.value.length
  const hitl = batchRows.value.filter((t) => waitsOnHuman(mode.value, t)).length
  return `One claude session, in its own tab, works the ${n} ticked tickets one after another in key order (${batchRows.value.map((t) => t.key).join(', ')}) — each on its own hand-off. For small tasks and decision tickets; not the orchestrator${hitl ? `. ${hitl} HITL — it will stop and ask you in that pane` : ''}`
})
async function runInOneSession() {
  if (!props.project || batchRows.value.length < 2) return
  await runBatch(
    props.project,
    batchRows.value.map((ticket) => ({ ticket, mode: mode.value })),
  ).catch(() => {})
  picked.value = new Set()
}

// ── Copy up — the ticked cards of a build into a plan or research project ──
// Copying writes nothing on the build, so it is offered under auto mode too;
// the copied cards stay ticked-off here (CopyUpModal, ~/utils/planningWork.ts).
const copyUpOpen = ref(false)
const canCopyUp = computed(() => mode.value === 'standard' && !!props.project && !props.project.share && !!props.project.repo)
const copyUpRows = computed(() => pickedFrontier.value.filter((t) => !isCopiedUp(t)))
function copiedUp() {
  picked.value = new Set()
}

// ── Run as loop — one jButton loop over the same rows ──
// Implement → merge → review → fix, once, then auto turns itself off. Only the
// AFK rows go in: the loop never dispatches HITL work.
const { busy: autoBusy, runLoop } = useAutoLoop()
// A review project's findings filed HITL become AFK as the loop starts
// (releasedFindingLabels — the server does it), so those count as loop rows.
const loopable = (t: Ticket) =>
  !heldFromAgents(mode.value, mode.value === 'prreview' ? { labels: releasedFindingLabels(t) as string[], title: t.title } : t)
const loopRows = computed(() => runRows.value.filter(loopable))
const loopBlocker = computed(() => {
  const p = props.project
  if (!p) return ''
  if (!p.repo) return 'This project has no repo — set one first'
  if (!p.integrationBranch) return 'Cut an integration branch first (the Branch button) — the loop merges into it'
  if (!loopRows.value.length) return 'Only HITL or paused tickets are picked — the loop runs unpaused AFK work only'
  return ''
})
const loopHint = computed(() => {
  if (loopBlocker.value) return loopBlocker.value
  const n = loopRows.value.length
  const skipped = runRows.value.length - n
  const what = pickedFrontier.value.length ? `the ${n} ticked` : `all ${n} frontier`
  return `One auto loop over ${what} ${n === 1 ? 'ticket' : 'tickets'}: each in its own session (${STEP_SESSIONS_MAX} at once), merge, 2-reviewer review, fix, merge — then auto turns off${mode.value === 'prreview' ? '' : ', pushing the branch and opening its roll-up PR'}${skipped ? ` (${skipped} HITL or paused skipped)` : ''}`
})
async function runAsLoop() {
  const p = props.project
  if (!p || loopBlocker.value) return
  const keys = loopRows.value.map((t) => t.key)
  const where = mode.value === 'prreview' ? `${p.integrationBranch} (the local mirror of the PR head — nothing is pushed)` : p.integrationBranch
  if (!window.confirm(`Run one auto loop on ${p.key} over ${keys.join(', ')}?\n\nImplement (Opus 5.6 high, each in its own session, ${STEP_SESSIONS_MAX} at once) → merge into ${where} → 2-reviewer review (Opus 5.6 high) → fix → merge, then auto mode turns off.`)) return
  // No picks → no list: the loop takes whatever the AFK frontier is when it starts.
  await runLoop(p, pickedFrontier.value.length ? keys : undefined).catch(() => {})
  picked.value = new Set()
}

// The per-card control state — the card itself stays presentational.
// Auto mode (the jButton) owns every AFK ticket of the project: no hand
// dispatch for those — the server would refuse it anyway. HITL tickets stay
// the human's to run.
const autoOn = computed(() => !!props.project?.auto?.enabled)

function dispatchFor(t: Ticket) {
  // A contract's decisions are settled on the Contract tab: nothing to hand off.
  if (isDecisionsTicket(t)) return null
  return {
    commandLabel: commandLabel(mode.value, t),
    // Badged when anything above the built-in template shaped this prompt —
    // the label names the kind, so without this the card can't tell you the
    // text has been customised.
    custom: isCustomPrompt(t, mode.value),
    copied: copied.value === t.id,
    dispatching: dispatching.value === t.id,
    herdr: herdrUp.value && !(autoOn.value && !heldFromAgents(mode.value, t)),
  }
}
</script>

<template>
  <section>
    <!-- Recap banner — counts, the map/description modal, views and create -->
    <div
      class="mb-4 flex flex-wrap items-center gap-x-2 gap-y-2 rounded-lg border border-default bg-elevated/30 px-4 py-2.5 text-sm"
    >
      <template v-if="tickets.length">
        <span class="text-base font-bold text-primary">{{ counts.frontier }} takeable</span>
        <span class="text-muted">now</span>
        <span class="text-muted">·</span>
        <span :class="counts.claimed ? 'text-info' : 'text-muted'">{{ counts.claimed }} in progress</span>
        <span class="text-muted">·</span>
        <template v-if="counts.records">
          <span class="text-warning">{{ counts.records }} {{ project?.mode === 'monitor' ? (counts.records === 1 ? 'finding' : 'findings') : `review ${counts.records === 1 ? 'record' : 'records'}` }}</span>
          <span class="text-muted">·</span>
        </template>
        <template v-if="counts.notTakeable">
          <span class="text-warning">{{ counts.notTakeable }} not takeable here</span>
          <span class="text-muted">·</span>
        </template>
        <template v-if="counts.next">
          <span class="text-secondary">{{ counts.next }} next up</span>
          <span class="text-muted">·</span>
        </template>
        <span :class="counts.blocked ? 'text-error/80' : 'text-muted'">{{ counts.blocked }} blocked</span>
        <span class="text-muted">·</span>
        <span class="text-muted">{{ counts.done }} decided</span>
      </template>
      <span v-else class="text-muted">No tickets yet</span>

      <div class="ml-auto flex flex-wrap items-center gap-2">
        <!-- Kickoff, right from the board -->
        <template v-if="project && counts.frontier">
          <USelect
            v-if="mode === 'standard' && !lean"
            v-model="promptTarget"
            :items="HANDOFF_PROMPT_OPTIONS"
            value-key="value"
            icon="i-lucide-git-pull-request"
            size="xs"
            class="w-52"
            aria-label="Where the hand-off prompt points its PR"
          />
          <template v-if="autoOn">
            <UTooltip v-if="project?.auto?.queue === 'research' && !lean" text="The research run is working through this project's tickets — it starts each one itself, so the launch buttons wait until it ends">
              <UBadge color="success" variant="subtle" icon="i-lucide-telescope">Research run</UBadge>
            </UTooltip>
            <UTooltip v-else-if="!lean" text="Auto mode is driving this project — the jButton dispatches the frontier each loop">
              <UBadge color="success" variant="subtle" icon="i-lucide-infinity">Auto mode</UBadge>
            </UTooltip>
          </template>
          <UTooltip
            v-else-if="herdrUp"
            :text="
              pickedFrontier.length
                ? `Dispatch the ${pickedFrontier.length} ticked ${pickedFrontier.length === 1 ? 'ticket' : 'tickets'} into herdr — untick them all to run the whole frontier`
                : `Dispatch all ${counts.frontier} takeable ${counts.frontier === 1 ? 'ticket' : 'tickets'} into herdr — tick cards to run only those. HITL tickets get their own tab`
            "
          >
            <UButton
              icon="i-lucide-terminal"
              variant="soft"
              size="xs"
              :loading="runningAll === project.id"
              :disabled="(!!runningAll && runningAll !== project.id) || !!batching"
              @click="runAllFrontier"
            >
              <template v-if="runningAll === project.id">Running {{ runAllProgress }}…</template>
              <template v-else-if="pickedFrontier.length">Run selected ({{ pickedFrontier.length }})</template>
              <template v-else>Run all ({{ counts.frontier }})</template>
            </UButton>
          </UTooltip>
          <UTooltip v-if="!autoOn && herdrUp && pickedFrontier.length >= 2" :text="batchHint">
            <UButton
              icon="i-lucide-list-ordered"
              variant="soft"
              size="xs"
              :loading="batching === project.id"
              :disabled="!!runningAll || (!!batching && batching !== project.id)"
              @click="runInOneSession"
            >
              One session ({{ pickedFrontier.length }})
            </UButton>
          </UTooltip>
          <UTooltip v-if="!autoOn && herdrUp && (mode === 'standard' || mode === 'prreview')" :text="loopHint">
            <UButton
              icon="i-lucide-repeat-1"
              variant="soft"
              size="xs"
              :loading="autoBusy === 'loop'"
              :disabled="!!loopBlocker || !!runningAll"
              @click="runAsLoop"
            >
              {{ pickedFrontier.length ? 'Loop selected' : 'Loop frontier' }} ({{ loopRows.length }})
            </UButton>
          </UTooltip>
          <UTooltip
            v-if="canCopyUp && copyUpRows.length"
            text="Copy the ticked tickets into a new or existing plan (as Figure-outs) or research project (as questions). Nothing on this build changes; the plan's last step amends each one still open with its decision"
          >
            <UButton icon="i-lucide-copy" color="neutral" variant="soft" size="xs" @click="copyUpOpen = true">Copy up ({{ copyUpRows.length }})</UButton>
          </UTooltip>
        </template>
        <HerdrTabChips v-if="project && !lean" :project="project" />
        <UButton
          v-if="renderedBody && !lean"
          :icon="plan ? 'i-lucide-book-open' : 'i-lucide-align-left'"
          trailing-icon="i-lucide-maximize-2"
          size="xs"
          color="primary"
          variant="soft"
          @click="bodyModalOpen = true"
        >
          {{ plan ? 'Brief' : 'Description' }}
        </UButton>
        <UFieldGroup v-if="tickets.length" size="xs">
          <UButton
            v-for="o in viewOptions"
            :key="o.key"
            :icon="o.icon"
            :color="view === o.key ? 'primary' : 'neutral'"
            :variant="view === o.key ? 'solid' : 'outline'"
            @click="view = o.key"
          >
            {{ o.label }}
          </UButton>
        </UFieldGroup>
        <UButton icon="i-lucide-plus" size="xs" variant="soft" @click="emit('new-ticket')">Ticket</UButton>
      </div>
    </div>

    <p v-if="!tickets.length" class="rounded-md border border-dashed border-default px-4 py-6 text-center text-sm text-muted">
      No tickets in this project yet.
    </p>

    <PlanMap
      v-else-if="view === 'map'"
      :body="plan ? (props.body ?? '') : ''"
      :tickets="tickets"
      :all-tickets="allTickets"
      :project="project"
      @edit-ticket="emit('edit-ticket', $event)"
    />

    <!-- Digest — one dense row per ticket, frontier pinned + tinted -->
    <div v-else-if="view === 'digest'" class="overflow-hidden rounded-lg border border-default">
      <button
        v-for="t in digestRows"
        :key="t.id"
        type="button"
        class="flex w-full items-center gap-2 border-b border-default/60 px-3 py-1.5 text-left text-sm last:border-0 hover:bg-elevated/40"
        :class="[stateOf(t) === 'frontier' ? 'bg-primary/5' : '', stateOf(t) === 'done' ? 'opacity-60' : '']"
        @click="emit('edit-ticket', t)"
      >
        <span class="size-2 shrink-0 rounded-full" :class="BUCKET_META[stateOf(t)].dot" />
        <TicketTypeIcon :type="t.type" size="xs" />
        <span class="w-16 shrink-0 font-mono text-xs text-muted">{{ t.key }}</span>
        <span class="truncate" :class="stateOf(t) === 'frontier' ? 'font-medium' : ''">{{ t.title }}</span>
        <UBadge v-if="t.status === 'merged'" color="secondary" variant="subtle" size="sm" class="shrink-0" icon="i-lucide-git-merge">Merged</UBadge>
        <TicketTags :ticket="t" hide-afk />
        <!-- A span, not a link: the digest row is a <button>, which can't hold one -->
        <span
          v-if="t.decisionDoc"
          class="inline-flex shrink-0 items-center gap-1 rounded border border-primary/30 px-1.5 py-0.5 font-mono text-xs text-primary"
          :title="`The decision doc ${t.key} ended in`"
        >
          <UIcon name="i-lucide-file-check" class="size-3" />{{ t.decisionDoc.docKey }}
        </span>
        <span v-if="t.assignee" class="shrink-0 text-xs text-info">{{ t.assignee }}</span>
        <template v-if="stateOf(t) === 'blocked' && blockersOf(t).length">
          <span class="ml-auto shrink-0 text-xs text-muted">blocked by</span>
          <UBadge
            v-for="b in blockersOf(t)"
            :key="b.id"
            :color="blockerTone(b, allTickets, project)"
            variant="outline"
            size="sm"
            class="shrink-0 font-mono"
          >
            {{ b.key }}
          </UBadge>
        </template>
      </button>
    </div>

    <!-- Board — frontier-first: cards for the live work, folded rows for the rest -->
    <div v-else class="space-y-5">
      <div v-for="g in boardGroups" :key="g.key">
        <template v-if="CARD_GROUPS.includes(g.key)">
          <div class="mb-2 flex items-center gap-2">
            <UIcon :name="g.icon" class="size-4" :class="g.key === 'claimed' ? 'text-muted' : g.text" />
            <h4 class="text-sm font-semibold" :class="g.key === 'claimed' ? '' : g.text">{{ g.label }}</h4>
            <span class="text-xs text-muted">{{ g.tickets.length }} · {{ g.hint }}</span>
            <template v-if="g.key === 'frontier' && project && herdrUp">
              <UCheckbox
                :model-value="pickAllState"
                class="ml-2"
                :aria-label="allPicked ? 'Untick every frontier ticket' : 'Tick every frontier ticket'"
                @update:model-value="pickAll($event === true)"
              />
              <span v-if="pickedFrontier.length" class="text-xs text-primary">{{ pickedFrontier.length }} picked</span>
              <span v-else class="text-xs text-muted">tick to run only some</span>
            </template>
          </div>
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            <TicketCard
              v-for="t in g.tickets"
              :key="t.id"
              :ticket="t"
              :tickets="allTickets"
              :dispatch="g.key !== 'next' && g.key !== 'records' && project ? dispatchFor(t) : null"
              :selectable="g.key === 'frontier' && !!project && herdrUp"
              :selected="picked.has(t.id)"
              @edit="emit('edit-ticket', $event)"
              @delete="emit('delete-ticket', $event)"
              @copy="copyCommand($event, mode)"
              @run="dispatchTicket($event, mode)"
              @select="pick"
            />
          </div>
        </template>

        <template v-else>
          <button
            type="button"
            class="-mx-1 flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-elevated/40"
            :aria-expanded="!folded.has(g.key)"
            @click="toggleFold(g.key)"
          >
            <UIcon :name="folded.has(g.key) ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'" class="size-4 text-muted" />
            <UIcon :name="g.icon" class="size-4 text-muted" />
            <h4 class="text-sm font-semibold">{{ g.label }}</h4>
            <span class="text-xs text-muted">{{ g.tickets.length }} · {{ g.hint }}</span>
          </button>
          <div v-if="!folded.has(g.key)" class="mt-1 space-y-0.5">
            <template v-for="sec in sectionsOf(g)" :key="sec.key">
              <!-- Blocked rows on a standard board: one section per loop of the jButton's flow -->
              <div v-if="sec.label" class="flex items-center gap-2 px-2 pt-2 pb-0.5 text-xs">
                <UIcon :name="sec.icon" class="size-3.5 text-muted" />
                <span class="font-semibold">{{ sec.label }}</span>
                <span class="text-muted">{{ sec.tickets.length }} · {{ sec.hint }}</span>
              </div>
              <!-- A div, not a button: the rows nest a pause UButton, and the HTML
                   parser closes a <button> at any nested one (which would break
                   hydration). -->
              <div
                v-for="t in sec.tickets"
                :key="t.id"
                role="button"
                tabindex="0"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-elevated/40"
                :class="isPaused(t) && 'bg-muted opacity-60 grayscale hover:opacity-100'"
                @click="emit('edit-ticket', t)"
                @keydown.enter="emit('edit-ticket', t)"
              >
                <span class="size-1.5 shrink-0 rounded-full" :class="g.dot" />
                <TicketTypeIcon :type="t.type" size="xs" />
                <span class="w-16 shrink-0 font-mono text-xs text-muted">{{ t.key }}</span>
                <span class="truncate text-sm">{{ t.title }}</span>
                <UBadge v-if="t.status === 'merged'" color="secondary" variant="subtle" size="sm" class="shrink-0" icon="i-lucide-git-merge">Merged</UBadge>
                <TicketTags :ticket="t" />
                <NuxtLink
                  v-if="t.decisionDoc"
                  :to="decisionDocLink(t)"
                  class="inline-flex shrink-0 items-center gap-1 rounded border border-primary/30 px-1.5 py-0.5 font-mono text-xs text-primary hover:bg-primary/10"
                  :title="`The decision doc ${t.key} ended in`"
                  @click.stop
                >
                  <UIcon name="i-lucide-file-check" class="size-3" />{{ t.decisionDoc.docKey }}
                </NuxtLink>
                <template v-if="g.key === 'blocked' && blockersOf(t).length">
                  <span class="ml-auto shrink-0 text-xs text-muted">blocked by</span>
                  <UBadge
                    v-for="b in blockersOf(t)"
                    :key="b.id"
                    :color="blockerTone(b, allTickets, project)"
                    variant="outline"
                    size="sm"
                    class="shrink-0 font-mono"
                  >
                    {{ b.key }}
                  </UBadge>
                </template>
                <UTooltip v-if="!isFinished(t.status)" :text="isPaused(t) ? 'Unpause — the auto loop may take it again' : 'Pause — the auto loop skips it until you unpause'">
                  <UButton
                    :icon="isPaused(t) ? 'i-lucide-play' : 'i-lucide-pause'"
                    :color="isPaused(t) ? 'warning' : 'neutral'"
                    :variant="isPaused(t) ? 'soft' : 'ghost'"
                    size="xs"
                    class="shrink-0"
                    :class="g.key === 'blocked' && blockersOf(t).length ? '' : 'ml-auto'"
                    :aria-label="`${isPaused(t) ? 'Unpause' : 'Pause'} ${t.key}`"
                    @click.stop="togglePaused(t)"
                  />
                </UTooltip>
              </div>
            </template>
          </div>
        </template>
      </div>
    </div>

    <UModal v-model:open="bodyModalOpen" :title="bodyLabel" :ui="{ content: 'sm:max-w-3xl' }">
      <template #body>
        <div class="jx-prose jx-prose-sm max-h-[70vh] overflow-y-auto" v-html="renderedBody" />
      </template>
    </UModal>
    <CopyUpModal v-if="canCopyUp && project" v-model:open="copyUpOpen" :project="project" :tickets="copyUpRows" @copied="copiedUp" />
  </section>
</template>
