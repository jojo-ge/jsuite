<script setup lang="ts">
// Retros: the codebase's retro backlog. Every finding this codebase must fix,
// whichever codebase's retro reported it, kept once however many retros raised
// it — a retro that reports one seen before adds its project as a sighting
// instead of a new finding.
// The open ones (nobody has acted on them, or their ticket is still open)
// list first, the most-seen first. File as ticket puts one on a project you
// pick, and ticking several files them as one ticket — findings one codebase
// must fix; finishing that ticket marks it fixed, until a retro sees it again on
// code that had the fix: then it is open again, marked as come back. Change owner moves one to the
// codebase that really has to fix it. A second, folded section lists what this
// codebase's own retros reported for others. See ~/utils/retroBacklog.ts.
//
// /retros?repo=<path>&finding=RF-n opens on one finding, on the codebase that
// owns it — where a ticket's window links the findings it fixes, and the second
// section each owner.
import { RETRO_CATEGORY_META, type RetroSeverity } from '~/utils/projectDone'
import { RETRO_FINDING_STATUSES, RETRO_STATUS_META, isOpenRetroStatus, keyList, mixedOwnersProblem, type RetroFindingStatus, type RetroFindingView } from '~/utils/retroBacklog'

useHead({ title: 'Retros' })

const route = useRoute()
const { selectedPath, current, codebases, label } = useCodebase()
const { revision } = useLiveStatus()
const { loaded, error, busy, refresh, fileTicket, setDismissed, setOwner } = useRetroBacklog(() => (selectedPath.value ? { repo: selectedPath.value } : null))

onMounted(refresh)
// A retro reporting, a ticket finishing — both land in the store.
watch([revision, selectedPath], refresh)

/** 'open' = open and filed (the default); otherwise one status. */
const view = ref<'open' | RetroFindingStatus>('open')
const ready = computed(() => !!loaded.value && loaded.value.repo === selectedPath.value)
const all = computed(() => (ready.value ? loaded.value!.findings : []))
/** What this codebase's own retros reported for others — every status, whatever the chips say. */
const forOthers = computed(() => (ready.value ? (loaded.value!.reportedForOthers ?? []) : []))
const showForOthers = ref(false)
const shown = computed(() => all.value.filter((f) => (view.value === 'open' ? isOpenRetroStatus(f.status) : f.status === view.value)))
const counts = computed(() => loaded.value?.counts ?? { open: 0, filed: 0, fixed: 0, dismissed: 0 })
const chips = computed(() => [
  { value: 'open' as const, label: 'Open', n: counts.value.open + counts.value.filed },
  ...RETRO_FINDING_STATUSES.filter((s) => s !== 'open').map((s) => ({ value: s, label: RETRO_STATUS_META[s].label, n: counts.value[s] })),
])

const expanded = ref<Record<string, boolean>>({})

// ── Arriving on one finding (?repo=&finding=) ──
const target = computed(() => (typeof route.query.finding === 'string' ? route.query.finding : ''))
/** The finding arrived on, marked in its list. */
const arrivedAt = ref('')
function arrive() {
  if (!target.value) return
  const repo = route.query.repo
  if (repo && !codebases.value.length) return // opened straight on the link: not known yet which codebases there are
  if (typeof repo === 'string' && repo !== selectedPath.value && codebases.value.some((c) => c.path === repo)) {
    selectedPath.value = repo // its findings load next, and land back here
    return
  }
  if (!ready.value) return
  const key = (arrivedAt.value = target.value)
  // Once is enough: left in the URL, a live refresh would jump back to it, and
  // the same link pressed again would go nowhere.
  navigateTo({ path: '/retros' }, { replace: true })
  const f = all.value.find((x) => x.key === key)
  if (f) {
    view.value = isOpenRetroStatus(f.status) ? 'open' : f.status
    expanded.value[f.id] = true
  } else if (forOthers.value.some((x) => x.key === key)) {
    showForOthers.value = true
  } else {
    return
  }
  nextTick(() => document.getElementById(key)?.scrollIntoView({ block: 'center' }))
}
onMounted(() => watch([target, codebases, loaded], arrive, { immediate: true }))

const SEVERITY: Record<RetroSeverity, { label: string; color: 'error' | 'warning' | 'neutral' }> = {
  high: { label: 'High', color: 'error' },
  medium: { label: 'Medium', color: 'warning' },
  low: { label: 'Low', color: 'neutral' },
}

// ── Ticking findings to file as one ticket ──
// Only an open one can be ticked, in either section; one that is filed, fixed
// or dismissed meanwhile drops out on the next load, for good. Findings of different owners can be ticked
// together, and the bar then says why they can't be filed together.
const tickedKeys = ref<string[]>([])
const ticked = computed(() => [...all.value, ...forOthers.value].filter((f) => f.status === 'open' && tickedKeys.value.includes(f.key)))
function tick(f: RetroFindingView, on: boolean) {
  tickedKeys.value = on ? [...tickedKeys.value, f.key] : tickedKeys.value.filter((k) => k !== f.key)
}
const ownerName = (path: string) => {
  const c = codebases.value.find((x) => x.path === path)
  return c ? label(c) : path
}
const mixedOwners = computed(() => mixedOwnersProblem(ticked.value, ownerName))
watch(loaded, () => {
  if (ready.value) tickedKeys.value = ticked.value.map((f) => f.key)
})
watch(selectedPath, () => (tickedKeys.value = []))

const filing = ref<RetroFindingView[]>([])
const fileOpen = ref(false)
function openFile(findings: RetroFindingView[]) {
  filing.value = findings
  fileOpen.value = true
}
async function submitFile(body: { project: string; agency: 'afk' | 'hitl' }) {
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
            A retro that reports one again adds its project here instead of a new finding. File one as a ticket, or tick several and file them as one: finishing the ticket marks them fixed. One seen again on code that had the fix opens again.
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
            <li v-for="f in shown" :id="f.key" :key="f.id" class="rounded-lg border bg-elevated/30 p-4" :class="f.key === arrivedAt ? 'border-primary' : 'border-default'">
              <div class="flex flex-wrap items-center gap-2">
                <UCheckbox v-if="f.status === 'open'" :model-value="tickedKeys.includes(f.key)" :aria-label="`Tick ${f.key}`" @update:model-value="(v) => tick(f, v === true)" />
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
                <RetroBacklogStrip :finding="f" :busy="busy" movable @file="openFile([f])" @dismiss="(d) => setDismissed(f, d)" @owner="(path) => setOwner(f, path)" />
              </div>
            </li>
          </ul>

          <!-- What its own retros reported that another codebase must fix: listed on that one's page, never lost from here. -->
          <section v-if="ready" class="border-t border-default pt-4">
            <UButton
              :icon="showForOthers ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
              variant="ghost"
              color="neutral"
              size="sm"
              :aria-expanded="showForOthers"
              @click="showForOthers = !showForOthers"
            >Reported for other codebases · {{ forOthers.length }}</UButton>
            <template v-if="showForOthers">
              <p v-if="!forOthers.length" class="mt-2 px-2.5 text-sm text-muted">This codebase's retros have reported nothing for another codebase to fix.</p>
              <ul v-else class="mt-2 divide-y divide-default rounded-lg border border-default">
                <li v-for="f in forOthers" :id="f.key" :key="f.id" class="space-y-2 px-4 py-3" :class="f.key === arrivedAt ? 'bg-primary/5' : ''">
                  <div class="flex items-start gap-2">
                    <UCheckbox v-if="f.status === 'open'" class="mt-0.5" :model-value="tickedKeys.includes(f.key)" :aria-label="`Tick ${f.key}`" @update:model-value="(v) => tick(f, v === true)" />
                    <UBadge :color="SEVERITY[f.severity].color" variant="subtle" size="sm" class="shrink-0">{{ SEVERITY[f.severity].label }}</UBadge>
                    <p class="text-sm font-medium text-balance">{{ f.title }}</p>
                  </div>
                  <RetroBacklogStrip :finding="f" :busy="busy" :codebase="selectedPath" movable @file="openFile([f])" @dismiss="(d) => setDismissed(f, d)" @owner="(path) => setOwner(f, path)" />
                </li>
              </ul>
            </template>
          </section>

          <div v-if="ticked.length" class="sticky bottom-4 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-primary bg-default px-4 py-3 shadow-lg" role="region" aria-label="Ticked findings">
            <p class="text-sm"><span class="font-medium">{{ ticked.length }} ticked:</span> <span class="font-mono">{{ keyList(ticked.map((f) => f.key)) }}</span></p>
            <p v-if="mixedOwners" class="text-sm text-error">These can't be filed together: {{ mixedOwners }}.</p>
            <span class="flex-1" />
            <UButton size="sm" color="neutral" variant="ghost" @click="tickedKeys = []">Clear</UButton>
            <UButton size="sm" icon="i-lucide-ticket-plus" :disabled="!!mixedOwners || !!busy" @click="openFile(ticked)">{{ ticked.length > 1 ? 'File as one ticket' : 'File as ticket' }}</UButton>
          </div>
        </template>
      </div>
    </UContainer>

    <RetroFileModal v-model:open="fileOpen" :findings="filing" :busy="busy.startsWith('file:')" @file="submitFile" />
  </div>
</template>
