<script setup lang="ts">
// A plan's Figure-out queue, above its tabs, while Grill Figure-outs is on:
// how many of its Figure-outs are grilled, the one out now — flagged when it
// is asking you, with a button to its herdr pane — what is queued and held,
// and Stop, which starts no further Figure-out and lets the grilling in
// flight finish. Everything reads project.auto (the queue is auto mode with
// `queue: 'figure-out'`), which the server keeps current; nothing here advances it.
import type { Project, Ticket } from '~/composables/useTracker'
import { localStamp } from '~/composables/useTracker'
import { FIGURE_OUT_RUN_KIND, figureOutRunSummary, figureOutRunView, figureOutStandingStillText } from '~/utils/figureOutRun'
import { elapsed } from '~/utils/projectRuns'

const props = defineProps<{ project: Project; tickets: Ticket[]; allTickets: Ticket[] }>()
const { stop, keepGoing, retry, isBusy } = useFigureOutRun()
const { focus } = useHerdr()
const { openEditTicket } = useTrackerModals()
const toast = useToast()

const run = computed(() => figureOutRunView(props.project.auto, figureOutRunTicketsOf(props.project, props.tickets, props.allTickets)))
const byKey = computed(() => new Map(props.tickets.map((t) => [t.key, t])))

// "12m" — minute resolution is plenty.
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  timer = setInterval(() => (now.value = Date.now()), 30_000)
})
onBeforeUnmount(() => clearInterval(timer))

type ChipState = 'finished' | 'asking' | 'grilling' | 'byHand' | 'queued' | 'held'
const CHIP: Record<ChipState, { icon: string; tone: string; label: string }> = {
  finished: { icon: 'i-lucide-circle-check', tone: 'text-success', label: 'grilled' },
  asking: { icon: 'i-lucide-hand', tone: 'text-warning', label: 'asking you' },
  grilling: { icon: 'i-lucide-loader-circle', tone: 'text-info animate-spin', label: 'grilling' },
  byHand: { icon: 'i-lucide-terminal', tone: 'text-info', label: 'launched by hand' },
  queued: { icon: 'i-lucide-list-ordered', tone: 'text-muted', label: 'queued' },
  held: { icon: 'i-lucide-circle-pause', tone: 'text-warning', label: 'held for you' },
}
const chips = computed(() => {
  const v = run.value
  if (!v) return []
  return v.tickets.map((key) => {
    const state: ChipState = v.finished.includes(key)
      ? 'finished'
      : v.current?.key === key
        ? (v.current.asking ? 'asking' : 'grilling')
        : v.byHand.includes(key) ? 'byHand' : v.held.includes(key) ? 'held' : 'queued'
    return { key, ticket: byKey.value.get(key), state }
  })
})

async function goToGrilling() {
  const agent = run.value?.current?.agent
  if (!agent) return
  await focus({ agent }).catch((err) => toast.add({ title: 'herdr', description: herdrErrorText(err), color: 'error', icon: 'i-lucide-triangle-alert' }))
}
</script>

<template>
  <section
    v-if="run"
    class="mb-6 rounded-lg border px-4 py-3"
    :class="run.needsYou ? 'border-warning bg-warning/5 ring-2 ring-warning/40' : 'border-success/40 bg-success/5'"
    :aria-label="FIGURE_OUT_RUN_KIND"
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-messages-square" class="size-4" :class="run.needsYou ? 'text-warning' : 'text-success'" />
        <h2 class="text-sm font-semibold">{{ FIGURE_OUT_RUN_KIND }}</h2>
        <UBadge v-if="run.paused" color="warning" variant="subtle" size="sm">paused</UBadge>
      </div>
      <p class="text-sm tabular-nums" role="status">{{ figureOutRunSummary(run) }}</p>
      <span class="text-xs text-muted" :title="`Started ${localStamp(run.startedAt)}`">{{ elapsed(run.startedAt, now) }}</span>

      <div class="ml-auto flex items-center gap-1">
        <UButton v-if="run.current?.agent" size="xs" color="neutral" variant="soft" icon="i-lucide-square-terminal" @click="goToGrilling">
          Go to grilling
        </UButton>
        <UTooltip v-if="!run.stopping" text="Start no further Figure-out; the grilling in flight finishes, then the queue ends">
          <UButton size="xs" color="warning" variant="soft" icon="i-lucide-octagon-pause" :loading="isBusy(project, 'stop')" @click="stop(project).catch(() => {})">
            Stop
          </UButton>
        </UTooltip>
        <template v-else>
          <UTooltip text="No further Figure-out starts. The queue ends once the grilling in flight has finished; what it didn't start stays open.">
            <UBadge color="warning" variant="subtle" icon="i-lucide-octagon-pause">Stopping</UBadge>
          </UTooltip>
          <UButton size="xs" color="neutral" variant="soft" :loading="isBusy(project, 'stop')" @click="keepGoing(project).catch(() => {})">
            Keep going
          </UButton>
        </template>
      </div>
    </div>

    <!-- The queue's Figure-outs, in key order -->
    <div class="mt-2 flex flex-wrap items-center gap-1.5">
      <button
        v-for="c in chips"
        :key="c.key"
        type="button"
        class="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs hover:bg-elevated"
        :class="[c.state === 'asking' || c.state === 'held' ? 'border-warning/60' : 'border-default', c.state === 'finished' && 'opacity-60']"
        :title="`${c.ticket?.title ?? c.key} — ${CHIP[c.state].label}`"
        :disabled="!c.ticket"
        @click="c.ticket && openEditTicket(c.ticket)"
      >
        <UIcon :name="CHIP[c.state].icon" class="size-3.5" :class="CHIP[c.state].tone" />
        <span class="font-mono">{{ c.key }}</span>
        <span v-if="c.ticket" class="max-w-48 truncate text-muted">{{ c.ticket.title }}</span>
        <span v-if="c.state === 'asking'" class="text-warning">asking you</span>
      </button>
    </div>
    <p class="mt-2 text-xs text-muted">
      One grilling at a time, in key order — the next starts once the one in flight is done. A Figure-out filed while this runs waits for the next press.
    </p>

    <!-- A dispatch failed: the queue holds until Retry -->
    <div v-if="run.paused" class="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-warning bg-warning/10 px-3 py-2" role="alert">
      <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0 text-warning" />
      <p class="min-w-0 flex-1 text-sm">{{ run.paused.detail }}</p>
      <UButton size="xs" icon="i-lucide-rotate-ccw" :loading="isBusy(project, 'retry')" @click="retry(project).catch(() => {})">Retry</UButton>
    </div>

    <!-- Nothing can start: the rest are blocked or claimed -->
    <div v-if="run.standingStill" class="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-warning bg-warning/10 px-3 py-2" role="alert">
      <UIcon name="i-lucide-hand" class="size-4 shrink-0 text-warning" />
      <p class="min-w-0 flex-1 text-sm"><span class="font-medium">Standing still.</span> {{ figureOutStandingStillText(run) }}</p>
    </div>

    <!-- Held: their grilling session went with the ticket open -->
    <div v-if="run.held.length" class="mt-3 rounded-md border border-warning/60 bg-warning/10 px-3 py-2">
      <p class="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
        <UIcon name="i-lucide-hand" class="size-4 text-warning" />
        Held for you — {{ run.held.length === 1 ? 'its' : 'their' }} grilling session went with the ticket open. Launch it again, or finish it with its decision doc.
      </p>
      <ProjectRunHitl :project="project" :tickets="tickets" />
    </div>
  </section>
</template>
