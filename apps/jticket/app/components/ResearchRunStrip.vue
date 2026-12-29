<script setup lang="ts">
// A research project's run, above its tabs. While Run research is on: how many
// of its tickets are finished, in flight and queued, each ticket as a chip (a
// session seen stopped is flagged), and Stop — which starts no further ticket
// and lets the sessions in flight finish. Once it has ended: how it ended,
// and the tickets filed during it, which the run never picked up — the
// operator prunes them and presses Run research again, or dismisses the note.
// Everything reads project.auto (the run is auto mode with `queue: 'research'`),
// which the server keeps current; nothing here advances the run.
import type { Project, Ticket } from '~/composables/useTracker'
import { localStamp } from '~/composables/useTracker'
import { STALL_NUDGE_MS } from '~/utils/autoLoop'
import { elapsed } from '~/utils/projectRuns'
import { lastResearchRun, researchRunEndText, researchRunSummary, researchRunView, researchStandingStillText } from '~/utils/researchRun'

const props = defineProps<{ project: Project; tickets: Ticket[]; allTickets: Ticket[] }>()
const { stop, keepGoing, retry, dismiss, isBusy } = useResearchRun()
const { openEditTicket } = useTrackerModals()

const world = computed(() => researchRunTicketsOf(props.project, props.tickets, props.allTickets))
const run = computed(() => researchRunView(props.project.auto, world.value))
const last = computed(() => lastResearchRun(props.project.auto, world.value))
const byKey = computed(() => new Map(props.tickets.map((t) => [t.key, t])))

// "12m" — minute resolution is plenty.
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  timer = setInterval(() => (now.value = Date.now()), 30_000)
})
onBeforeUnmount(() => clearInterval(timer))
const ago = (iso: string) => {
  const e = elapsed(iso, now.value)
  return e === 'now' ? 'just now' : `${e} ago`
}

type ChipState = 'finished' | 'working' | 'stopped' | 'queued' | 'held' | 'waiting'
interface Chip {
  key: string
  ticket: Ticket | undefined
  state: ChipState
  title: string
}
const EVERY = STALL_NUDGE_MS / 60_000
const CHIP: Record<ChipState, { icon: string; tone: string }> = {
  finished: { icon: 'i-lucide-circle-check', tone: 'text-success' },
  working: { icon: 'i-lucide-loader-circle', tone: 'text-info animate-spin' },
  stopped: { icon: 'i-lucide-alarm-clock', tone: 'text-warning' },
  queued: { icon: 'i-lucide-list-ordered', tone: 'text-muted' },
  held: { icon: 'i-lucide-circle-dashed', tone: 'text-muted' },
  waiting: { icon: 'i-lucide-hand', tone: 'text-warning' },
}
// The run's set in queue order, each ticket in the state the run sees it in.
const chips = computed<Chip[]>(() => {
  const v = run.value
  if (!v) return []
  const flying = new Map(v.inFlight.map((f) => [f.key, f]))
  return v.tickets.map((key) => {
    const ticket = byKey.value.get(key)
    const name = ticket?.title ?? key
    const f = flying.get(key)
    if (f) {
      if (!f.stopped) return { key, ticket, state: 'working' as const, title: `${name} — in flight for ${elapsed(f.since, now.value)}` }
      return {
        key,
        ticket,
        state: 'stopped' as const,
        title: f.background
          ? `${name} — its session stopped ${ago(f.stoppedSince)} to wait for a background task it started; the run leaves it alone until that ends`
          : f.nudgedAt
          ? `${name} — its session stopped with the ticket open; the run checked in with it ${ago(f.nudgedAt)} and asks again every ${EVERY}m`
          : `${name} — its session stopped ${ago(f.stoppedSince)} with the ticket still open; the run checks in with it after ${EVERY}m`,
      }
    }
    if (v.finished.includes(key)) return { key, ticket, state: 'finished' as const, title: `${name} — finished${v.forced.includes(key) ? ' (closed by the run: its session was gone)' : ''}` }
    if (v.waiting.includes(key)) return { key, ticket, state: 'waiting' as const, title: `${name} — HITL or paused: the run never starts it, and waits for it` }
    if (v.queued.includes(key)) return { key, ticket, state: 'queued' as const, title: v.stopping ? `${name} — not started: the run is stopping` : `${name} — queued: starts as a session frees` }
    return { key, ticket, state: 'held' as const, title: `${name} — blocked, or claimed by a session the run didn't start: dispatched once free` }
  })
})
const stoppedCount = computed(() => run.value?.inFlight.filter((f) => f.stopped).length ?? 0)
const needsYou = computed(() => !!run.value?.needsYou)
</script>

<template>
  <!-- A run is on -->
  <section
    v-if="run"
    class="mb-6 rounded-lg border px-4 py-3"
    :class="needsYou ? 'border-warning bg-warning/5 ring-2 ring-warning/40' : 'border-success/40 bg-success/5'"
    aria-label="Research run"
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-telescope" class="size-4" :class="needsYou ? 'text-warning' : 'text-success'" />
        <h2 class="text-sm font-semibold">Research run</h2>
        <UBadge v-if="run.paused" color="warning" variant="subtle" size="sm">paused</UBadge>
      </div>
      <p class="text-sm tabular-nums" role="status">{{ researchRunSummary(run) }}</p>
      <span v-if="stoppedCount" class="inline-flex items-center gap-1 text-xs text-warning">
        <UIcon name="i-lucide-alarm-clock" class="size-3.5" />
        {{ stoppedCount }} session{{ stoppedCount === 1 ? '' : 's' }} stopped
      </span>
      <span class="text-xs text-muted" :title="`Started ${localStamp(run.startedAt)}`">{{ elapsed(run.startedAt, now) }}</span>

      <div class="ml-auto flex items-center gap-1">
        <UTooltip v-if="!run.stopping" text="Start no further ticket; the sessions in flight finish, then the run ends">
          <UButton size="xs" color="warning" variant="soft" icon="i-lucide-octagon-pause" :loading="isBusy(project, 'stop')" @click="stop(project).catch(() => {})">
            Stop
          </UButton>
        </UTooltip>
        <template v-else>
          <UTooltip text="No further ticket starts. The run ends once the sessions in flight have finished; what it didn't start stays open.">
            <UBadge color="warning" variant="subtle" icon="i-lucide-octagon-pause">Stopping</UBadge>
          </UTooltip>
          <UButton size="xs" color="neutral" variant="soft" :loading="isBusy(project, 'stop')" @click="keepGoing(project).catch(() => {})">
            Keep going
          </UButton>
        </template>
      </div>
    </div>

    <!-- The run's tickets, in queue order -->
    <div class="mt-2 flex flex-wrap items-center gap-1.5">
      <button
        v-for="c in chips"
        :key="c.key"
        type="button"
        class="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs hover:bg-elevated"
        :class="[c.state === 'stopped' ? 'border-warning/60' : 'border-default', c.state === 'finished' && 'opacity-60']"
        :title="c.title"
        :disabled="!c.ticket"
        @click="c.ticket && openEditTicket(c.ticket)"
      >
        <UIcon :name="CHIP[c.state].icon" class="size-3.5" :class="CHIP[c.state].tone" />
        <span class="font-mono">{{ c.key }}</span>
        <span v-if="c.ticket" class="max-w-48 truncate text-muted">{{ c.ticket.title }}</span>
        <span v-if="c.state === 'stopped'" class="text-warning">stopped</span>
      </button>
    </div>
    <p class="mt-2 text-xs text-muted">
      {{ run.max }} sessions at once, the rest in key order. A ticket filed while this runs waits for the next run.
    </p>

    <!-- A dispatch failed: the run holds until Retry -->
    <div v-if="run.paused" class="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-warning bg-warning/10 px-3 py-2" role="alert">
      <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0 text-warning" />
      <p class="min-w-0 flex-1 text-sm">{{ run.paused.detail }}</p>
      <UButton size="xs" icon="i-lucide-rotate-ccw" :loading="isBusy(project, 'retry')" @click="retry(project).catch(() => {})">Retry</UButton>
    </div>

    <!-- Nothing can start: what is left waits on a ticket this run doesn't run -->
    <div v-if="run.standingStill.length && !run.paused" class="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-warning bg-warning/10 px-3 py-2" role="alert">
      <UIcon name="i-lucide-hand" class="size-4 shrink-0 text-warning" />
      <p class="min-w-0 flex-1 text-sm"><span class="font-medium">Standing still.</span> {{ researchStandingStillText(run) }}</p>
    </div>

    <!-- HITL or paused tickets of the set: the operator's to launch -->
    <div v-if="run.waiting.length" class="mt-3 rounded-md border border-warning/60 bg-warning/10 px-3 py-2">
      <p class="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
        <UIcon name="i-lucide-hand" class="size-4 text-warning" />
        Waiting on you — the run never starts a HITL or paused ticket, and ends once {{ run.waiting.length === 1 ? 'it is' : 'they are' }} finished too
      </p>
      <ProjectRunHitl :project="project" :tickets="tickets" />
    </div>
  </section>

  <!-- The last run, once it has ended -->
  <section
    v-else-if="last"
    class="mb-6 rounded-lg border px-4 py-3"
    :class="last.needsYou ? 'border-warning bg-warning/5' : 'border-default bg-elevated/40'"
    aria-label="Last research run"
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <UIcon name="i-lucide-telescope" class="size-4" :class="last.needsYou ? 'text-warning' : 'text-muted'" />
      <p class="text-sm">
        <span class="font-medium">Research run {{ last.n }}</span>
        <span class="text-muted"> · {{ researchRunEndText(last) }}</span>
      </p>
      <span class="text-xs text-muted" :title="`Ended ${localStamp(last.endedAt)}`">{{ ago(last.endedAt) }}</span>
      <span v-if="last.forced.length" class="text-xs text-warning" :title="`Their sessions were gone, so the run closed them and carried the rest over: ${last.forced.join(', ')}`">
        {{ last.forced.length }} closed by the run
      </span>
    </div>
    <div v-if="last.followUps.length" class="mt-2 flex flex-wrap items-center gap-2" :role="last.needsYou ? 'status' : undefined">
      <UIcon v-if="last.needsYou" name="i-lucide-hand" class="size-4 shrink-0 text-warning" />
      <p class="min-w-0 flex-1 text-sm">
        <span class="font-medium">{{ last.followUps.length }} ticket{{ last.followUps.length === 1 ? ' was' : 's were' }} filed during the run</span>
        <span class="text-muted"> ({{ last.followUps.join(', ') }}) — it never picked {{ last.followUps.length === 1 ? 'it' : 'them' }} up. Prune what you don't want, then Run research runs what is left.</span>
      </p>
      <UButton v-if="last.needsYou" size="xs" color="neutral" variant="soft" :loading="isBusy(project, 'dismiss')" @click="dismiss(project).catch(() => {})">
        Dismiss
      </UButton>
    </div>
  </section>
</template>
