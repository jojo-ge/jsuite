<script setup lang="ts">
// Gate health: how the codebase's gates — tests, end-to-end, lint,
// typecheck, guards, build — are doing, and what is wrong with them.
//
//   the last monitor pass   GateHealthPass
//   a row per gate          GateHealthGates   (the window, 7/14/30 days, in the URL)
//   the issues              GateHealthIssues  (status, gate, kind, load chips in the URL)
//   the recent runs         GateHealthRuns    (gate and outcome chips in the URL)
//   the machine lock        GateHealthLock    (#locks — the Fleet page's lock line lands here)
//
// The issue list loads first, straight off the store; the figures read every
// session's transcript, so they come apart and never hold the list up. Both
// follow the store live: the list on every change, the figures a little
// later. Nothing here is pushed at anyone — the sidebar's number is the
// unsolved count, and filing a ticket is a button. See ~/utils/gateIssues.ts
// and ~/utils/gateFigures.ts.
import { DEFAULT_GATE_WINDOW, GATE_WINDOWS } from '~/utils/gateFigures'
import type { GateIssueView } from '~/utils/gateIssues'

useHead({ title: 'Gate health' })

const route = useRoute()
const { selectedPath, current, label } = useCodebase()
const codebaseName = computed(() => (current.value ? label(current.value) : 'this codebase'))
const { revision } = useLiveStatus()
const { list, listError, figures, figuresError, figuresLoading, busy, refresh, refreshFigures, fileTicket, setDismissed } = useGateHealth(selectedPath)

const WINDOW_KEYS = GATE_WINDOWS.map(String) as Array<`${(typeof GATE_WINDOWS)[number]}`>
const daysParam = useQueryParam('days', WINDOW_KEYS, String(DEFAULT_GATE_WINDOW) as `${(typeof GATE_WINDOWS)[number]}`)
const days = computed({ get: () => Number(daysParam.value), set: (d: number) => { daysParam.value = String(d) as typeof daysParam.value } })

const ready = computed(() => !!list.value && list.value.repo === selectedPath.value)

let lastFigures = 0
onMounted(async () => {
  await refresh()
  lastFigures = Date.now()
  void refreshFigures(days.value)
  // Arriving on #locks (the Fleet page's lock line): the section renders once the list is in.
  if (route.hash === '#locks') nextTick(() => document.getElementById('locks')?.scrollIntoView())
})
watch(selectedPath, async () => {
  await refresh()
  void refreshFigures(days.value)
})
watch(days, (d) => refreshFigures(d))

// A report, a ticket finishing, a derived issue moving — all land in the store.
// The list follows at once; the figures (a transcript read) at most once a minute.
watch(revision, () => {
  void refresh()
  if (Date.now() - lastFigures > 60_000) {
    lastFigures = Date.now()
    void refreshFigures(days.value)
  }
})

const filing = ref<GateIssueView | null>(null)
const fileOpen = ref(false)
function openFile(i: GateIssueView) {
  filing.value = i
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
      <div class="space-y-6">
        <div>
          <h1 class="text-2xl font-bold">Gate health</h1>
          <p class="max-w-3xl text-sm text-muted">
            How {{ codebaseName }}'s gates are running, and what is wrong with them — each flaky test, timeout or broken environment once, however often it was hit.
            Every session reruns a failing test's file alone up to three times, unless the codebase's gate does that itself: a pass on a rerun is a flake, reported here; one still failing is a real failure, fixed before the work is finished.
          </p>
        </div>

        <div v-if="!selectedPath" class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">Pick a codebase first.</div>
        <template v-else>
          <GateHealthPass :pass="ready ? list!.lastPass : null" />
          <GateHealthGates v-model:days="days" :figures="figures && figures.repo === selectedPath ? figures : null" :loading="figuresLoading" :error="figuresError" />
          <GateHealthIssues :list="ready ? list : null" :error="listError" :busy="busy" @file="openFile" @dismiss="setDismissed" />
          <GateHealthRuns :figures="figures && figures.repo === selectedPath ? figures : null" />
          <GateHealthLock />
        </template>
      </div>
    </UContainer>

    <GateIssueFileModal v-model:open="fileOpen" :issue="filing" :busy="!!filing && busy === `file:${filing.key}`" @file="submitFile" />
  </div>
</template>
