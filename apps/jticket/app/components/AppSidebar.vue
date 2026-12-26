<script setup lang="ts">
// The app's menu: a sidebar down the left of every page (app.vue renders it
// once, beside <NuxtPage>), collapsible to a rail of icons. Top to bottom:
// the logo and the collapse toggle, the codebase switcher, Create, the pages
// in three tiers (Run, Ops, Documentation), and at the foot the things that
// are about the app rather than the work — pending pull approvals, the live
// dot, hand-off prompts, the API guide, notifications, the logo switcher,
// theme.
//
// `collapsed` is app.vue's (a cookie, so the server renders the right width
// and nothing jumps on load).
const collapsed = defineModel<boolean>('collapsed', { required: true })

const route = useRoute()
const { openCreate } = useTrackerModals()
const { projects } = useTracker()

// Create lands in the project you're looking at: on a project page, that one.
const defaultProjectId = computed(() => {
  const m = /^\/projects\/([^/]+)/.exec(route.path)
  if (!m) return null
  const ref = decodeURIComponent(m[1]!)
  return projects.value.find((p) => p.id === ref || p.key === ref)?.id ?? null
})

// A backlog item holds no tickets or docs: from its page, Create has no project picked.
const createInto = computed(() => (isBacklogItem(projects.value.find((p) => p.id === defaultProjectId.value)) ? null : defaultProjectId.value))

// The codebase scope — the switcher under the logo, and the gate on the rest
// of the menu: with nothing selected (first visit, forgotten repo) there is no
// scope to navigate or create into, so only the logo and the foot show.
const { selectedPath, codebases, refreshCodebases, current, label: codebaseLabel, select } = useCodebase()
onMounted(() => { refreshCodebases().catch(() => {}) })

const codebaseName = computed(() => codebaseLabel(current.value ?? { path: selectedPath.value ?? '' }))
const codebaseItems = computed(() => [
  codebases.value.map((c) => ({
    label: codebaseLabel(c),
    icon: 'i-lucide-folder-git-2',
    type: 'checkbox' as const,
    checked: c.path === selectedPath.value,
    onSelect: () => { select(c.path) },
  })),
  [
    ...(selectedPath.value ? [{ label: 'Codebase settings', icon: 'i-lucide-sliders-horizontal', to: '/codebase' }] : []),
    { label: 'Manage codebases…', icon: 'i-lucide-settings-2', to: '/codebases' },
  ],
])

// Whether the live stream is actually delivering. Shown rather than hidden: a
// page that has quietly stopped updating looks exactly like a quiet one, and
// this is the only thing that tells the two apart.
const { status: liveStatus } = useLiveStatus()
const LIVE_META = {
  live: { dot: 'bg-success', label: 'Live', hint: 'Updates arrive as the tracker changes.' },
  connecting: { dot: 'bg-warning', label: 'Connecting', hint: 'Reconnecting to the live stream…' },
  offline: { dot: 'bg-error', label: 'Offline', hint: 'Not receiving updates — reload to catch up.' },
} as const
const live = computed(() => LIVE_META[liveStatus.value])

// The runs standing still for the human — the Running entry's badge.
const { waitingOnYou } = useRuns()
// The codebase's unsolved gate issues — Gate health's badge, none at zero.
const { unsolved: gateUnsolved } = useGateHealthCount()
// A deploy audited and not answered yet, or post-deploy tickets still due — Deploys' badge, none at zero.
const { waiting: deployWaiting } = useDeploysCount()

const colorMode = useColorMode()
function toggleTheme() {
  colorMode.preference = colorMode.value === 'dark' ? 'light' : 'dark'
}

type NavLink = { label: string; icon: string; to: string; badge?: string | number; badgeColor?: 'info' | 'warning' | 'error' | 'success' | 'primary' | 'neutral' }
// The pages, in three tiers: Run — the work, in the order it moves (every project,
// what is running, how projects lead into each other, then each project type);
// Ops — what watches and measures it; Documentation — the shared pools.
const typeLink = (mode: string): NavLink => {
  const p = typePageFor(mode)!
  return { label: p.label, icon: p.icon, to: p.to }
}
const sections = computed<{ title: string; links: NavLink[] }[]>(() => [
  {
    title: 'Run',
    links: [
      // The homepage: every listed type's projects as one list.
      { label: ALL_PROJECTS_PAGE.label, icon: ALL_PROJECTS_PAGE.icon, to: ALL_PROJECTS_PAGE.to },
      // Every run in the codebase, every project type — the badge counts the ones waiting on you.
      { label: 'Running', icon: 'i-lucide-activity', to: '/running', badge: waitingOnYou.value || undefined, badgeColor: 'warning' },
      // What there is to do, before it has a type: written down here, promoted from a chat.
      { label: 'Backlog', icon: 'i-lucide-inbox', to: BACKLOG_PAGE },
      // Linked projects (plan → builds → reviews) and what each delivered.
      { label: 'Graphs', icon: 'i-lucide-waypoints', to: '/graphs' },
      // A page per project type (TYPE_PAGES, ~/utils/projectPages.ts); Reviews —
      // PR reviews, plan reviews and the codebase's open PRs — sits among them.
      typeLink('research'),
      typeLink('plan'),
      typeLink('standard'),
      { label: 'Reviews', icon: 'i-lucide-git-pull-request', to: '/reviews' },
      // Where the cycle closes: the standing Pre-deploy and Post-deploy projects and every deploy that went out — the badge is the deploy waiting for its answer.
      { label: DEPLOYS_PAGE.label, icon: DEPLOYS_PAGE.icon, to: DEPLOYS_PAGE.to, badge: deployWaiting.value || undefined, badgeColor: 'warning' },
    ],
  },
  {
    title: 'Ops',
    links: [
      // The codebase's monitors — repeatable checks of its services and its code; each run is a monitor project.
      { label: 'Monitors', icon: 'i-lucide-radar', to: '/monitors' },
      // The codebase's retro backlog — every retro finding once, with the projects that raised it.
      { label: 'Retros', icon: 'i-lucide-history', to: '/retros' },
      // The codebase's gates — flaky tests, timeouts, broken environments, each gate's figures and the machine lock; the badge is the unsolved issues.
      { label: 'Gate health', icon: 'i-lucide-heart-pulse', to: '/gate-health', badge: gateUnsolved.value || undefined, badgeColor: 'warning' },
      // The codebase's local dev environments — what runs where, their logs, and the commands that drive them.
      { label: 'Fleet', icon: 'i-lucide-server', to: '/fleet' },
      // How projects perform: close times, spend, verification and concurrency across every project.
      { label: 'Analytics', icon: 'i-lucide-chart-no-axes-column', to: '/analytics' },
    ],
  },
  {
    title: 'Documentation',
    links: [
      // Every document in the shared pool (reports, explainers, docs), read at /e/<key>.
      { label: 'All documents', icon: 'i-lucide-book-open-text', to: '/e' },
      // Every chart in the shared pool — the diagrams chart.py pushes and documents embed.
      { label: 'Charts', icon: 'i-lucide-shapes', to: '/charts' },
    ],
  },
])
const footLinks: NavLink[] = [
  { label: 'Hand-off prompts', icon: 'i-lucide-message-square-code', to: '/prompts' },
  { label: 'API guide', icon: 'i-lucide-book-open', to: '/api-guide' },
  // System notifications: which of them this machine gets, and a test button.
  { label: 'Notifications', icon: 'i-lucide-bell', to: '/notifications' },
  // The mark switcher: every mark to try on, picked per browser.
  { label: 'Logo', icon: 'i-lucide-stamp', to: '/logo' },
]
// A section's own pages light its link too; a project page (/projects/PROJ-1)
// lights its type's page — the one its back link goes to.
const activeHome = computed(() => {
  const project = projects.value.find((p) => p.id === defaultProjectId.value)
  return project ? projectHome(project).to : null
})
// The homepage's link is lit on the homepage only — every path starts with '/'.
const isActive = (to: string) =>
  to === '/' ? route.path === '/' : route.path === to || route.path.startsWith(`${to}/`) || activeHome.value === to

// Tooltips name the icons only when the labels are gone.
const tip = { side: 'right' as const }
</script>

<template>
  <aside
    class="sticky top-0 z-20 flex h-screen shrink-0 flex-col gap-3 self-start overflow-y-auto overflow-x-hidden border-r border-default bg-elevated/40 py-3 transition-[width] duration-150 print:hidden"
    :class="collapsed ? 'w-14 items-center px-2' : 'w-56 px-3'"
    aria-label="Menu"
  >
    <!-- Logo + collapse -->
    <div class="flex items-center gap-2" :class="collapsed ? 'flex-col' : 'justify-between'">
      <NuxtLink to="/" class="flex min-w-0 items-center gap-2.5" aria-label="jTicket — all projects">
        <AppLogo :size="30" />
        <span v-if="!collapsed" class="truncate text-lg font-semibold leading-none">jTicket</span>
      </NuxtLink>
      <UTooltip :text="collapsed ? 'Expand the menu' : 'Collapse the menu'" :content="tip">
        <UButton
          :icon="collapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="collapsed ? 'Expand the menu' : 'Collapse the menu'"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        />
      </UTooltip>
    </div>

    <!-- The codebase switcher — the scope every page renders inside. -->
    <ClientOnly>
      <UDropdownMenu v-if="selectedPath" :items="codebaseItems" :content="{ side: 'right', align: 'start' }">
        <UTooltip :text="`Codebase: ${codebaseName}`" :content="tip" :disabled="!collapsed">
          <UButton
            icon="i-lucide-folder-git-2"
            :trailing-icon="collapsed ? undefined : 'i-lucide-chevrons-up-down'"
            color="neutral"
            variant="soft"
            size="sm"
            :block="!collapsed"
            :square="collapsed"
            :aria-label="`Codebase: ${codebaseName} — switch`"
          >
            <span v-if="!collapsed" class="min-w-0 flex-1 truncate text-left">{{ codebaseName }}</span>
          </UButton>
        </UTooltip>
      </UDropdownMenu>
    </ClientOnly>

    <!-- One create button for all four things — see CreateModal. Hidden with
         no codebase: there is nothing to create into yet. -->
    <UTooltip v-if="selectedPath" text="Create" :content="tip" :disabled="!collapsed">
      <UButton icon="i-lucide-plus" size="sm" :block="!collapsed" :square="collapsed" aria-label="Create" @click="openCreate(createInto)">
        <template v-if="!collapsed">Create</template>
      </UButton>
    </UTooltip>

    <nav v-if="selectedPath" class="flex flex-col gap-3" :class="collapsed && 'items-center'" aria-label="Pages">
      <!-- One group per tier: its name above it, or — collapsed to the rail,
           where there is no room for a name — a rule between the groups. -->
      <div
        v-for="(section, i) in sections"
        :key="section.title"
        role="group"
        :aria-label="section.title"
        class="flex flex-col gap-0.5"
        :class="collapsed && ['items-center', i > 0 && 'border-t border-default pt-3']"
      >
      <h2 v-if="!collapsed" class="px-2.5 pb-0.5 text-[11px] font-semibold uppercase tracking-wider text-dimmed">{{ section.title }}</h2>
      <UTooltip v-for="l in section.links" :key="l.to" :text="l.badge ? `${l.label} · ${l.badge}` : l.label" :content="tip" :disabled="!collapsed">
        <!-- Collapsed to the rail, a badge becomes a dot on the icon. -->
        <UChip :show="collapsed && !!l.badge" :color="l.badgeColor ?? 'info'" size="md" inset :class="!collapsed && 'w-full'">
        <UButton
          :icon="l.icon"
          :to="l.to"
          size="sm"
          :block="!collapsed"
          :square="collapsed"
          class="justify-start"
          :color="isActive(l.to) ? 'primary' : 'neutral'"
          :variant="isActive(l.to) ? 'soft' : 'ghost'"
          :aria-label="l.label"
          :aria-current="isActive(l.to) ? 'page' : undefined"
        >
          <template v-if="!collapsed">
            <span class="min-w-0 flex-1 truncate text-left">{{ l.label }}</span>
            <UBadge v-if="l.badge" :color="l.badgeColor ?? 'info'" variant="subtle" size="sm">{{ l.badge }}</UBadge>
          </template>
        </UButton>
        </UChip>
      </UTooltip>
      </div>
    </nav>

    <div class="mt-auto flex flex-col gap-0.5" :class="collapsed && 'items-center'">
      <!-- Pending pull approvals (sync) — deliberately outside the codebase
           gate: a coworker's request is urgent from any page, in any scope. -->
      <SyncPullIndicator :compact="collapsed" class="mb-1" />

      <UTooltip v-for="l in footLinks" :key="l.to" :text="l.label" :content="tip" :disabled="!collapsed">
        <UButton
          :icon="l.icon"
          :to="l.to"
          size="sm"
          :block="!collapsed"
          :square="collapsed"
          class="justify-start"
          :color="isActive(l.to) ? 'primary' : 'neutral'"
          :variant="isActive(l.to) ? 'soft' : 'ghost'"
          :aria-label="l.label"
        >
          <span v-if="!collapsed" class="min-w-0 flex-1 truncate text-left">{{ l.label }}</span>
        </UButton>
      </UTooltip>

      <!-- The icon depends on the resolved color mode, which only exists on the
           client (localStorage/system pref) — rendering it during SSR guarantees a
           sun/moon hydration class mismatch. ClientOnly renders the fallback on the
           server and defers the real toggle to the client. -->
      <ClientOnly>
        <UTooltip :text="colorMode.value === 'dark' ? 'Light theme' : 'Dark theme'" :content="tip" :disabled="!collapsed">
          <UButton
            :icon="colorMode.value === 'dark' ? 'i-lucide-sun' : 'i-lucide-moon'"
            color="neutral"
            variant="ghost"
            size="sm"
            :block="!collapsed"
            :square="collapsed"
            class="justify-start"
            aria-label="Toggle theme"
            @click="toggleTheme"
          >
            <span v-if="!collapsed" class="min-w-0 flex-1 truncate text-left">{{ colorMode.value === 'dark' ? 'Light theme' : 'Dark theme' }}</span>
          </UButton>
        </UTooltip>
        <template #fallback>
          <UButton icon="i-lucide-sun" color="neutral" variant="ghost" size="sm" :block="!collapsed" :square="collapsed" class="justify-start" aria-label="Toggle theme" disabled>
            <span v-if="!collapsed" class="min-w-0 flex-1 truncate text-left">Theme</span>
          </UButton>
        </template>
      </ClientOnly>

      <!-- Client-only: the stream only exists in the browser, so the server
           has no honest value to render here. -->
      <ClientOnly>
        <UTooltip :text="collapsed ? `${live.label} — ${live.hint}` : live.hint" :content="tip">
          <span class="flex items-center gap-2 py-1.5 text-xs text-muted" :class="collapsed ? 'justify-center' : 'px-2.5'">
            <span class="size-2 shrink-0 rounded-full" :class="live.dot" />
            <span v-if="!collapsed">{{ live.label }}</span>
          </span>
        </UTooltip>
      </ClientOnly>
    </div>
  </aside>
</template>
