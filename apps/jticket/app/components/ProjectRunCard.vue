<script setup lang="ts">
// One running project on the Running page (a ProjectRun, ~/utils/projectRuns.ts):
// where the run has got to, how long it has been in this phase, what is in
// flight, and — when it stands still for the human — why, with the way on
// right there: Continue past a gate, Retry a paused step, launch the HITL
// tickets it waits on. Everything it shows is read off project.auto (or, for a
// review out, the review project's record), which the server keeps current;
// the buttons are the project strip's own calls.
import type { Project, Ticket } from '~/utils/tracker'
import type { AutoPhase } from '~/utils/autoLoop'
import { STALL_NUDGE_MS } from '~/utils/autoLoop'
import { elapsed, type ProjectRun, type RunKind, type RunTicket } from '~/utils/projectRuns'
import { projectTypeLabel } from '~/utils/projectType'

const props = defineProps<{
  run: ProjectRun
  // The project's tickets, and every ticket in the tracker (blocked-by edges cross projects).
  tickets: Ticket[]
  allTickets: Ticket[]
  // The page's clock, so every card's "12m" ticks together.
  now: number
}>()

const { continueGate, retry } = useAutoLoop()
const research = useResearchRun()
const figureOut = useFigureOutRun()
const { focus } = useHerdr()
const toast = useToast()
// A Figure-out queue's grilling, asking you: its herdr pane.
const askingAgent = computed(() => (props.run.kind === 'figure-out' ? props.run.inFlight.find((f) => f.state === 'stopped' && project.value.auto?.agents[f.ticket.key]) : null))
async function goToGrilling() {
  const agent = askingAgent.value && project.value.auto?.agents[askingAgent.value.ticket.key]
  if (!agent) return
  await focus({ agent }).catch((err) => toast.add({ title: 'herdr', description: herdrErrorText(err), color: 'error', icon: 'i-lucide-triangle-alert' }))
}
// Stop for whichever queue this card is: a research run, or a plan's Figure-out queue.
const queue = computed(() => (props.run.kind === 'figure-out' ? figureOut : research))
const { openEditTicket, openEditProject } = useTrackerModals()

const project = computed<Project>(() => props.run.project)
const finished = computed(() => props.tickets.filter((t) => isFinished(t.status)).length)

const PHASE_ICON: Record<AutoPhase, string> = {
  idle: 'i-lucide-ellipsis',
  implementing: 'i-lucide-hammer',
  merging: 'i-lucide-git-merge',
  reviewing: 'i-lucide-scan-search',
  fixing: 'i-lucide-wrench',
  'merging-fixes': 'i-lucide-git-merge',
  gate: 'i-lucide-hand',
  reporting: 'i-lucide-file-text',
  'arch-reviewing': 'i-lucide-drafting-compass',
  'arch-fixing': 'i-lucide-wrench',
  'arch-merging': 'i-lucide-git-merge',
  'slice-reporting': 'i-lucide-file-text',
}
const KIND: Record<RunKind, { color: 'primary' | 'success' | 'info' | 'neutral'; icon: string }> = {
  contract: { color: 'primary', icon: 'i-lucide-file-signature' },
  plan: { color: 'primary', icon: 'i-lucide-list-ordered' },
  loop: { color: 'success', icon: 'i-lucide-infinity' },
  research: { color: 'success', icon: 'i-lucide-telescope' },
  'figure-out': { color: 'success', icon: 'i-lucide-messages-square' },
  job: { color: 'info', icon: 'i-lucide-wand-sparkles' },
  review: { color: 'info', icon: 'i-lucide-scan-search' },
  sessions: { color: 'neutral', icon: 'i-lucide-terminal' },
}
const phaseIcon = computed(() => (props.run.phase ? PHASE_ICON[props.run.phase] : KIND[props.run.kind].icon))

const segmentClass = (state: string) =>
  state === 'done' ? 'bg-success' : state === 'current' ? (props.run.needsYou ? 'bg-warning' : 'bg-primary animate-pulse') : 'bg-accented'

// The watchdog's view of a stopped session, as the project strip words it.
function chipTitle(f: RunTicket): string {
  if (f.state !== 'stopped') return f.ticket.title
  if (f.background) return `${f.ticket.title} — its session stopped ${elapsed(f.stoppedSince, props.now)} ago to wait for a background task it started; the loop leaves it alone until that ends.`
  const every = STALL_NUDGE_MS / 60_000
  return f.nudgedAt
    ? `${f.ticket.title} — its session stopped with the ticket open; the loop checked in with it ${elapsed(f.nudgedAt, props.now)} ago and asks again every ${every}m. It may be waiting on its own checks.`
    : `${f.ticket.title} — its session stopped ${elapsed(f.stoppedSince, props.now)} ago with the ticket still open; the loop checks in with it after ${every}m.`
}

// One card's own button, so a Continue here doesn't spin every other card's.
const acting = ref<'' | 'continue' | 'retry'>('')
async function act(what: 'continue' | 'retry') {
  if (acting.value) return
  acting.value = what
  try {
    await (what === 'continue' ? continueGate(project.value) : retry(project.value))
  } catch {
    // useAutoLoop already said why in a toast.
  } finally {
    acting.value = ''
  }
}
</script>

<template>
  <!-- The id is the anchor a type page's Running mark leads to (/running#run-KEY). -->
  <article
    :id="runCardId(project.key)"
    class="group/run flex scroll-mt-6 flex-col gap-3 rounded-lg border p-4 target:ring-2 target:ring-primary"
    :class="run.needsYou ? 'border-warning/60 bg-warning/5' : 'border-default bg-elevated/40'"
  >
    <!-- key · what drives it · time in this phase -->
    <div class="flex items-center gap-2 text-xs">
      <span class="font-mono text-muted">{{ project.key }}</span>
      <UBadge color="neutral" variant="outline" size="sm">{{ projectTypeLabel(project.mode) }}</UBadge>
      <UBadge :color="KIND[run.kind].color" variant="subtle" size="sm" :icon="KIND[run.kind].icon">{{ run.kindLabel }}</UBadge>
      <UTooltip v-if="run.stopRequested" :text="run.kind === 'research' ? 'No further ticket starts; the run ends once the sessions in flight have finished' : run.kind === 'figure-out' ? 'No further Figure-out starts; the queue ends once the grilling in flight has finished' : run.kind === 'plan' ? 'Auto mode turns off once the step in progress is finished' : 'Auto mode turns off once this loop is finished'">
        <UBadge color="warning" variant="subtle" size="sm" icon="i-lucide-octagon-pause">stopping</UBadge>
      </UTooltip>
      <UButton
        icon="i-lucide-pencil"
        size="xs"
        color="neutral"
        variant="ghost"
        aria-label="Edit project"
        class="ml-auto opacity-0 transition group-hover/run:opacity-100 focus-visible:opacity-100"
        @click="openEditProject(project)"
      />
      <span v-if="run.since" class="inline-flex items-center gap-1 tabular-nums text-muted" :title="`In this phase since ${localStamp(run.since)}`">
        <UIcon name="i-lucide-clock" class="size-3" />{{ elapsed(run.since, now) }}
      </span>
    </div>

    <NuxtLink :to="`/projects/${project.key}`" class="group">
      <h2 class="line-clamp-2 text-lg font-semibold text-balance group-hover:text-primary">{{ project.title }}</h2>
    </NuxtLink>

    <!-- Where it has got to -->
    <div>
      <div class="mb-1.5 flex items-center gap-1.5 text-sm">
        <UIcon :name="phaseIcon" class="size-4 shrink-0" :class="run.needsYou ? 'text-warning' : 'text-primary'" />
        <span class="font-medium">{{ run.phaseLabel }}</span>
        <span v-if="run.where" class="text-muted">· {{ run.where }}</span>
      </div>
      <ol v-if="run.track.length" class="flex gap-0.5" :aria-label="`${run.where} — ${run.phaseLabel}`">
        <li
          v-for="(s, i) in run.track"
          :key="i"
          class="h-1.5 flex-1 rounded-full"
          :class="segmentClass(s.state)"
          :title="`${i + 1}. ${s.label}${s.state === 'current' ? ' — in progress' : s.state === 'done' ? ' — done' : ''}`"
        />
      </ol>
    </div>

    <!-- It needs you: why, and the way on -->
    <div v-if="run.attention" class="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm" role="status">
      <div class="flex items-center gap-1.5 font-medium text-warning">
        <UIcon name="i-lucide-hand" class="size-4 shrink-0" />
        <span>{{ run.attention.title }}</span>
        <span v-if="run.attention.blocking" class="ml-auto shrink-0 text-xs font-normal tabular-nums">{{ elapsed(run.attention.since, now) }}</span>
      </div>
      <p v-if="run.attention.detail" class="mt-1 line-clamp-4 text-xs text-default">{{ run.attention.detail }}</p>
      <ProjectRunHitl v-if="run.attention.kind === 'hitl'" :project="project" :tickets="tickets" class="mt-2" />
      <UButton v-else-if="run.attention.kind === 'contract'" class="mt-2" size="xs" color="warning" icon="i-lucide-arrow-right" :to="`/projects/${project.key}?tab=contract`">Open the contract</UButton>
      <UButton
        v-else-if="run.attention.kind === 'gate'"
        class="mt-2"
        size="xs"
        color="success"
        icon="i-lucide-play"
        :loading="acting === 'continue'"
        @click="act('continue')"
      >
        Continue
      </UButton>
      <UButton
        v-else-if="run.attention.retryable"
        class="mt-2"
        size="xs"
        icon="i-lucide-rotate-ccw"
        :loading="acting === 'retry'"
        @click="act('retry')"
      >
        {{ run.attention.title === 'Waiting for the slot' ? 'Start anyway' : 'Retry step' }}
      </UButton>
      <!-- A Figure-out queue's grilling is asking: its pane is where you answer -->
      <UButton
        v-else-if="run.attention.kind === 'asking' && askingAgent"
        class="mt-2"
        size="xs"
        color="warning"
        icon="i-lucide-square-terminal"
        @click="goToGrilling"
      >
        Go to grilling
      </UButton>
      <!-- A research run or Figure-out queue with nothing left it can start: stopping it is the way on -->
      <UButton
        v-else-if="run.attention.kind === 'standing-still'"
        class="mt-2"
        size="xs"
        color="warning"
        variant="soft"
        icon="i-lucide-octagon-pause"
        :loading="queue.isBusy(project, 'stop')"
        @click="queue.stop(project).catch(() => {})"
      >
        Stop the run
      </UButton>
      <!-- A research run ended with tickets filed during it: run what is left, or let the note go -->
      <div v-else-if="run.attention.kind === 'follow-ups'" class="mt-2 flex flex-wrap items-center gap-2">
        <ResearchRunButton :project="project" :tickets="tickets" size="xs" />
        <UButton size="xs" color="neutral" variant="soft" :loading="research.isBusy(project, 'dismiss')" @click="research.dismiss(project).catch(() => {})">
          Dismiss
        </UButton>
      </div>
    </div>
    <p v-else class="text-sm text-muted">
      {{ run.doing }}
      <NuxtLink v-if="run.reviewKey" :to="`/reviews/${run.reviewKey}`" class="whitespace-nowrap text-primary hover:underline">Open the review room</NuxtLink>
    </p>

    <!-- A run plan's set-aside work: the HITL ticket and what waits behind it -->
    <p v-if="run.aside" class="flex items-start gap-1.5 text-xs text-muted" data-testid="run-aside">
      <UIcon name="i-lucide-corner-down-right" class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ run.aside }}</span>
    </p>

    <!-- In flight: the sessions out, the PRs landing, what is still queued -->
    <div v-if="run.inFlight.length || run.queued.length || run.prs.length || run.orchestratorsStopped" class="flex flex-wrap items-center gap-1.5">
      <button
        v-for="f in run.inFlight"
        :key="f.ticket.id"
        type="button"
        class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-xs hover:border-primary"
        :class="f.state === 'stopped' ? 'border-warning/60 text-warning' : 'border-info/40'"
        :title="chipTitle(f)"
        @click="openEditTicket(f.ticket)"
      >
        <UIcon
          :name="f.state === 'stopped' ? (f.nudgedAt ? 'i-lucide-alarm-clock' : 'i-lucide-hourglass') : 'i-lucide-loader-circle'"
          class="size-3"
          :class="f.state === 'working' && 'animate-spin text-info'"
        />
        {{ f.ticket.key }}
        <span v-if="f.since" class="text-muted">{{ elapsed(f.since, now) }}</span>
      </button>
      <span
        v-for="pr in run.prs"
        :key="pr.id"
        class="inline-flex items-center gap-1 rounded-md border border-default px-1.5 py-0.5 font-mono text-xs"
        :class="(pr.status === 'merged' || pr.status === 'closed') && 'opacity-60'"
        :title="`${pr.ticketTitle || pr.title} — ${pr.status}`"
      >
        <UIcon
          :name="pr.status === 'conflicted' ? 'i-lucide-git-pull-request-closed' : pr.status === 'open' ? 'i-lucide-git-pull-request' : 'i-lucide-git-merge'"
          class="size-3"
          :class="pr.status === 'conflicted' ? 'text-error' : pr.status === 'open' ? 'text-muted' : 'text-success'"
        />
        {{ pr.key }}
      </span>
      <span v-if="run.queued.length" class="text-xs text-muted" :title="`Queued — each starts as a session frees: ${run.queued.map((q) => q.ticket.key).join(', ')}`">
        +{{ run.queued.length }} queued
      </span>
      <span v-if="run.orchestratorsStopped" class="inline-flex items-center gap-1 text-xs text-warning" title="An orchestrator was seen stopped with tickets open — the loop checks in with it, and replaces it only if it is gone">
        <UIcon name="i-lucide-alarm-clock" class="size-3" /> {{ run.orchestratorsStopped === 1 ? 'orchestrator' : `${run.orchestratorsStopped} orchestrators` }} stopped
      </span>
    </div>

    <div class="mt-auto flex items-center gap-3 pt-1">
      <TicketProgress :tickets="tickets" :all-tickets="allTickets" :project="project" class="flex-1" />
      <span class="shrink-0 font-mono text-xs tabular-nums text-muted">{{ finished }}/{{ tickets.length }}</span>
    </div>
  </article>
</template>
