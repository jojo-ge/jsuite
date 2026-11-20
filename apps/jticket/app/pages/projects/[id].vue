<script setup lang="ts">
import type { Doc } from '~/composables/useTracker'
import type { Explainer } from '@jsuite/documents/types'

const route = useRoute()
const { projects, tickets, docs, prs, updateProject } = useTracker()
const { reopen: reopenProject } = useProjectDone()
const {
  openNewTicket,
  openEditTicket,
  openEditProject,
  onDeleteTicket,
  onDeleteProject,
} = useTrackerModals()

// The route param is a project key (e.g. PROJ-1) or id; resolve from state.
const projectRef = computed(() => String(route.params.id))
const project = computed(() =>
  projects.value.find((p) => p.key === projectRef.value || p.id === projectRef.value),
)

const projectDocs = computed(() =>
  project.value ? docs.value.filter((d) => d.projectId === project.value!.id) : [],
)
// Every ticket under this project — the header's rollup line and its
// flow-state bar. A plan's ticket-plan drafts aren't its work: they sit in
// the Ticket plan tab until approve moves them into their builds.
const projectTickets = computed(() =>
  project.value ? tickets.value.filter((t) => t.projectId === project.value!.id && !isDraftTicket(t)) : [],
)
// An auto-mode run that is waiting on this human's HITL tickets marks the
// browser tab too — the page is usually in the background while a run works.
const needsHuman = computed(() =>
  humanWait(project.value?.auto, projectTickets.value.map((t) => ({ key: t.key, status: t.status, hitl: isHitl(t) || isPaused(t) }))),
)
useHead(() => ({
  title: project.value ? `${needsHuman.value ? '✋ ' : ''}${project.value.key} ${project.value.title}` : projectRef.value,
}))
const draftCount = computed(() =>
  project.value ? tickets.value.filter((t) => t.projectId === project.value!.id && isDraftTicket(t)).length : 0,
)
const stats = computed(() => ({
  tickets: projectTickets.value.length,
  done: projectTickets.value.filter((x) => isFinished(x.status)).length,
}))

// The description renders in full on the Overview tab.
const { render: renderMd } = useMarkdown()
const renderedDescription = computed(() =>
  project.value?.description ? renderMd(project.value.description) : '',
)

// Documents render compact — a one-line list or a pill strip — instead of full
// cards that read like tickets. The choice is per-visitor and in-memory.
const docsView = ref<'rows' | 'chips'>('rows')

// The page's tabs. The board is the default; the rest is set-once material
// that used to stack above it. The open tab rides in ?tab= so a reload or a
// shared link lands on it.
const MONITOR_TABS = ['board', 'overview', 'analytics']
type ProjectTab = 'board' | 'run' | 'ticket-plan' | 'overview' | 'docs' | 'diff' | 'prs' | 'review' | 'agents' | 'loops' | 'analytics' | 'retro'
const PROJECT_TABS: ProjectTab[] = ['board', 'run', 'ticket-plan', 'overview', 'docs', 'diff', 'prs', 'review', 'agents', 'loops', 'analytics', 'retro']
const router = useRouter()
const tab = computed<ProjectTab>({
  get: () => {
    const q = String(route.query.tab ?? '')
    // The retired Branches tab: old links land on the Diff tab that replaced it.
    if (q === 'branches') return 'diff'
    // The retired Review setup tab (a PR review project's review plan): the
    // review starts from the Review tab now.
    if (q === 'review-setup') return 'review'
    // A plan review project reads a plan, not a branch: no Diff, no Pull requests.
    if (project.value?.mode === 'planreview' && (q === 'prs' || q === 'diff')) return 'board'
    // A monitor run is a report: its findings (the board), its description, its session's analytics.
    if (isMonitorProject(project.value) && !MONITOR_TABS.includes(q)) return 'board'
    return (PROJECT_TABS as string[]).includes(q) ? (q as ProjectTab) : 'board'
  },
  set: (value) => {
    // ?review= belongs to the Review tab, and the Diff tab's target
    // (?pr= / ?gh= / ?head= / ?base=) to it; leaving either drops them.
    const { pr, gh, head, base, ...rest } = route.query
    const diff = value === 'diff' ? { pr, gh, head, base } : {}
    router.replace({ query: { ...rest, ...diff, tab: value === 'board' ? undefined : value, review: value === 'review' ? route.query.review : undefined } })
  },
})
// Open local PRs — the PRs tab's badge, so a waiting queue still shows while
// the tab is closed. The panel itself loads GitHub's side on open.
const openPrCount = computed(() =>
  project.value
    ? prs.value.filter((p) => p.projectId === project.value!.id && (p.status === 'open' || p.status === 'conflicted')).length
    : 0,
)
const loopCount = computed(() => project.value?.auto?.history?.length ?? 0)
const allTabItems = computed(() => [
  { label: 'Board', value: 'board', icon: 'i-lucide-layout-list', badge: stats.value.tickets || undefined },
  // Run setup — build a run plan by hand (standard projects: auto mode drives only those).
  ...(project.value?.mode === 'standard'
    ? [{ label: 'Run setup', value: 'run', icon: 'i-lucide-list-ordered', badge: project.value.runPlan?.steps.length || undefined }]
    : []),
  // Ticket plan — a plan's draft build tickets and the builds and reviews proposed for them.
  ...(project.value?.mode === 'plan'
    ? [{ label: 'Ticket plan', value: 'ticket-plan', icon: 'i-lucide-list-tree', badge: draftCount.value || undefined }]
    : []),
  { label: 'Overview', value: 'overview', icon: 'i-lucide-align-left' },
  { label: 'Docs', value: 'docs', icon: 'i-lucide-file-text', badge: projectDocs.value.length || undefined },
  // Diff — the project's branch, a local PR or a GitHub PR, side by side (was jDiff).
  // A plan review project has no branch: it reads a plan.
  ...(project.value?.mode === 'planreview' ? [] : [{ label: 'Diff', value: 'diff', icon: 'i-lucide-git-compare' }]),
  // A PR review project's fixes are local PRs onto its mirror of the PR head, so it has the
  // tab too (without the roll-up PR — the mirror is never pushed); a plan review has no branch.
  ...(project.value?.mode === 'planreview' || reviewNeedsPr(project.value)
    ? []
    : [{ label: 'Pull requests', value: 'prs', icon: 'i-lucide-git-pull-request', badge: openPrCount.value || undefined }]),
  { label: 'Review', value: 'review', icon: 'i-lucide-scan-search' },
  { label: 'Agents', value: 'agents', icon: 'i-lucide-message-square-code' },
  ...(loopCount.value ? [{ label: 'Loops', value: 'loops', icon: 'i-lucide-repeat', badge: loopCount.value }] : []),
  // How long each ticket took, phase by phase, and what its sessions cost — read off claude's transcripts.
  { label: 'Analytics', value: 'analytics', icon: 'i-lucide-chart-no-axes-column' },
  // Retro — what the project's sessions say should change, collected when it is marked done.
  ...(project.value?.doneAt || project.value?.retro
    ? [{ label: 'Retro', value: 'retro', icon: 'i-lucide-history', badge: project.value.retro?.running ? 'running' : project.value.retro?.findings.length || undefined }]
    : []),
])
// A monitor run keeps three of them, its board reading "Findings".
const tabItems = computed(() =>
  isMonitorProject(project.value)
    ? allTabItems.value.filter((t) => MONITOR_TABS.includes(t.value)).map((t) => (t.value === 'board' ? { ...t, label: 'Findings', icon: 'i-lucide-radar' } : t))
    : allTabItems.value,
)
// Where the back link and a delete lead: a review's home is the Reviews board, a monitor run's the Monitors page.
const home = computed(() =>
  isReviewProject(project.value) ? { to: '/reviews', label: 'All reviews' } : isMonitorProject(project.value) ? { to: '/monitors', label: 'All monitors' } : { to: '/projects', label: 'All projects' },
)

// The Agents tab's PR-target picker — the same per-browser preference the
// board's run-all uses.
const { herdrUp, promptTarget } = useHerdrDispatch()

// Clicking a doc previews its shared document (the same object /docs/[key]
// renders) in a modal; a footer link opens the full page.
const previewDoc = ref<Doc | null>(null)
const previewContent = ref<Explainer | null>(null)
const previewLoading = ref(false)
const previewOpen = ref(false)
async function openDocPreview(d: Doc) {
  previewDoc.value = d
  previewContent.value = null
  previewOpen.value = true
  previewLoading.value = true
  try {
    previewContent.value = d.documentKey ? await $fetch<Explainer>(`/api/documents/${d.documentKey}`) : null
  } catch {
    previewContent.value = null
  } finally {
    previewLoading.value = false
  }
}

// The integration branch, from the header: cut it in one click when the project
// has a repo but no branch yet, and once it exists open its Diff tab. The
// GitHub panel below refetches on its own (the composable bumps a shared
// revision).
const { creating: creatingBranch, createBranch } = useIntegrationBranch()
const branchDiffUrl = computed(() =>
  project.value?.repo && project.value.integrationBranch ? diffTabUrl(project.value.key) : null,
)

// The header's ⋯ menu — everything the header used to lay out as buttons
// that isn't needed every visit.
const menuItems = computed(() => {
  const p = project.value
  if (!p) return []
  // A monitor run is a report: nothing to cut, hide or export — rename it, or delete it with its findings.
  if (isMonitorProject(p)) {
    return [
      [{ label: 'Edit project', icon: 'i-lucide-pencil', onSelect: () => openEditProject(p) }],
      [{ label: 'Delete this run', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: removeProject }],
    ]
  }
  const branch = p.repo && !p.integrationBranch
    ? [{ label: 'Cut integration branch', icon: 'i-lucide-git-branch-plus', onSelect: () => createBranch(p.id) }]
    : branchDiffUrl.value
      ? [{ label: `Diff ${p.integrationBranch}`, icon: 'i-lucide-git-compare', to: branchDiffUrl.value }]
      : []
  return [
    [
      { label: 'New ticket', icon: 'i-lucide-plus', onSelect: () => openNewTicket(p.id) },
      { label: 'Edit project', icon: 'i-lucide-pencil', onSelect: () => openEditProject(p) },
      // The projects page's Project backlog — parks the project off the list;
      // nothing about the project itself changes.
      p.hidden
        ? { label: 'Unhide on projects page', icon: 'i-lucide-eye', onSelect: () => updateProject(p.id, { hidden: false }) }
        : { label: 'Hide to project backlog', icon: 'i-lucide-eye-off', onSelect: () => updateProject(p.id, { hidden: true }) },
      // The Done mark comes off here; putting it on is the header's Mark done button.
      ...(p.doneAt ? [{ label: 'Reopen project', icon: 'i-lucide-rotate-ccw', onSelect: () => reopenProject(p) }] : []),
      ...branch,
      { label: 'Export', icon: 'i-lucide-download', onSelect: () => window.location.assign(`/api/projects/${p.id}/export`) },
    ],
    [{ label: 'Delete project', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: removeProject }],
  ]
})

// A review project made from the create modal has no pull request yet: the
// page is only the PR picker (OpenPrList's attach mode) until one is picked.
// `byPr` there needs the repo's other review projects, so a PR that already
// has one offers to open it instead.
const needsPr = computed(() => reviewNeedsPr(project.value))
const repoReviewProjects = computed(() =>
  projects.value.filter((p) => isReviewProject(p) && p.repo === project.value?.repo),
)
const pickerMenuItems = computed(() => {
  const p = project.value
  if (!p) return []
  return [
    [{ label: 'Edit project', icon: 'i-lucide-pencil', onSelect: () => openEditProject(p) }],
    [{ label: 'Delete project', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: removeProject }],
  ]
})

async function removeProject() {
  if (!project.value) return
  const back = home.value.to
  await onDeleteProject(project.value)
  // onDeleteProject only mutates on confirm; navigate away if it's gone.
  if (!projects.value.some((p) => p.id === project.value?.id)) navigateTo(back)
}
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <!-- Not found -->
      <div v-if="!project" class="flex flex-col items-center gap-4 py-24 text-center">
        <UIcon name="i-lucide-folder-x" class="size-12 text-muted" />
        <div>
          <p class="text-lg font-medium">Project not found</p>
          <p class="text-sm text-muted">It may have been deleted.</p>
        </div>
        <UButton icon="i-lucide-arrow-left" to="/projects">Back to projects</UButton>
      </div>

      <!-- A review project with no pull request yet: the PR picker and nothing
           else — no tabs, no board. Picking one attaches it and the full
           page takes over. -->
      <template v-else-if="needsPr">
        <UButton icon="i-lucide-arrow-left" size="sm" color="neutral" variant="ghost" to="/reviews" class="mb-4">
          All reviews
        </UButton>
        <div class="mb-6 flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="font-mono text-xs text-muted">{{ project.key }}</span>
              <UBadge color="primary" variant="subtle" size="sm" icon="i-lucide-git-pull-request">
                {{ projectTypeLabel(project.mode) }}
              </UBadge>
              <span class="text-xs text-muted">no pull request yet</span>
            </div>
            <h1 class="mt-1 text-3xl font-bold text-balance">{{ project.title }}</h1>
          </div>
          <UDropdownMenu :items="pickerMenuItems" :content="{ align: 'end' }">
            <UButton icon="i-lucide-ellipsis" size="sm" color="neutral" variant="ghost" aria-label="More project actions" />
          </UDropdownMenu>
        </div>
        <!-- Made by moving on into a graph's review: where it sits, and the build whose roll-up PR to pick. -->
        <ProjectGraphStrip :key="`strip-${project.id}`" :project="project" />
        <OpenPrList
          v-if="project.repo"
          :key="project.repo"
          :repo="project.repo"
          :projects="repoReviewProjects"
          :attach-to="project"
        />
        <UAlert
          v-else
          color="warning"
          variant="subtle"
          icon="i-lucide-folder-git-2"
          title="This review project has no repo"
          description="Its pull request is picked from a repo's open PRs — set the repo first."
          :actions="[{ label: 'Edit project', onClick: () => openEditProject(project!) }]"
        />
      </template>

      <template v-else>
        <!-- A PR review project's home is the Reviews board, not the projects board. -->
        <UButton
          icon="i-lucide-arrow-left"
          size="sm"
          color="neutral"
          variant="ghost"
          :to="home.to"
          class="mb-4"
        >
          {{ home.label }}
        </UButton>

        <!-- Project header — identity, progress, and the few actions used
             every visit; the rest sit in the ⋯ menu -->
        <div class="mb-6">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="font-mono text-xs text-muted">{{ project.key }}</span>
                <UBadge
                  v-if="project.mode === 'plan'"
                  color="primary"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-compass"
                >
                  {{ projectTypeLabel(project.mode) }}
                </UBadge>
                <UBadge
                  v-else-if="project.mode === 'todo'"
                  color="warning"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-list-todo"
                >
                  TODO list
                </UBadge>
                <UBadge
                  v-else-if="project.mode === 'predeploy'"
                  color="error"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-bug"
                >
                  Predeploy
                </UBadge>
                <UBadge
                  v-else-if="project.mode === 'prreview'"
                  color="primary"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-git-pull-request"
                >
                  {{ projectTypeLabel(project.mode) }}
                </UBadge>
                <UBadge
                  v-else-if="project.mode === 'planreview'"
                  color="primary"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-scan-search"
                >
                  {{ projectTypeLabel(project.mode) }}
                </UBadge>
                <UBadge
                  v-else-if="project.mode === 'monitor'"
                  color="info"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-radar"
                >
                  {{ projectTypeLabel(project.mode) }}
                </UBadge>
                <UBadge v-else color="secondary" variant="subtle" size="sm">{{ projectTypeLabel(project.mode) }}</UBadge>
                <span v-if="project.mode === 'monitor'" class="text-xs text-muted">{{ stats.tickets }} finding{{ stats.tickets === 1 ? '' : 's' }}</span>
                <span v-else class="text-xs text-muted">{{ stats.done }}/{{ stats.tickets }} tickets done</span>
              </div>
              <h1 class="mt-1 text-3xl font-bold text-balance">{{ project.title }}</h1>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <!-- Share with a peer — jTicket sync's capability link (DOC-30) -->
              <ProjectShare v-if="project.mode !== 'monitor'" :project="project" />
              <!-- Shared project: pull the coworker's half on demand — both
                   sides pull since TICK-295 (each serves the other's direction) -->
              <SyncPull v-if="project.share" :project="project" />
              <!-- The jButton — auto mode on/off -->
              <!-- On a review project it fixes the review's findings on the local mirror of the PR head -->
              <AutoLoopButton
                v-if="project.mode === 'standard' || (project.mode === 'prreview' && project.prReview)"
                :project="project"
                :tickets="projectTickets"
                :all-tickets="tickets"
              />
              <!-- The explicit Done mark — pressing it also launches the project's retro -->
              <ProjectDoneButton v-if="project.mode !== 'todo' && project.mode !== 'monitor'" :project="project" :tickets="projectTickets" />
              <UDropdownMenu :items="menuItems" :content="{ align: 'end' }">
                <UButton
                  icon="i-lucide-ellipsis"
                  size="sm"
                  color="neutral"
                  variant="ghost"
                  :loading="creatingBranch === project.id"
                  aria-label="More project actions"
                />
              </UDropdownMenu>
            </div>
          </div>
          <!-- The bar only — the board's banner carries the counts, so the
               numbers show once, in one vocabulary -->
          <TicketProgress
            v-if="projectTickets.length && project.mode !== 'monitor'"
            :tickets="projectTickets"
            :all-tickets="tickets"
            :project="project"
            class="mt-3"
          />
        </div>

        <!-- Its graph: before/after links, and the not-yet-moved-on briefing -->
        <ProjectGraphStrip :key="project.id" :project="project" />

        <!-- The fleet environment holding its integration branch, when one does -->
        <ClientOnly>
          <ProjectFleetStrip v-if="project.mode === 'standard'" :key="`fleet-${project.id}`" :project="project" />
        </ClientOnly>

        <!-- A monitor run: how it came out, and how its findings stand against the run before -->
        <ProjectMonitorRun v-if="project.mode === 'monitor'" :project="project" :tickets="projectTickets" />

        <!-- Auto mode's loop — phase, what it's waiting on, the stop button -->
        <AutoLoopPanel :project="project" :tickets="projectTickets" />

        <!-- Pending pull approvals — the serving side's per-pull human gate -->
        <SyncPullRequests :project-id="project.id" class="mb-6" />

        <!-- Work / setup tabs — the board is the default; everything set once
             lives in a tab of its own instead of stacking above the tickets -->
        <UTabs v-model="tab" :items="tabItems" :content="false" variant="link" class="mb-6 w-full" />

        <!-- Board. The TODO project gets its checklist instead of a board —
             same rendering the board page pins at the top. -->
        <template v-if="tab === 'board'">
          <TodoList v-if="project.mode === 'todo'" :project="project" :tickets="projectTickets" />
          <TicketBoard
            v-else
            :tickets="projectTickets"
            :all-tickets="tickets"
            :plan="project.mode === 'plan'"
            :project="project"
            :body="project.description"
            lean
            @new-ticket="openNewTicket(project.id)"
            @edit-ticket="openEditTicket"
            @delete-ticket="onDeleteTicket"
          />
        </template>

        <!-- Overview — the description (a plan project's map), then the
             integration branch: cut or set it, and connect its worktree -->
        <section v-else-if="tab === 'overview'" class="space-y-8">
          <div v-if="renderedDescription" class="jx-prose max-w-3xl" v-html="renderedDescription" />
          <div v-else class="flex flex-col items-center gap-3 rounded-lg border border-dashed border-default py-10 text-center">
            <p class="text-sm text-muted">No description yet.</p>
            <UButton icon="i-lucide-pencil" size="sm" variant="soft" @click="openEditProject(project)">
              Add a description
            </UButton>
          </div>
          <ProjectIntegrationBranch v-if="!isReviewProject(project) && !isMonitorProject(project)" :project="project" @configure="openEditProject(project)" />
        </section>

        <!-- Documents — compact rows or chips; a click previews the doc -->
        <section v-else-if="tab === 'docs'">
          <div class="mb-3 flex items-center gap-2">
            <UFieldGroup v-if="projectDocs.length" size="xs">
              <UButton
                icon="i-lucide-list"
                :color="docsView === 'rows' ? 'primary' : 'neutral'"
                :variant="docsView === 'rows' ? 'solid' : 'outline'"
                @click="docsView = 'rows'"
              >
                Rows
              </UButton>
              <UButton
                icon="i-lucide-tags"
                :color="docsView === 'chips' ? 'primary' : 'neutral'"
                :variant="docsView === 'chips' ? 'solid' : 'outline'"
                @click="docsView = 'chips'"
              >
                Chips
              </UButton>
            </UFieldGroup>
            <UButton
              icon="i-lucide-file-plus"
              size="xs"
              color="neutral"
              variant="soft"
              class="ml-auto"
              :to="`/docs/new?project=${project.id}`"
            >
              New doc
            </UButton>
          </div>

          <p v-if="!projectDocs.length" class="rounded-md border border-dashed border-default px-4 py-6 text-center text-sm text-muted">
            No documents in {{ project.key }} yet.
          </p>

          <!-- Rows: a tight one-line list -->
          <div v-else-if="docsView === 'rows'" class="overflow-hidden rounded-lg border border-default">
            <button
              v-for="d in projectDocs"
              :key="d.id"
              type="button"
              class="flex w-full items-center gap-2 border-b border-default/60 px-3 py-1.5 text-left text-sm last:border-0 hover:bg-elevated/40"
              @click="openDocPreview(d)"
            >
              <UIcon name="i-lucide-file-text" class="size-3.5 shrink-0 text-muted" />
              <span class="w-16 shrink-0 font-mono text-xs text-muted">{{ d.key }}</span>
              <span class="truncate">{{ d.title }}</span>
              <UBadge :color="DOC_STATUS_META[d.status].color" variant="subtle" size="sm" class="ml-auto shrink-0">
                {{ DOC_STATUS_META[d.status].label }}
              </UBadge>
            </button>
          </div>

          <!-- Chips: a wrapping row of pills; hover shows the full title -->
          <div v-else class="flex flex-wrap gap-2">
            <UTooltip v-for="d in projectDocs" :key="d.id" :text="d.title">
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-full border border-default bg-elevated/40 px-3 py-1 text-xs hover:bg-elevated/70"
                @click="openDocPreview(d)"
              >
                <span
                  class="size-1.5 rounded-full"
                  :class="DOC_STATUS_META[d.status].color === 'success' ? 'bg-success' : 'bg-neutral-400'"
                />
                <span class="font-mono text-muted">{{ d.key }}</span>
                <span class="max-w-44 truncate">{{ d.title }}</span>
              </button>
            </UTooltip>
          </div>
        </section>

        <!-- Diff — jDiff's side-by-side viewer over the target in the query -->
        <ProjectDiff v-else-if="tab === 'diff'" :project="project" @configure="openEditProject(project)" />

        <!-- Pull requests — local PRs onto the integration branch, GitHub's, and the roll-up PR -->
        <ProjectGithub v-else-if="tab === 'prs'" :project="project" pinned-open @configure="openEditProject(project)" />

        <!-- Review — jReview runs over this project's branches; findings → tickets here -->
        <ProjectReviews v-else-if="tab === 'review'" :project="project" @configure="openEditProject(project)" />

        <!-- Agents — how hand-offs reach an agent: the PR target, the herdr
             workspace, and the prompts themselves -->
        <section v-else-if="tab === 'agents'" class="space-y-6">
          <div class="space-y-2">
            <h2 class="text-sm font-semibold uppercase tracking-wide text-muted">Hand-offs</h2>
            <div class="flex flex-wrap items-center gap-2">
              <USelect
                v-if="project.mode === 'standard'"
                v-model="promptTarget"
                :items="HANDOFF_PROMPT_OPTIONS"
                value-key="value"
                icon="i-lucide-git-pull-request"
                size="sm"
                class="w-60"
                aria-label="Where the hand-off prompt points its PR"
              />
              <HerdrTabChips :project="project" />
              <span v-if="!herdrUp" class="text-xs text-muted">herdr isn't running — hand-offs copy their prompt instead.</span>
            </div>
            <p v-if="project.mode === 'standard'" class="text-xs text-muted">
              Where a hand-off's PR goes. Remembered in this browser.
            </p>
          </div>
          <ProjectPrompts :project="project" pinned-open />
        </section>

        <!-- Loops — the jButton's finished loops -->
        <AutoLoopHistory v-else-if="tab === 'loops'" :project="project" />

        <ProjectAnalytics v-else-if="tab === 'analytics'" :project="project" />

        <!-- Retro — the findings the project's retro reported back -->
        <ProjectRetro v-else-if="tab === 'retro'" :project="project" />

        <!-- Run setup — the human's own run plan for auto mode -->
        <RunSetup v-else-if="tab === 'run' && project.mode === 'standard'" :project="project" :tickets="projectTickets" :all-tickets="tickets" />

        <!-- Ticket plan — a plan's drafts grouped by proposed build, and Approve -->
        <ProjectTicketPlan v-else-if="tab === 'ticket-plan' && project.mode === 'plan'" :project="project" />
      </template>
    </UContainer>

    <!-- Document preview -->
    <UModal
      v-model:open="previewOpen"
      :title="previewDoc ? `${previewDoc.key} — ${previewDoc.title}` : 'Document'"
      :ui="{ content: 'sm:max-w-4xl' }"
    >
      <template #body>
        <div class="max-h-[70vh] overflow-y-auto">
          <div v-if="previewLoading" class="py-16 text-center text-sm text-muted">Loading…</div>
          <DocumentArticle v-else-if="previewContent" :doc="previewContent" />
          <p v-else class="py-16 text-center text-sm text-muted">No content yet for this document.</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="previewOpen = false">Close</UButton>
          <UButton v-if="previewDoc" icon="i-lucide-external-link" @click="navigateTo(`/docs/${previewDoc.key}`)">
            Open full document
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
