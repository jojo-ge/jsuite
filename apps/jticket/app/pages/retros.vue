<script setup lang="ts">
// Retros: the codebase's retro backlog. Every finding this codebase must fix,
// whichever codebase's retro reported it, kept once however many retros raised
// it — a retro that reports one seen before adds its project as a sighting
// instead of a new finding.
// The open ones (nobody has acted on them, or their ticket is still open)
// list first, the most-seen first. File as ticket puts one on a project you
// pick; finishing that ticket marks it fixed. See ~/utils/retroBacklog.ts.
//
// /retros?repo=<path>&finding=RF-n opens on one finding, on the codebase that
// owns it — where a ticket's window links the findings it fixes.
import { RETRO_CATEGORY_META, type RetroSeverity } from '~/utils/projectDone'
import { RETRO_FINDING_STATUSES, RETRO_STATUS_META, isOpenRetroStatus, type RetroFindingStatus, type RetroFindingView } from '~/utils/retroBacklog'

useHead({ title: 'Retros' })

const route = useRoute()
const { selectedPath, current, codebases, label } = useCodebase()
const { revision } = useLiveStatus()
const { loaded, error, busy, refresh, fileTicket, setDismissed } = useRetroBacklog(() => (selectedPath.value ? { repo: selectedPath.value } : null))

onMounted(refresh)
// A retro reporting, a ticket finishing — both land in the store.
watch([revision, selectedPath], refresh)

/** 'open' = open and filed (the default); otherwise one status. */
const view = ref<'open' | RetroFindingStatus>('open')
const ready = computed(() => !!loaded.value && loaded.value.repo === selectedPath.value)
const all = computed(() => (ready.value ? loaded.value!.findings : []))
const shown = computed(() => all.value.filter((f) => (view.value === 'open' ? isOpenRetroStatus(f.status) : f.status === view.value)))
const counts = computed(() => loaded.value?.counts ?? { open: 0, filed: 0, fixed: 0, dismissed: 0 })
const chips = computed(() => [
  { value: 'open' as const, label: 'Open', n: counts.value.open + counts.value.filed },
  ...RETRO_FINDING_STATUSES.filter((s) => s !== 'open').map((s) => ({ value: s, label: RETRO_STATUS_META[s].label, n: counts.value[s] })),
])

const expanded = ref<Record<string, boolean>>({})

// ── Arriving on one finding (?repo=&finding=) ──
const target = computed(() => (typeof route.query.finding === 'string' ? route.query.finding : ''))
/** The finding already shown: once is enough, or a live refresh would jump back to it and a codebase picked since would be undone. */
let arrivedAt = ''
function arrive() {
  if (!target.value || target.value === arrivedAt) return
  const repo = route.query.repo
  if (typeof repo === 'string' && repo !== selectedPath.value && codebases.value.some((c) => c.path === repo)) {
    selectedPath.value = repo // its findings load next, and land back here
    return
  }
  if (!ready.value) return
  arrivedAt = target.value
  const f = all.value.find((x) => x.key === arrivedAt)
  if (!f) return
  view.value = isOpenRetroStatus(f.status) ? 'open' : f.status
  expanded.value[f.id] = true
  nextTick(() => document.getElementById(f.key)?.scrollIntoView({ block: 'center' }))
}
onMounted(() => watch([target, codebases, loaded], arrive, { immediate: true }))

const SEVERITY: Record<RetroSeverity, { label: string; color: 'error' | 'warning' | 'neutral' }> = {
  high: { label: 'High', color: 'error' },
  medium: { label: 'Medium', color: 'warning' },
  low: { label: 'Low', color: 'neutral' },
}

const filing = ref<RetroFindingView | null>(null)
const fileOpen = ref(false)
function openFile(f: RetroFindingView) {
  filing.value = f
  fileOpen.value = true
}
async function submitFile(body: { project: string; agency: 'afk' | 'hitl' }) {
  if (!filing.value) return
  if (await fileTicket(filing.value, body)) fileOpen.value = false
}
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="space-y-5">
        <div>
          <h1 class="text-2xl font-bold">Retros</h1>
          <p class="max-w-3xl text-sm text-muted">
            What retros say {{ current ? label(current) : 'this codebase' }} should change in the agents' environment, whichever codebase's retro said it. Each finding is here once, however many projects' retros raised it.
            A retro that reports one again adds its project here instead of a new finding. File one as a ticket and finishing the ticket marks it fixed.
          </p>
        </div>

        <div v-if="!selectedPath" class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">Pick a codebase first.</div>
        <template v-else>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              v-for="c in chips"
              :key="c.value"
              size="sm"
              :color="view === c.value ? 'primary' : 'neutral'"
              :variant="view === c.value ? 'soft' : 'ghost'"
              @click="view = c.value"
            >{{ c.label }} <span class="text-muted">{{ c.n }}</span></UButton>
          </div>

          <p v-if="error" class="text-sm text-error">{{ error }}</p>
          <div v-else-if="!ready" class="text-sm text-muted">Loading…</div>
          <div v-else-if="!shown.length" class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">
            <template v-if="view === 'open' && !all.length">No retro has reported a finding for this codebase yet. Marking a project done runs its retro.</template>
            <template v-else>Nothing here.</template>
          </div>

          <ul v-else class="space-y-3">
            <li v-for="f in shown" :id="f.key" :key="f.id" class="rounded-lg border bg-elevated/30 p-4" :class="f.key === target ? 'border-primary' : 'border-default'">
              <div class="flex flex-wrap items-center gap-2">
                <UBadge :color="SEVERITY[f.severity].color" variant="subtle" size="sm">{{ SEVERITY[f.severity].label }}</UBadge>
                <UTooltip :text="RETRO_CATEGORY_META[f.category].hint">
                  <UBadge color="neutral" variant="outline" size="sm" :icon="RETRO_CATEGORY_META[f.category].icon">{{ RETRO_CATEGORY_META[f.category].label }}</UBadge>
                </UTooltip>
                <UBadge v-if="f.projects > 1" color="warning" variant="solid" size="sm" icon="i-lucide-repeat">{{ f.projects }} projects</UBadge>
              </div>
              <h3 class="mt-2 font-medium text-balance">{{ f.title }}</h3>
              <div v-if="f.suggestion" class="mt-2 flex items-start gap-2 rounded-md bg-primary/5 px-3 py-2 text-sm">
                <UIcon name="i-lucide-lightbulb" class="mt-0.5 size-4 shrink-0 text-primary" />
                <p class="whitespace-pre-wrap">{{ f.suggestion }}</p>
              </div>
              <template v-if="expanded[f.id]">
                <p v-if="f.detail" class="mt-2 whitespace-pre-wrap text-sm">{{ f.detail }}</p>
                <ul class="mt-2 space-y-1 text-xs text-muted">
                  <li v-for="s in f.sightings.filter((x) => x.evidence)" :key="s.projectId" class="whitespace-pre-wrap break-words">
                    <span class="font-mono font-medium">{{ s.projectKey }}</span> — {{ s.evidence }}
                  </li>
                </ul>
                <p class="mt-2 font-mono text-[11px] text-dimmed">{{ f.fingerprint }}</p>
              </template>
              <UButton size="xs" color="neutral" variant="link" class="mt-1 px-0" :icon="expanded[f.id] ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" @click="expanded[f.id] = !expanded[f.id]">
                {{ expanded[f.id] ? 'Less' : 'Detail and evidence' }}
              </UButton>
              <div class="mt-3 border-t border-default pt-3">
                <RetroBacklogStrip :finding="f" :busy="busy" @file="openFile(f)" @dismiss="(d) => setDismissed(f, d)" />
              </div>
            </li>
          </ul>
        </template>
      </div>
    </UContainer>

    <RetroFileModal v-model:open="fileOpen" :finding="filing" :busy="!!filing && busy === `file:${filing.key}`" @file="submitFile" />
  </div>
</template>
