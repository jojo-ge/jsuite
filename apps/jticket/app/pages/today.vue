<script setup lang="ts">
// Today: what's on my plate across the codebase, one screen. Waiting on me
// (HITL tickets, PRs asking for my review), what's being built (claimed
// tickets, running auto loops), my PRs' CI, and the TODO inbox that /idea and
// /bug capture into. The GitHub half loads after the page (client-only, from
// the server's cache), leaves drafts out unless asked, and settles by itself
// when the cached answer was aged; the GitHub button reads it fresh.
import type { Ticket } from '~/composables/useTracker'

useHead({ title: 'Today' })

// PR review projects' checks and runs are the Reviews board's, not Today's;
// a monitor run's findings are the Monitors page's (only a monitor in alert shows here).
const { boardProjects: scopedProjects, boardTickets: scopedTickets, todoProject, todoTickets, selectedPath } = useCodebase()
const { openEditTicket } = useTrackerModals()
// Monitors whose latest run came back in alert, or could not run — the one row of theirs Today shows.
const { monitors, refresh: refreshMonitors } = useMonitors()
const { revision } = useLiveStatus()
onMounted(refreshMonitors)
watch([revision, selectedPath], refreshMonitors)
const monitorAlerts = computed(() => monitorsNeedingAttention(monitors.value))

interface Pr { number: number; title: string; url: string; isDraft: boolean; author?: string; reviewDecision?: string; ci?: { state: string; failed: number; pending: number; total: number } }
const showDrafts = ref(false)
// The refresh button's one forced read: set for the next request only, so
// later refetches go back to the cache.
let forceNext = false
const { data: gh, status: ghStatus, refresh: refetchGh } = useFetch<{ error: string; mine: Pr[]; reviewRequested: Pr[]; fetchedAt: string; refreshing: boolean }>('/api/today/github', {
  query: computed(() => ({ repo: selectedPath.value ?? '', ...(showDrafts.value ? { drafts: 1 } : {}) })),
  immediate: !!selectedPath.value,
  lazy: true,
  server: false,
  onRequest({ options }) {
    if (!forceNext) return
    forceNext = false
    options.query = { ...options.query, force: 1 }
  },
})
// The server never fetches this, so nothing spins until the page is mounted
// (a spinner on first render would not match the server's HTML).
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const ghLoading = computed(() => mounted.value && (ghStatus.value === 'pending' || !!gh.value?.refreshing))
function refreshGh() {
  forceNext = true
  return refetchGh()
}
useRefetchWhileRefreshing(gh, () => refetchGh())

const now = ref(new Date())
let tick: ReturnType<typeof setInterval> | undefined
onMounted(() => { tick = setInterval(() => { now.value = new Date() }, 60_000) })
onUnmounted(() => { if (tick) clearInterval(tick) })
watch(gh, () => { now.value = new Date() })

const projectKey = computed(() => new Map(scopedProjects.value.map((p) => [p.id, p.key])))
// A project marked done asks for nothing: its leftover tickets stay off Today.
const doneProjectIds = computed(() => new Set(scopedProjects.value.filter((p) => p.doneAt).map((p) => p.id)))
const work = computed(() => scopedTickets.value.filter((t) => t.projectId !== todoProject.value?.id && !(t.projectId && doneProjectIds.value.has(t.projectId))))
const waiting = computed(() => work.value.filter((t) => t.labels.includes('hitl') && !isFinished(t.status) && !t.blocked))
const building = computed(() => work.value.filter((t) => t.status === 'in_progress' && !t.labels.includes('hitl')))
// A research run stays off Today, like the research project it runs on (it shows on Running).
const loops = computed(() => scopedProjects.value.filter((p) => p.auto?.enabled && p.auto.phase !== 'idle' && !p.auto.research))
const openTodos = computed(() => todoTickets.value.filter((t) => !isFinished(t.status)).length)

const CI = {
  failed: { icon: 'i-lucide-circle-x', color: 'text-error', label: 'failing' },
  pending: { icon: 'i-lucide-loader-circle', color: 'text-warning', label: 'running' },
  passed: { icon: 'i-lucide-circle-check', color: 'text-success', label: 'green' },
  none: { icon: 'i-lucide-circle-dashed', color: 'text-muted', label: 'no checks' },
} as const
const ciMeta = (pr: Pr) => CI[(pr.ci?.state ?? 'none') as keyof typeof CI]
const byCi = computed(() => {
  const order = { failed: 0, pending: 1, passed: 2, none: 3 } as Record<string, number>
  return [...(gh.value?.mine ?? [])].sort((a, b) => (order[a.ci?.state ?? 'none'] ?? 3) - (order[b.ci?.state ?? 'none'] ?? 3))
})

const label = (t: Ticket) => `${t.key}${t.projectId ? ` · ${projectKey.value.get(t.projectId) ?? ''}` : ''}`
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="mb-6 flex items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-bold">Today</h1>
          <p class="text-sm text-muted">What needs me, what's running, and what's in the inbox.</p>
        </div>
        <div v-if="selectedPath" class="flex items-center gap-3">
          <span v-if="gh?.fetchedAt" class="text-xs text-muted">{{ gh.refreshing ? 'updating…' : `updated ${fetchedAgo(gh.fetchedAt, now)}` }}</span>
          <UCheckbox v-model="showDrafts" label="drafts" class="text-sm text-muted" title="Include draft PRs" />
          <UButton icon="i-lucide-refresh-cw" variant="ghost" color="neutral" size="sm" :loading="ghLoading" title="Read GitHub now" @click="refreshGh()">GitHub</UButton>
        </div>
      </div>

      <p v-if="!selectedPath" class="text-sm text-muted">Pick a codebase in the sidebar first.</p>

      <!-- Monitors in alert — only when there is one -->
      <section v-if="selectedPath && monitorAlerts.length" class="mb-6 rounded-lg border border-error/40 bg-error/5 p-5">
        <h2 class="mb-3 flex items-center gap-2 font-semibold">
          <UIcon name="i-lucide-siren" class="size-4 text-error" /> Monitors
          <span class="text-xs font-normal text-muted">{{ monitorAlerts.length }} need a look</span>
          <NuxtLink to="/monitors" class="ml-auto text-xs font-normal text-primary hover:underline">All monitors</NuxtLink>
        </h2>
        <ul class="space-y-1.5 text-sm">
          <li v-for="m in monitorAlerts" :key="m.id">
            <NuxtLink :to="`/projects/${m.lastRun!.project}`" class="flex items-center gap-2 hover:text-primary">
              <UBadge :color="RUN_STATUS_META[m.lastRun!.status].color" variant="subtle" size="sm" :icon="RUN_STATUS_META[m.lastRun!.status].icon">
                {{ RUN_STATUS_META[m.lastRun!.status].label }}
              </UBadge>
              <span class="shrink-0 font-mono text-xs text-muted">{{ m.key }}</span>
              <span class="shrink-0 font-medium">{{ m.name }}</span>
              <span class="truncate text-muted">{{ m.lastRun!.summary || runCountsText(m.lastRun!) }}</span>
              <span class="ml-auto shrink-0 text-xs text-muted">{{ runAgo(m.lastRun!.reportedAt, now) }}</span>
            </NuxtLink>
          </li>
        </ul>
      </section>

      <div v-if="selectedPath" class="grid gap-6 lg:grid-cols-2">
        <!-- Waiting on me -->
        <section class="rounded-lg border border-default p-5">
          <h2 class="mb-3 flex items-center gap-2 font-semibold">
            <UIcon name="i-lucide-hand" class="size-4 text-warning" /> Waiting on me
            <span class="text-xs font-normal text-muted">{{ waiting.length + (gh?.reviewRequested.length ?? 0) }}</span>
          </h2>
          <ul class="space-y-1.5 text-sm">
            <li v-for="t in waiting" :key="t.id">
              <button type="button" class="flex w-full items-center gap-2 text-left hover:text-primary" @click="openEditTicket(t)">
                <TicketTypeIcon :type="t.type" size="xs" />
                <span class="shrink-0 font-mono text-xs text-muted">{{ label(t) }}</span>
                <span class="truncate">{{ t.title }}</span>
              </button>
            </li>
            <li v-for="pr in gh?.reviewRequested ?? []" :key="pr.number">
              <a :href="pr.url" target="_blank" class="flex items-center gap-2 hover:text-primary">
                <UIcon name="i-lucide-git-pull-request" class="size-4 shrink-0 text-info" />
                <span class="shrink-0 font-mono text-xs text-muted">#{{ pr.number }} · {{ pr.author }}</span>
                <span class="truncate">{{ pr.title }}</span>
                <UBadge v-if="pr.isDraft" size="sm" variant="subtle" color="neutral">draft</UBadge>
              </a>
            </li>
            <li v-if="!waiting.length && !gh?.reviewRequested.length" class="text-muted">Nothing — go build.</li>
          </ul>
        </section>

        <!-- My PRs' CI -->
        <section class="rounded-lg border border-default p-5">
          <h2 class="mb-3 flex items-center gap-2 font-semibold">
            <UIcon name="i-lucide-activity" class="size-4 text-info" /> My PRs
            <span class="text-xs font-normal text-muted">{{ gh?.mine.length ?? 0 }}</span>
          </h2>
          <p v-if="gh?.error" class="text-sm text-error">gh: {{ gh.error }}</p>
          <ul class="space-y-1.5 text-sm">
            <li v-for="pr in byCi" :key="pr.number">
              <a :href="pr.url" target="_blank" class="flex items-center gap-2 hover:text-primary">
                <UIcon :name="ciMeta(pr).icon" class="size-4 shrink-0" :class="ciMeta(pr).color" :aria-label="ciMeta(pr).label" />
                <span class="shrink-0 font-mono text-xs text-muted">#{{ pr.number }}</span>
                <span class="truncate">{{ pr.title }}</span>
                <span v-if="pr.ci?.failed" class="shrink-0 text-xs text-error">{{ pr.ci.failed }} failed</span>
                <UBadge v-if="pr.isDraft" size="sm" variant="subtle" color="neutral">draft</UBadge>
                <UBadge v-else-if="pr.reviewDecision === 'APPROVED'" size="sm" variant="subtle" color="success">approved</UBadge>
                <UBadge v-else-if="pr.reviewDecision === 'CHANGES_REQUESTED'" size="sm" variant="subtle" color="error">changes</UBadge>
              </a>
            </li>
            <li v-if="!gh && ghLoading" class="text-muted">Loading from GitHub…</li>
            <li v-else-if="!byCi.length && !gh?.error" class="text-muted">No open PRs{{ showDrafts ? '' : ' out of draft' }}.</li>
          </ul>
        </section>

        <!-- Building -->
        <section class="rounded-lg border border-default p-5">
          <h2 class="mb-3 flex items-center gap-2 font-semibold">
            <UIcon name="i-lucide-hammer" class="size-4 text-primary" /> Building
            <span class="text-xs font-normal text-muted">{{ building.length + loops.length }}</span>
          </h2>
          <ul class="space-y-1.5 text-sm">
            <li v-for="p in loops" :key="p.id">
              <NuxtLink :to="`/projects/${p.key}`" class="flex items-center gap-2 hover:text-primary">
                <UIcon name="i-lucide-repeat" class="size-4 shrink-0 text-primary" />
                <span class="shrink-0 font-mono text-xs text-muted">{{ p.key }}</span>
                <span class="truncate">{{ p.title }}</span>
                <UBadge size="sm" variant="subtle">{{ p.auto?.phase }}</UBadge>
              </NuxtLink>
            </li>
            <li v-for="t in building" :key="t.id">
              <button type="button" class="flex w-full items-center gap-2 text-left hover:text-primary" @click="openEditTicket(t)">
                <TicketTypeIcon :type="t.type" size="xs" />
                <span class="shrink-0 font-mono text-xs text-muted">{{ label(t) }}</span>
                <span class="truncate">{{ t.title }}</span>
                <span v-if="t.assignee" class="shrink-0 text-xs text-muted">{{ t.assignee }}</span>
              </button>
            </li>
            <li v-if="!building.length && !loops.length" class="text-muted">Nothing in flight.</li>
          </ul>
        </section>

        <!-- Inbox -->
        <section class="rounded-lg border border-default p-5">
          <h2 class="mb-3 flex items-center gap-2 font-semibold">
            <UIcon name="i-lucide-inbox" class="size-4 text-muted" /> Inbox
            <span class="text-xs font-normal text-muted">{{ openTodos }} · /idea and /bug land here</span>
          </h2>
          <TodoList v-if="todoProject" :project="todoProject" :tickets="todoTickets" />
          <p v-else class="text-sm text-muted">No TODO project for this codebase yet — the first /idea creates it.</p>
        </section>
      </div>
    </UContainer>
  </div>
</template>
