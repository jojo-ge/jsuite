<script setup lang="ts">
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
const needsHuman = computed(() => projectHumanWait(project.value, projectTickets.value, tickets.value))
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

// The page's tabs. The board is the default; the rest is set-once material
// that used to stack above it. The open tab rides in ?tab= so a reload or a
// shared link lands on it.
const MONITOR_TABS = ['board', 'overview', 'analytics']
// A research project has no branch, no PRs and no review of its own: those tabs never show.
// Its runs are research runs, shown on the strip — not loops.
const RESEARCH_HIDDEN_TABS = ['run', 'diff', 'prs', 'review', 'loops']
type ProjectTab = 'board' | 'contract' | 'run' | 'ticket-plan' | 'overview' | 'docs' | 'diff' | 'prs' | 'review' | 'agents' | 'loops' | 'analytics' | 'retro'
const PROJECT_TABS: ProjectTab[] = ['board', 'contract', 'run', 'ticket-plan', 'overview', 'docs', 'diff', 'prs', 'review', 'agents', 'loops', 'analytics', 'retro']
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
    if (isResearchProject(project.value) && RESEARCH_HIDDEN_TABS.includes(q)) return 'board'
    return (PROJECT_TABS as string[]).includes(q) ? (q as ProjectTab) : 'board'
  },
  set: (value) => {
    // ?review= belongs to the Review tab, the Diff tab's target
    // (?pr= / ?gh= / ?head= / ?base=) to it, ?doc= to the Docs tab, ?at= to the Contract tab;
    // leaving one drops its own.
    const { pr, gh, head, base, doc, at, ...rest } = route.query
    const diff = value === 'diff' ? { pr, gh, head, base } : {}
    router.replace({ query: { ...rest, ...diff, tab: value === 'board' ? undefined : value, review: value === 'review' ? route.query.review : undefined, doc: value === 'docs' ? doc : undefined } })
  },
})
// Open local PRs — the PRs tab's badge, so a waiting queue still shows while
// the tab is closed. The panel itself loads GitHub's side on open.
const openPrCount = computed(() =>
  project.value
    ? prs.value.filter((p) => p.projectId === project.value!.id && (p.status === 'open' || p.status === 'conflicted')).length
    : 0,
)
const hasContract = computed(() => project.value?.mode === 'standard' && (!!project.value.contract || contractFacts(projectTickets.value).contract))
const contractBadge = computed(() => {
  const s = project.value?.contract
  return s?.preparedAt && !s.settledAt ? `${s.settled}/${s.total}` : undefined
})
const loopCount = computed(() => project.value?.auto?.history?.length ?? 0)
const allTabItems = computed(() => [
  { label: 'Board', value: 'board', icon: 'i-lucide-layout-list', badge: stats.value.tickets || undefined },
  // Contract — a contract build's decisions, settled there; then its code, approved there.
  ...(hasContract.value ? [{ label: 'Contract', value: 'contract', icon: 'i-lucide-file-signature', badge: contractBadge.value }] : []),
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
    : isResearchProject(project.value)
      ? allTabItems.value.filter((t) => !RESEARCH_HIDDEN_TABS.includes(t.value))
      : allTabItems.value,
)
// Where the back link and a delete lead: the project type's own page (Builds,
// Plans, Predeploy, Research); a review's the Reviews board, a monitor run's the
// Monitors page, the TODO list's the homepage — projectHome in ~/utils/projectPages.ts.
const home = computed(() => projectHome(project.value))
// The backlog item this project was promoted from — the first wording of what it is for.
const backlogSource = computed(() => projects.value.find((p) => !!p.promotedTo && p.promotedTo.projectId === project.value?.id) ?? null)
// A research project's outcome instruction, rendered on its Overview tab.
const renderedOutcome = computed(() => {
  const text = researchOutcome(project.value)
  return text ? renderMd(text) : ''
})

// The Agents tab's PR-target picker — the same per-browser preference the
// board's run-all uses.
const { herdrUp, promptTarget } = useHerdrDispatch()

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
  // A research project has no branch to cut.
  const research = isResearchProject(p)
  const branch = research
    ? []
    : p.repo && !p.integrationBranch
    ? [{ label: 'Cut integration branch', icon: 'i-lucide-git-branch-plus', onSelect: () => createBranch(p.id) }]
    : branchDiffUrl.value
      ? [{ label: `Diff ${p.integrationBranch}`, icon: 'i-lucide-git-compare', to: branchDiffUrl.value }]
      : []
  return [
    [
      { label: 'New ticket', icon: 'i-lucide-plus', onSelect: () => openNewTicket(p.id) },
      { label: 'Edit project', icon: 'i-lucide-pencil', onSelect: () => openEditProject(p) },
      // Its type page's Hidden section — parks the project off Up next; nothing
      // about the project itself changes. Only a type page lists one.
      ...(!isListedMode(p)
        ? []
        : [p.hidden
            ? { label: `Unhide on ${typePageFor(p)!.label}`, icon: 'i-lucide-eye', onSelect: () => updateProject(p.id, { hidden: false }) }
            : { label: `Hide on ${typePageFor(p)!.label}`, icon: 'i-lucide-eye-off', onSelect: () => updateProject(p.id, { hidden: true }) }]),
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
    <!-- The Contract tab has a panel beside its column: it takes the width a wide screen has. -->
    <UContainer class="py-8" :class="tab === 'contract' && hasContract && 'max-w-[1576px]'">
      <!-- Not found -->
      <div v-if="!project" class="flex flex-col items-center gap-4 py-24 text-center">
        <UIcon name="i-lucide-folder-x" class="size-12 text-muted" />
        <div>
          <p class="text-lg font-medium">Project not found</p>
          <p class="text-sm text-muted">It may have been deleted.</p>
        </div>
        <UButton icon="i-lucide-arrow-left" to="/running">Back to Running</UButton>
      </div>

      <!-- A backlog item: its words, Copy, and what it became — no tabs, no board -->
      <template v-else-if="isBacklogItem(project)">
        <UButton icon="i-lucide-arrow-left" size="sm" color="neutral" variant="ghost" :to="home.to" class="mb-4">
          {{ home.label }}
        </UButton>
        <BacklogItem :item="project" @deleted="navigateTo(home.to)" />
      </template>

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
        <!-- Its home: its type's page, or the Reviews board for a review (projectHome). -->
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
                  {{ projectTypeLabel(project) }}
                </UBadge>
                <UTooltip v-else-if="project.standing" :text="STANDING_META[project.standing].blurb">
                  <UBadge color="primary" variant="subtle" size="sm" :icon="STANDING_META[project.standing].icon">
                    {{ projectTypeLabel(project) }} · standing
                  </UBadge>
                </UTooltip>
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
                <UBadge
                  v-else-if="project.mode === 'research'"
                  color="primary"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-telescope"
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
              <!-- Grill Figure-outs — the plan's open Figure-out tickets, one grilling at a time -->
              <FigureOutRunButton v-if="project.mode === 'plan'" :project="project" :tickets="projectTickets" />
              <!-- Run research — every open ticket, 4 sessions at once -->
              <ResearchRunButton v-if="project.mode === 'research'" :project="project" :tickets="projectTickets" />
              <!-- Produce outcome — only on confirmation; while one is out, a badge with Cancel -->
              <ResearchOutcomeButton v-if="project.mode === 'research'" :project="project" :tickets="projectTickets" />
              <!-- The explicit Done mark — pressing it also launches the project's retro -->
              <ProjectDoneButton v-if="project.mode !== 'todo' && project.mode !== 'monitor' && !project.standing" :project="project" :tickets="projectTickets" />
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

        <!-- A build whose open tickets are mostly planning says so — a warning only, it holds nothing -->
        <PlanningWarning v-if="project.mode === 'standard' && !project.share && !project.standing" :key="`planning-${project.id}`" :project="project" :tickets="projectTickets" />

        <!-- A contract build: whose turn its contract is, and the way to it -->
        <ProjectContractStrip v-if="project.mode === 'standard' && tab !== 'contract'" :project="project" :tickets="projectTickets" />

        <!-- One of the codebase's standing two: what it is for, and — on Post-deploy — what is due -->
        <ProjectStandingStrip v-if="project.standing" :key="`standing-${project.id}`" :project="project" :tickets="projectTickets" />

        <!-- A monitor run: how it came out, and how its findings stand against the run before -->
        <ProjectMonitorRun v-if="project.mode === 'monitor'" :project="project" :tickets="projectTickets" />

        <!-- A research project's run — finished, in flight, queued, and Stop — or how the last one ended -->
        <ResearchRunStrip v-if="project.mode === 'research'" :project="project" :tickets="projectTickets" :all-tickets="tickets" />
        <!-- A plan's Figure-out queue — the grilling out now (asking you?), queued, held, and Stop -->
        <FigureOutRunStrip v-else-if="project.mode === 'plan'" :project="project" :tickets="projectTickets" :all-tickets="tickets" />
        <!-- Auto mode's loop — phase, what it's waiting on, the stop button -->
        <AutoLoopPanel v-else :project="project" :tickets="projectTickets" />
        <!-- A build pushed with HITL tickets open: each one, still to walk -->
        <StillToWalk :project="project" :tickets="projectTickets" />

        <!-- Pending pull approvals — the serving side's per-pull human gate -->
        <SyncPullRequests :project-id="project.id" class="mb-6" />

        <!-- Work / setup tabs — the board is the default; everything set once
             lives in a tab of its own instead of stacking above the tickets -->
        <UTabs v-model="tab" :items="tabItems" :content="false" variant="link" class="mb-6 w-full" />

        <!-- Board. The TODO project gets its checklist instead of a board. -->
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

        <!-- Contract — why it is needed, the operator's decisions, what they write, Approve -->
        <ProjectContract v-else-if="tab === 'contract' && hasContract" :key="`contract-${project.id}`" :project="project" />

        <!-- Overview — the description (a plan project's map), then the
             integration branch: cut or set it, and connect its worktree -->
        <section v-else-if="tab === 'overview'" class="space-y-8">
          <NuxtLink v-if="backlogSource" :to="`/projects/${backlogSource.key}`" class="-mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-primary">
            <UIcon name="i-lucide-inbox" class="size-4" /> Promoted from the backlog: <span class="font-mono text-xs">{{ backlogSource.key }}</span> {{ backlogSource.title }}
          </NuxtLink>
          <h2 v-if="project.mode === 'research'" class="-mb-6 text-xs font-semibold uppercase tracking-wide text-muted">Brief</h2>
          <div v-if="renderedDescription" class="jx-prose max-w-3xl" v-html="renderedDescription" />
          <div v-else class="flex flex-col items-center gap-3 rounded-lg border border-dashed border-default py-10 text-center">
            <p class="text-sm text-muted">{{ project.mode === 'research' ? 'No brief yet.' : 'No description yet.' }}</p>
            <UButton icon="i-lucide-pencil" size="sm" variant="soft" @click="openEditProject(project)">
              {{ project.mode === 'research' ? 'Write the brief' : 'Add a description' }}
            </UButton>
          </div>
          <!-- A plan's decisions: each Figure-out ticket beside the decision doc it ended in -->
          <PlanDecisions v-if="project.mode === 'plan'" :project="project" :tickets="projectTickets" :docs="projectDocs" @open-ticket="openEditTicket" />
          <!-- A research project's outcome instruction: what the research should end in -->
          <div v-if="project.mode === 'research'" class="max-w-3xl space-y-2">
            <div class="flex items-center gap-2">
              <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Outcome instruction</h2>
              <UButton icon="i-lucide-pencil" size="xs" color="neutral" variant="ghost" aria-label="Edit the outcome instruction" @click="openEditProject(project)" />
            </div>
            <div v-if="renderedOutcome" class="jx-prose rounded-lg border border-default bg-elevated/30 px-4 py-3" v-html="renderedOutcome" />
            <p v-else class="text-sm text-muted">None yet — say what the research should end in: a summary document, a PRD, a plan, a build…</p>
          </div>
          <!-- What Produce outcome made, every time it ran — and the session out -->
          <ResearchOutcomes v-if="project.mode === 'research'" :project="project" />
          <!-- A build's final review: its work reviewed whole — when, the head it read, the verdict, what is still open -->
          <ProjectFinalReview v-if="project.mode === 'standard'" :key="`final-review-${project.id}`" :project="project" />
          <ProjectIntegrationBranch v-if="!isReviewProject(project) && !isMonitorProject(project) && !isResearchProject(project)" :project="project" @configure="openEditProject(project)" />
        </section>

        <!-- Documents — a sidebar of the project's documents beside the selected one, read inline -->
        <ProjectDocs v-else-if="tab === 'docs'" :project="project" :docs="projectDocs" />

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
  </div>
</template>
