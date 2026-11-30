<script setup lang="ts">
import type { Project } from '~/composables/useTracker'
import { mergeOrder, moveBy, moveTo, sortByOrder } from '~/utils/projectOrder'
import { isDraftTicket } from '~/utils/ticketPlan'
import { projectDoneState, sortRecentlyFinished } from '~/utils/projectDone'
import { projectReadiness, projectRun, sortRuns, type ProjectRun } from '~/utils/projectRuns'

useHead({ title: 'Projects' })

// Codebase-scoped, like every list page — the raw arrays stay in useTracker.
const { refresh, updateProject, reorderProjects, prs } = useTracker()
// PR review projects have their own board (/reviews) and never list here.
const { boardProjects: projects, boardTickets: tickets, selectedPath } = useCodebase()
const { openNewProject, openEditProject, onDeleteProject } = useTrackerModals()

// The run cards' "12m in this phase" — one clock for the page, to the minute.
// useState, so the client hydrates with the instant the server rendered at
// (a fresh Date.now() there would tip "33m" into "34m" and mismatch).
const now = useState('jticket-projects-now', () => Date.now())
let clock: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  clock = setInterval(() => { now.value = Date.now() }, 30_000)
})
onBeforeUnmount(() => clearInterval(clock))

// ── Import a project bundle (produced by the project page's Export button) ──
const toast = useToast()
const bundleInput = ref<HTMLInputElement>()
const importing = ref(false)

async function importBundle(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const bundle = JSON.parse(await file.text())
    // ?repo= attaches the imported project to the selected codebase — the
    // bundle never carries a repo path (it's local to the exporting machine).
    const res = await $fetch<{ project: Project }>('/api/projects/import', {
      method: 'POST',
      body: bundle,
      query: selectedPath.value ? { repo: selectedPath.value } : undefined,
    })
    await refresh()
    toast.add({ title: `Imported ${res.project.key} · ${res.project.title}`, color: 'success' })
    navigateTo(`/projects/${res.project.key}`)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    toast.add({ title: 'Import failed', description: detail, color: 'error' })
  } finally {
    importing.value = false
  }
}

// Every ticket under a project. TicketProgress buckets these into the
// flow-state bar on each card. A plan's ticket-plan drafts aren't work yet —
// they count nowhere until approve moves them into their build (the plan's
// own page and its graph node leave them out the same way).
function ticketsFor(projectId: string | null) {
  return tickets.value.filter((t) => t.projectId === projectId && !isDraftTicket(t))
}

// A project is done only once someone marked it done (Mark done). One nobody
// marked whose tickets are all finished is 'finished': it waits for that mark
// under Recently finished. An empty, unmarked project is open — nothing is
// finished about it, it just hasn't been broken down yet.
const doneStates = computed(() => new Map(projects.value.map((p) => [p.id, projectDoneState(p, ticketsFor(p.id))])))
const stateOf = (project: Project) => doneStates.value.get(project.id) ?? null
const isOpen = (project: Project) => !stateOf(project)

// What is running comes first: every project with a run on — auto mode (at a
// gate or paused included), a plan-build / ticket-plan / retro session out,
// tickets launched by hand — is a card at the top, all of them in view at
// once (projectRun, ~/utils/projectRuns.ts). A run shows there whatever else
// is true of its project: hidden, or with every ticket finished and a gate
// still waiting. The ones standing still for you lead.
const runs = computed<ProjectRun[]>(() =>
  sortRuns(projects.value.flatMap((p) => projectRun(p, ticketsFor(p.id), prs.value) ?? [])),
)
const runningIds = computed(() => new Set(runs.value.map((r) => r.project.id)))
const waitingOnYou = computed(() => runs.value.filter((r) => r.needsYou).length)
// 1 run = one wide card; 2 = halves; 3 or more = thirds, so three fit above the fold.
const runGrid = computed(() =>
  runs.value.length <= 1 ? 'grid-cols-1' : runs.value.length === 2 ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1 lg:grid-cols-2 xl:grid-cols-3',
)

// Then everything that isn't running: Up next in your order, one line each;
// Recently finished — every ticket finished, waiting for you to mark it done,
// the latest first; the Project backlog you've hidden; and the projects you
// marked done, folded at the bottom. A finished or done project is only ever
// in its own section, hidden or not.
// `activeProjects` is the whole order — running ones too, since a run's
// project comes back to its place when the run ends; `upNext` is what shows.
const activeProjects = computed(() => sortByOrder(projects.value.filter((p) => isOpen(p) && !p.hidden)))
const upNext = computed(() => activeProjects.value.filter((p) => !runningIds.value.has(p.id)))
const hiddenProjects = computed(() => sortByOrder(projects.value.filter((p) => isOpen(p) && p.hidden && !runningIds.value.has(p.id))))
const finishedProjects = computed(() =>
  sortRecentlyFinished(projects.value.filter((p) => stateOf(p) === 'finished' && !runningIds.value.has(p.id)), (p) => ticketsFor(p.id)),
)
const doneProjects = computed(() => projects.value.filter((p) => stateOf(p) === 'done' && !runningIds.value.has(p.id)))
const showDone = ref(false)
const showFinished = ref(true)
const showHidden = ref(true)

// What it would take to start each project that isn't running — the hint on its row.
const readiness = computed(() => new Map(
  [...upNext.value, ...hiddenProjects.value].map((p) => [p.id, projectReadiness(p, ticketsFor(p.id), tickets.value)]),
))

const unassignedCount = computed(() => tickets.value.filter((t) => !t.projectId).length)

// ── Drag to reorder ──
// Native drag and drop, started only from a row's ⋮⋮ handle: pointerdown
// there arms that one wrapper as draggable, so a click anywhere else is still
// a link. While dragging, `dragOrder` is the live order of the rows; on drop
// the whole active list is renumbered in one write — the rows in their new
// order, the running projects in the places they held (mergeOrder).
const armedId = ref<string | null>(null)
const dragId = ref<string | null>(null)
const dragOrder = ref<string[] | null>(null)
const projectById = computed(() => new Map(projects.value.map((p) => [p.id, p])))
const orderedUpNext = computed(() =>
  dragOrder.value
    ? dragOrder.value.map((id) => projectById.value.get(id)).filter((p): p is Project => !!p)
    : upNext.value,
)

function armDrag(e: PointerEvent, id: string) {
  armedId.value = (e.target as HTMLElement).closest('.drag-handle') ? id : null
}
function onDragStart(e: DragEvent, id: string) {
  if (armedId.value !== id) {
    e.preventDefault()
    return
  }
  dragId.value = id
  dragOrder.value = upNext.value.map((p) => p.id)
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
  }
}
function onDragOver(e: DragEvent, targetId: string) {
  if (!dragId.value || !dragOrder.value) return
  e.preventDefault()
  if (targetId === dragId.value) return
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const after = e.clientY > rect.top + rect.height / 2
  const next = moveTo(dragOrder.value, dragId.value, targetId, after)
  if (next.join() !== dragOrder.value.join()) dragOrder.value = next
}
async function onDragEnd() {
  const order = dragOrder.value
  const before = upNext.value.map((p) => p.id)
  armedId.value = null
  dragId.value = null
  if (order && order.join() !== before.join()) await saveOrder(order)
  dragOrder.value = null
}
// `ids` = the rows in their new order.
async function saveOrder(ids: string[]) {
  try {
    await reorderProjects(mergeOrder(activeProjects.value.map((p) => p.id), ids))
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    toast.add({ title: 'Could not save the new order', description: detail, color: 'error' })
    await refresh()
  }
}
// Alt+↑/↓ on a handle — the keyboard way to reorder. Focus follows the
// project to its new place.
async function moveProject(project: Project, delta: -1 | 1) {
  const ids = upNext.value.map((p) => p.id)
  const next = moveBy(ids, project.id, delta)
  if (next === ids) return
  await saveOrder(next)
  await nextTick()
  document.querySelector<HTMLElement>(`[data-project-id="${project.id}"] .drag-handle`)?.focus()
}

// ── Hide / unhide — the Project backlog ──
// Hiding only changes this list: the project's tickets, auto loop and links
// carry on. Unhiding brings it back on top — placed explicitly here, since
// the server can only put it above the placed projects, and before the first
// drag nothing is placed.
async function setHidden(project: Project, hidden: boolean) {
  try {
    await updateProject(project.id, { hidden })
    if (!hidden) await reorderProjects([project.id, ...activeProjects.value.map((p) => p.id).filter((id) => id !== project.id)])
    toast.add({
      title: hidden ? `${project.key} moved to the Project backlog` : `${project.key} is back on top`,
      icon: hidden ? 'i-lucide-eye-off' : 'i-lucide-eye',
      actions: hidden ? [{ label: 'Undo', onClick: () => { setHidden(project, false) } }] : undefined,
    })
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    toast.add({ title: `Could not ${hidden ? 'hide' : 'unhide'} ${project.key}`, description: detail, color: 'error' })
  }
}
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="mb-6 flex items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-bold">Projects</h1>
          <p class="text-sm text-muted">
            {{ runs.length }} running<span v-if="waitingOnYou" class="font-medium text-warning"> · {{ waitingOnYou }} waiting on you</span>
            · {{ upNext.length }} up next<span v-if="finishedProjects.length" class="font-medium text-success"> · {{ finishedProjects.length }} finished, yours to mark done</span><span v-if="hiddenProjects.length"> · {{ hiddenProjects.length }} in the backlog</span><span v-if="doneProjects.length"> · {{ doneProjects.length }} done</span>
          </p>
        </div>
        <div class="flex gap-2">
          <input ref="bundleInput" type="file" accept="application/json,.json" class="hidden" @change="importBundle">
          <UButton
            icon="i-lucide-upload"
            variant="ghost"
            color="neutral"
            :loading="importing"
            @click="bundleInput?.click()"
          >
            Import
          </UButton>
          <UButton icon="i-lucide-folder-tree" variant="soft" color="neutral" @click="openNewProject">New project</UButton>
        </div>
      </div>

      <!-- Empty state -->
      <div v-if="!projects.length" class="flex flex-col items-center gap-4 rounded-lg border border-dashed border-default py-20 text-center">
        <UIcon name="i-lucide-folder-tree" class="size-10 text-muted" />
        <div>
          <p class="font-medium">No projects yet</p>
          <p class="text-sm text-muted">Create a project to group your tickets.</p>
        </div>
        <div class="flex gap-2">
          <UButton icon="i-lucide-upload" variant="soft" color="neutral" :loading="importing" @click="bundleInput?.click()">
            Import a bundle
          </UButton>
          <UButton icon="i-lucide-folder-tree" @click="openNewProject">New project</UButton>
        </div>
      </div>

      <template v-else>
        <!-- Running — every run in view at once, the ones waiting on you first -->
        <div class="mb-2 flex items-center gap-2">
          <span class="relative flex size-2">
            <span v-if="runs.length" class="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
            <span class="relative inline-flex size-2 rounded-full" :class="runs.length ? 'bg-success' : 'bg-accented'" />
          </span>
          <h2 class="text-sm font-semibold uppercase tracking-wide text-muted">Running</h2>
          <span class="text-xs text-muted">{{ runs.length }}</span>
        </div>
        <div v-if="runs.length" class="grid gap-3" :class="runGrid">
          <ProjectRunCard
            v-for="run in runs"
            :key="run.project.id"
            :run="run"
            :tickets="ticketsFor(run.project.id)"
            :all-tickets="tickets"
            :now="now"
          />
        </div>
        <p v-else class="rounded-lg border border-dashed border-default px-4 py-6 text-center text-sm text-muted">
          Nothing is running. A project's jButton or its Run setup tab starts one.
        </p>

        <!-- Up next — everything else that's open, in your order, one line each -->
        <div class="mb-2 mt-10 flex items-center gap-2">
          <h2 class="text-sm font-semibold uppercase tracking-wide text-muted">Up next</h2>
          <span class="text-xs text-muted">{{ upNext.length }}</span>
          <span v-if="upNext.length > 1" class="ml-auto inline-flex items-center gap-1 text-xs text-dimmed">
            <UIcon name="i-lucide-grip-vertical" class="size-3.5" /> drag to reorder
          </span>
        </div>
        <div v-if="orderedUpNext.length" class="flex flex-col border-t border-default">
          <div
            v-for="project in orderedUpNext"
            :key="project.id"
            :data-project-id="project.id"
            :draggable="armedId === project.id"
            class="border-b border-default transition-opacity"
            :class="dragId === project.id && 'opacity-40'"
            @pointerdown="armDrag($event, project.id)"
            @dragstart="onDragStart($event, project.id)"
            @dragover="onDragOver($event, project.id)"
            @drop.prevent
            @dragend="onDragEnd"
          >
            <ProjectRow
              :project="project"
              :tickets="ticketsFor(project.id)"
              :all-tickets="tickets"
              :readiness="readiness.get(project.id)"
              sortable
              @edit="openEditProject"
              @delete="onDeleteProject"
              @hide="setHidden($event, true)"
              @move="moveProject"
            />
          </div>
        </div>

        <!-- Nothing waiting: it is all running, shipped or parked -->
        <div v-else class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-default py-12 text-center">
          <UIcon :name="runs.length ? 'i-lucide-activity' : hiddenProjects.length ? 'i-lucide-eye-off' : 'i-lucide-party-popper'" class="size-8 text-muted" />
          <p class="font-medium">Nothing up next</p>
          <p class="text-sm text-muted">
            {{ runs.length ? 'Every open project is running.' : hiddenProjects.length ? 'Everything open is in the Project backlog — unhide one to bring it back.' : finishedProjects.length ? 'Every project is finished — the ones below wait for you to mark them done.' : 'Every project is done.' }}
          </p>
        </div>

        <!-- Recently finished — every ticket finished, not marked done: yours to close -->
        <section v-if="finishedProjects.length" class="mt-8">
          <UButton
            :icon="showFinished ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            variant="ghost"
            color="neutral"
            size="sm"
            @click="showFinished = !showFinished"
          >
            Recently finished · {{ finishedProjects.length }}
          </UButton>
          <span class="ml-2 text-xs text-dimmed">every ticket is finished — a project is done only once you mark it</span>
          <div v-if="showFinished" class="mt-2 flex flex-col border-t border-default">
            <div v-for="project in finishedProjects" :key="project.id" class="border-b border-default">
              <ProjectRow
                :project="project"
                :tickets="ticketsFor(project.id)"
                :all-tickets="tickets"
                awaits-mark
                @edit="openEditProject"
                @delete="onDeleteProject"
              />
            </div>
          </div>
        </section>

        <!-- Project backlog — hidden projects, parked but not finished -->
        <section v-if="hiddenProjects.length" class="mt-8">
          <UButton
            :icon="showHidden ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            variant="ghost"
            color="neutral"
            size="sm"
            @click="showHidden = !showHidden"
          >
            Project backlog · {{ hiddenProjects.length }}
          </UButton>
          <span class="ml-2 text-xs text-dimmed">hidden from Up next — their tickets carry on, and a run in one still shows under Running</span>
          <div v-if="showHidden" class="mt-2 flex flex-col border-t border-default opacity-80">
            <div v-for="project in hiddenProjects" :key="project.id" class="border-b border-default">
              <ProjectRow
                :project="project"
                :tickets="ticketsFor(project.id)"
                :all-tickets="tickets"
                :readiness="readiness.get(project.id)"
                @edit="openEditProject"
                @delete="onDeleteProject"
                @unhide="setHidden($event, false)"
              />
            </div>
          </div>
        </section>

        <!-- Done — the projects you marked done, out of the way at the bottom -->
        <section v-if="doneProjects.length" class="mt-6">
          <UButton
            :icon="showDone ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            variant="ghost"
            color="neutral"
            size="sm"
            @click="showDone = !showDone"
          >
            Done · {{ doneProjects.length }}
          </UButton>
          <div v-if="showDone" class="mt-2 flex flex-col border-t border-default">
            <div v-for="project in doneProjects" :key="project.id" class="border-b border-default">
              <ProjectRow
                :project="project"
                :tickets="ticketsFor(project.id)"
                :all-tickets="tickets"
                done
                @edit="openEditProject"
                @delete="onDeleteProject"
              />
            </div>
          </div>
        </section>
      </template>

      <!-- Tickets that belong to no project -->
      <div v-if="unassignedCount" class="mt-8 flex flex-wrap gap-3">
        <NuxtLink
          to="/"
          class="inline-flex items-center gap-2 rounded-md border border-dashed border-default px-3 py-2 text-sm text-muted hover:border-primary hover:text-default"
        >
          <UIcon name="i-lucide-layers" class="size-4" />
          {{ unassignedCount }} unassigned {{ unassignedCount === 1 ? 'ticket' : 'tickets' }}
        </NuxtLink>
      </div>
    </UContainer>
  </div>
</template>
