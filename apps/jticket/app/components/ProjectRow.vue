<script setup lang="ts">
// One project as a line of its type's page (Builds, Plans, Predeploy,
// Research — ProjectTypePage.vue) or of All projects, where it also names its
// type: key, title, what it would take to start it,
// progress, when it last moved. A project with a run on is marked Running,
// and the mark leads to its card on the Running page. The description lives
// on the project's Overview tab, not here.
// The ⋮⋮ handle is where a drag starts (the page arms the drag on pointerdown
// there, so a click anywhere else still opens the project); Alt+↑/↓ on it
// moves the project one place. Hide parks it in the Backlog. An
// `awaitsMark` row — every ticket finished, nobody marked it done — carries the
// Mark done button instead: that mark is the only thing left to do about it.
import type { Project, Ticket } from '~/composables/useTracker'
import { lastActivity, shortAge } from '~/utils/projectOrder'
import { readinessText, type ProjectReadiness, type ReadinessState } from '~/utils/projectRuns'

const props = defineProps<{
  project: Project
  tickets: Ticket[]
  // Every ticket in the tracker, so blocked-by edges resolve across projects.
  allTickets: Ticket[]
  // What it would take to start it — left out for a finished project.
  readiness?: ProjectReadiness | null
  // Marked done — dimmed, no handle, no hide (done projects have their own section).
  done?: boolean
  // Every ticket finished, not marked done yet — Mark done in place of Hide.
  awaitsMark?: boolean
  // Reorderable — shows the ⋮⋮ handle.
  sortable?: boolean
  // A run is on — marked Running, linking to its card on /running.
  running?: boolean
  // Name the project's type — on All projects, where the types are mixed.
  showType?: boolean
}>()
const emit = defineEmits<{
  edit: [project: Project]
  delete: [project: Project]
  hide: [project: Project]
  unhide: [project: Project]
  move: [project: Project, delta: -1 | 1]
}>()

const READINESS: Record<ReadinessState, { class: string; icon: string; hint: string }> = {
  ready: { class: 'text-success', icon: 'i-lucide-play', hint: 'AFK tickets on the frontier — a loop could start on them now' },
  'needs-you': { class: 'text-warning', icon: 'i-lucide-hand', hint: 'Only HITL or paused tickets are on the frontier — nothing runs until you have worked them' },
  blocked: { class: 'text-error', icon: 'i-lucide-lock', hint: 'Every open ticket is blocked by another' },
  idle: { class: 'text-dimmed', icon: 'i-lucide-circle-dashed', hint: 'Its open tickets are claimed already, or the other side\'s to start' },
  empty: { class: 'text-dimmed', icon: 'i-lucide-circle-dashed', hint: '' },
}
const ready = computed(() => (props.readiness && props.readiness.state !== 'empty' ? { ...READINESS[props.readiness.state], text: readinessText(props.readiness) } : null))

const finished = computed(() => props.tickets.filter((t) => isFinished(t.status)).length)
const lastMoved = computed(() => lastActivity(props.tickets))
const age = computed(() => shortAge(lastMoved.value))

// The row is a link to the project, so the Running mark navigates by hand
// (a link inside a link isn't valid HTML).
function openRun() {
  navigateTo(`/running#${runCardId(props.project.key)}`)
}

function onHandleKey(e: KeyboardEvent) {
  if (!e.altKey) return
  if (e.key === 'ArrowUp') { e.preventDefault(); emit('move', props.project, -1) }
  if (e.key === 'ArrowDown') { e.preventDefault(); emit('move', props.project, 1) }
}
</script>

<template>
  <!-- draggable=false: a link drags as a URL by default, which would beat the
       wrapper's own drag. The page's wrapper owns dragging. -->
  <NuxtLink
    :to="`/projects/${project.key}`"
    draggable="false"
    class="group flex items-center gap-2.5 px-2 py-1.5 transition hover:bg-elevated/50"
    :class="done && 'opacity-60 hover:opacity-100'"
  >
    <span
      v-if="sortable"
      class="drag-handle cursor-grab rounded text-dimmed hover:text-default focus-visible:outline-2 focus-visible:outline-primary"
      role="button"
      tabindex="0"
      :aria-label="`Drag ${project.key} to reorder — Alt+↑/↓ moves it`"
      @click.prevent
      @keydown="onHandleKey"
    >
      <UIcon name="i-lucide-grip-vertical" class="size-4" />
    </span>
    <span v-else class="w-4 shrink-0" />
    <span class="w-16 shrink-0 font-mono text-xs text-muted">{{ project.key }}</span>

    <h2 class="min-w-0 flex-1 truncate text-sm font-semibold group-hover:text-primary" :title="project.title">
      {{ project.title }}
    </h2>

    <UBadge v-if="showType" color="neutral" variant="subtle" size="sm" class="shrink-0">{{ projectTypeLabel(project.mode) }}</UBadge>

    <UButton
      v-if="running"
      size="xs"
      color="success"
      variant="subtle"
      icon="i-lucide-activity"
      class="shrink-0"
      :aria-label="`${project.key} is running — open its card on Running`"
      @click.prevent.stop="openRun"
    >
      Running
    </UButton>

    <UTooltip v-if="project.doneAt" :text="`Marked done ${project.doneAt.slice(0, 10)}`">
      <UBadge color="success" variant="subtle" size="sm" icon="i-lucide-circle-check-big" class="shrink-0">Done</UBadge>
    </UTooltip>

    <!-- What it would take to start it -->
    <span v-if="ready" class="hidden w-32 shrink-0 items-center gap-1 text-xs sm:inline-flex" :class="ready.class" :title="ready.hint">
      <UIcon :name="ready.icon" class="size-3 shrink-0" />
      <span class="truncate">{{ ready.text }}</span>
    </span>
    <span v-else-if="!done" class="hidden w-32 shrink-0 sm:block" />

    <TicketProgress :tickets="tickets" :all-tickets="allTickets" :project="project" class="w-20 shrink-0" />
    <span class="w-12 shrink-0 text-right font-mono text-xs tabular-nums text-muted">{{ finished }}/{{ tickets.length }}</span>
    <span
      class="w-10 shrink-0 text-right text-xs text-muted"
      :title="lastMoved ? `Last ticket change ${lastMoved.slice(0, 10)}` : 'No tickets yet'"
    >
      {{ age }}
    </span>
    <div class="flex shrink-0 gap-0.5 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
      <UButton icon="i-lucide-pencil" size="xs" color="neutral" variant="ghost" aria-label="Edit project" @click.prevent="emit('edit', project)" />
      <UButton icon="i-lucide-trash-2" size="xs" color="error" variant="ghost" aria-label="Delete project" @click.prevent="emit('delete', project)" />
    </div>
    <ProjectDoneButton v-if="awaitsMark" :project="project" :tickets="tickets" row />
    <UButton
      v-else-if="!done"
      :icon="project.hidden ? 'i-lucide-eye' : 'i-lucide-eye-off'"
      size="xs"
      color="neutral"
      variant="ghost"
      class="shrink-0"
      @click.prevent="project.hidden ? emit('unhide', project) : emit('hide', project)"
    >
      {{ project.hidden ? 'Unhide' : 'Hide' }}
    </UButton>
  </NuxtLink>
</template>
