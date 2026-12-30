<script setup lang="ts">
// One project type's page — Builds, Plans or Research (TYPE_PAGES
// in ~/utils/projectPages.ts) — or, with mode 'all', the homepage: All
// projects, every one of those types as one list, each row naming its type.
// The projects of the selected codebase, in four sections. Up next — every open project, in your order (drag the ⋮⋮
// handle or Alt+↑/↓), each with what it would take to start it; Recently
// finished — every ticket finished, waiting for you to mark it done, the
// latest first; the hidden projects; and Done, the ones you marked,
// folded at the bottom. A project with a run on stays in its section, marked
// Running, the mark leading to its card on the Running page.
import type { Project } from '~/composables/useTracker'
import { mergeOrder, moveBy, moveTo, sortByOrder } from '~/utils/projectOrder'
import { isDraftTicket } from '~/utils/ticketDraft'
import { projectDoneState, sortRecentlyFinished } from '~/utils/projectDone'
import { projectReadiness } from '~/utils/projectRuns'
import type { GraphView } from '~/utils/graphs'
import { ALL_PROJECTS_PAGE, BACKLOG_PAGE, isListedMode, typePageFor, type ListedMode } from '~/utils/projectPages'

const props = defineProps<{ mode: ListedMode | 'all' }>()
const all = computed(() => props.mode === 'all')
const page = computed(() => (props.mode === 'all' ? ALL_PROJECTS_PAGE : typePageFor(props.mode)!))
// The type a new project starts as: this page's, or — on All projects — the create modal's pick.
const newMode = computed(() => (props.mode === 'all' ? undefined : props.mode))

useHead({ title: () => page.value.label })

// Codebase-scoped, like every list page — the raw arrays stay in useTracker.
const { refresh, updateProject, reorderProjects } = useTracker()
const { scopedProjects, scopedTickets: tickets, selectedPath, reviewProjects } = useCodebase()
const { openNewProject, openEditProject, onDeleteProject } = useTrackerModals()

// Every project the type pages list (all three types), and this page's own. A codebase's
// standing Pre-deploy and Post-deploy projects are builds no type page lists: Deploys has them.
const listed = computed(() => scopedProjects.value.filter((p) => isListedMode(p)))
const ofThisType = (p: Project) => all.value || typePageFor(p)?.mode === props.mode
// What All projects leaves to other pages: the reviews (their own board) and the TODO list.
const todoProject = computed(() => scopedProjects.value.find((p) => p.mode === 'todo') ?? null)
const projects = computed(() => listed.value.filter(ofThisType))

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

// The graph each project sits in: every section nests its rows under their
// graph (ProjectGraphGroups), the projects in no graph on their own below.
const { revision } = useLiveStatus()
const { data: graphData, refresh: refreshGraphs } = await useAsyncData(
  'project-list-graphs',
  () => $fetch<GraphView[]>('/api/graphs', { query: selectedPath.value ? { repo: selectedPath.value } : {} }),
  { watch: [selectedPath], default: () => [] as GraphView[] },
)
watch(revision, () => refreshGraphs())
const graphByProject = computed(() => {
  const map = new Map<string, GraphView>()
  for (const g of graphData.value ?? []) for (const n of g.nodes) if (n.projectId) map.set(n.projectId, g)
  return map
})
const graphOf = (p: Project) => graphByProject.value.get(p.id) ?? null
// Rows reorder only among their own group: a graph's projects, or the ones in none.
const groupOf = (id: string) => graphByProject.value.get(id)?.id ?? ''

// Every ticket under a project. A plan's ticket-plan drafts aren't work yet —
// they count nowhere until approve moves them into their build.
function ticketsFor(projectId: string | null) {
  return tickets.value.filter((t) => t.projectId === projectId && !isDraftTicket(t))
}

// A project is done only once someone marked it done (Mark done). One nobody
// marked whose tickets are all finished is 'finished': it waits for that mark
// under Recently finished. An empty, unmarked project is open.
const doneStates = computed(() => new Map(listed.value.map((p) => [p.id, projectDoneState(p, ticketsFor(p.id))])))
const stateOf = (project: Project) => doneStates.value.get(project.id) ?? null
const isOpen = (project: Project) => !stateOf(project)

// Runs, every project type together (useRuns — projectRun in ~/utils/projectRuns.ts).
const { runs } = useRuns()
const runningIds = computed(() => new Set(runs.value.map((r) => r.project.id)))
const runningHere = computed(() => projects.value.filter((p) => runningIds.value.has(p.id)).length)

// The saved order numbers every listed type's open, unhidden projects as one
// list — the Running page sorts by it across types. A type's page reorders
// only its own rows, back into the slots that type held (mergeOrder), so
// every other type's order is left as it was; All projects reorders the list
// itself.
const allActive = computed(() => sortByOrder(listed.value.filter((p) => isOpen(p) && !p.hidden)))
const upNext = computed(() => allActive.value.filter(ofThisType))
const hiddenProjects = computed(() => sortByOrder(projects.value.filter((p) => isOpen(p) && p.hidden)))
const finishedProjects = computed(() =>
  sortRecentlyFinished(projects.value.filter((p) => stateOf(p) === 'finished'), (p) => ticketsFor(p.id)),
)
const doneProjects = computed(() => projects.value.filter((p) => stateOf(p) === 'done'))
const showDone = ref(false)
const showFinished = ref(true)
const showHidden = ref(true)

// What it would take to start each project that isn't running — the hint on its row.
const readiness = computed(() => new Map(
  [...upNext.value, ...hiddenProjects.value]
    .filter((p) => !runningIds.value.has(p.id))
    .map((p) => [p.id, projectReadiness(p, ticketsFor(p.id), tickets.value)]),
))

// ── Drag to reorder ──
// Native drag and drop, started only from a row's ⋮⋮ handle: pointerdown
// there arms that one wrapper as draggable, so a click anywhere else is still
// a link. While dragging, `dragOrder` is the live order of the rows; on drop
// the whole listed order is renumbered in one write (saveOrder).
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
  if (targetId === dragId.value || groupOf(targetId) !== groupOf(dragId.value)) return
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
// `ids` = this type's rows in their new order.
async function saveOrder(ids: string[]) {
  try {
    await reorderProjects(mergeOrder(allActive.value.map((p) => p.id), ids))
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    toast.add({ title: 'Could not save the new order', description: detail, color: 'error' })
    await refresh()
  }
}
// Alt+↑/↓ on a handle — the keyboard way to reorder. Focus follows the
// project to its new place, within its graph's group.
async function moveProject(project: Project, delta: -1 | 1) {
  const all = upNext.value.map((p) => p.id)
  const ids = all.filter((id) => groupOf(id) === groupOf(project.id))
  const next = moveBy(ids, project.id, delta)
  if (next === ids) return
  await saveOrder(mergeOrder(all, next))
  await nextTick()
  document.querySelector<HTMLElement>(`[data-project-id="${project.id}"] .drag-handle`)?.focus()
}

// ── Hide / unhide ──
// Hiding only changes this list: the project's tickets, auto loop and links
// carry on. Unhiding brings it back on top — placed explicitly here, since
// the server can only put it above the placed projects, and before the first
// drag nothing is placed.
async function setHidden(project: Project, hidden: boolean) {
  try {
    await updateProject(project.id, { hidden })
    if (!hidden) await reorderProjects([project.id, ...allActive.value.map((p) => p.id).filter((id) => id !== project.id)])
    toast.add({
      title: hidden ? `${project.key} hidden` : `${project.key} is back on top`,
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
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-bold">{{ page.label }}</h1>
          <p class="max-w-2xl text-sm text-muted">{{ page.blurb }}</p>
          <p v-if="projects.length" class="mt-1 text-sm text-muted">
            {{ upNext.length }} up next<NuxtLink v-if="runningHere" to="/running" class="font-medium text-success hover:underline"> · {{ runningHere }} running</NuxtLink><span v-if="finishedProjects.length" class="font-medium text-success"> · {{ finishedProjects.length }} finished, yours to mark done</span><span v-if="hiddenProjects.length"> · {{ hiddenProjects.length }} hidden</span><span v-if="doneProjects.length"> · {{ doneProjects.length }} done</span>
          </p>
        </div>
        <div v-if="selectedPath" class="flex gap-2">
          <input ref="bundleInput" type="file" accept="application/json,.json" class="hidden" @change="importBundle">
          <UButton icon="i-lucide-upload" variant="ghost" color="neutral" :loading="importing" @click="bundleInput?.click()">
            Import
          </UButton>
          <UButton :icon="page.icon" variant="soft" color="neutral" @click="openNewProject(newMode)">{{ page.newLabel }}</UButton>
        </div>
      </div>

      <p v-if="!selectedPath" class="text-sm text-muted">Pick a codebase in the sidebar first.</p>

      <!-- Empty state -->
      <div v-else-if="!projects.length" class="flex flex-col items-center gap-4 rounded-lg border border-dashed border-default py-20 text-center">
        <UIcon :name="page.icon" class="size-10 text-muted" />
        <div>
          <p class="font-medium">No {{ page.noun ? `${page.noun} ` : '' }}projects yet</p>
          <p class="max-w-xl text-sm text-muted">{{ page.blurb }}</p>
        </div>
        <UButton :icon="page.icon" @click="openNewProject(newMode)">{{ page.newLabel }}</UButton>
      </div>

      <template v-else>
        <!-- Up next — every open project of this page, in your order, one line each -->
        <div class="mb-2 flex items-center gap-2">
          <h2 class="text-sm font-semibold uppercase tracking-wide text-muted">Up next</h2>
          <span class="text-xs text-muted">{{ upNext.length }}</span>
          <span v-if="upNext.length > 1" class="ml-auto inline-flex items-center gap-1 text-xs text-dimmed">
            <UIcon name="i-lucide-grip-vertical" class="size-3.5" /> drag to reorder within a group
          </span>
        </div>
        <ProjectGraphGroups v-if="orderedUpNext.length" :projects="orderedUpNext" :graph-of="graphOf">
          <template #row="{ project }">
            <div
              :data-project-id="project.id"
              :draggable="armedId === project.id"
              class="transition-opacity"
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
                :show-type="all"
                :readiness="readiness.get(project.id)"
                :running="runningIds.has(project.id)"
                sortable
                @edit="openEditProject"
                @delete="onDeleteProject"
                @hide="setHidden($event, true)"
                @move="moveProject"
              />
            </div>
          </template>
        </ProjectGraphGroups>

        <!-- Nothing open: it is all shipped or parked -->
        <div v-else class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-default py-12 text-center">
          <UIcon :name="hiddenProjects.length ? 'i-lucide-eye-off' : 'i-lucide-party-popper'" class="size-8 text-muted" />
          <p class="font-medium">Nothing up next</p>
          <p class="text-sm text-muted">
            {{ hiddenProjects.length ? 'Everything open is hidden — unhide one to bring it back.' : finishedProjects.length ? 'Every project is finished — the ones below wait for you to mark them done.' : 'Every project is done.' }}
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
          <ProjectGraphGroups v-if="showFinished" class="mt-2" :projects="finishedProjects" :graph-of="graphOf">
            <template #row="{ project }">
              <!-- A run still on (a gate waiting, say): Mark done disables itself and says why (doneBlocker). -->
              <ProjectRow
                :project="project"
                :tickets="ticketsFor(project.id)"
                :all-tickets="tickets"
                :show-type="all"
                :running="runningIds.has(project.id)"
                awaits-mark
                @edit="openEditProject"
                @delete="onDeleteProject"
              />
            </template>
          </ProjectGraphGroups>
        </section>

        <!-- Hidden — parked but not finished -->
        <section v-if="hiddenProjects.length" class="mt-8">
          <UButton
            :icon="showHidden ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            variant="ghost"
            color="neutral"
            size="sm"
            @click="showHidden = !showHidden"
          >
            Hidden · {{ hiddenProjects.length }}
          </UButton>
          <span class="ml-2 text-xs text-dimmed">off Up next — their tickets carry on, and a run in one still shows on Running</span>
          <ProjectGraphGroups v-if="showHidden" class="mt-2 opacity-80" :projects="hiddenProjects" :graph-of="graphOf">
            <template #row="{ project }">
              <ProjectRow
                :project="project"
                :tickets="ticketsFor(project.id)"
                :all-tickets="tickets"
                :show-type="all"
                :readiness="readiness.get(project.id)"
                :running="runningIds.has(project.id)"
                @edit="openEditProject"
                @delete="onDeleteProject"
                @unhide="setHidden($event, false)"
              />
            </template>
          </ProjectGraphGroups>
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
          <ProjectGraphGroups v-if="showDone" class="mt-2" :projects="doneProjects" :graph-of="graphOf">
            <template #row="{ project }">
              <ProjectRow
                :project="project"
                :tickets="ticketsFor(project.id)"
                :all-tickets="tickets"
                :show-type="all"
                :running="runningIds.has(project.id)"
                done
                @edit="openEditProject"
                @delete="onDeleteProject"
              />
            </template>
          </ProjectGraphGroups>
        </section>
      </template>

      <!-- All projects lists the four types above; the rest have pages of their own. -->
      <p v-if="all && selectedPath" class="mt-8 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span>Not listed here:</span>
        <NuxtLink to="/reviews" class="inline-flex items-center gap-1 hover:text-primary">
          <UIcon name="i-lucide-git-pull-request" class="size-3.5" /> {{ reviewProjects.length }} review {{ reviewProjects.length === 1 ? 'project' : 'projects' }} on Reviews
        </NuxtLink>
        <NuxtLink to="/monitors" class="inline-flex items-center gap-1 hover:text-primary">
          <UIcon name="i-lucide-radar" class="size-3.5" /> monitor runs on Monitors
        </NuxtLink>
        <NuxtLink :to="BACKLOG_PAGE" class="inline-flex items-center gap-1 hover:text-primary">
          <UIcon name="i-lucide-inbox" class="size-3.5" /> what has no type yet on Backlog
        </NuxtLink>
        <NuxtLink v-if="todoProject" :to="`/projects/${todoProject.key}`" class="inline-flex items-center gap-1 hover:text-primary">
          <UIcon name="i-lucide-list-todo" class="size-3.5" /> the TODO list
        </NuxtLink>
      </p>
    </UContainer>
  </div>
</template>
