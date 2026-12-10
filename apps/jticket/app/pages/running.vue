<script setup lang="ts">
// Everything running in the codebase, one card each, all in view at once:
// builds, plans and predeploys (auto mode, a job out, tickets launched by
// hand), research (a research run on, or one that ended with tickets filed
// during it), PR reviews (a review out, or the jButton fixing its findings) and
// plan reviews (a review out). Monitor runs stay on the Monitors page and the
// TODO list is never a run — projectRun/runSource in ~/utils/projectRuns.ts
// hold the rule. The ones standing still for you lead, with the way on right
// on their card. A graph's run — the one that starts its builds one after
// another — is a row above them (GraphRunsRunning), linking to the graph.
// At the foot: the claude sessions in herdr jTicket doesn't track, and the
// panes jTicket closed because their work was over, each with Reopen.
const { runs, waitingOnYou, ticketsFor, tickets } = useRuns()

// A graph's run standing still for you (a stop, a hold) counts beside the builds' own runs.
const graphsWaiting = ref(0)
const waiting = computed(() => waitingOnYou.value + graphsWaiting.value)

useHead({ title: () => (waiting.value ? `✋ Running (${waiting.value})` : 'Running') })

// The cards' "12m in this phase" — one clock for the page, to the minute.
// useState, so the client hydrates with the instant the server rendered at
// (a fresh Date.now() there would tip "33m" into "34m" and mismatch).
const now = useState('jticket-running-now', () => Date.now())
let clock: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  clock = setInterval(() => { now.value = Date.now() }, 30_000)
})
onBeforeUnmount(() => clearInterval(clock))

// 1 run = one wide card; 2 = halves; 3 or more = thirds, so three fit above the fold.
const runGrid = computed(() =>
  runs.value.length <= 1 ? 'grid-cols-1' : runs.value.length === 2 ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1 lg:grid-cols-2 xl:grid-cols-3',
)
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="mb-6 flex items-center gap-3">
        <span class="relative flex size-2.5">
          <span v-if="runs.length" class="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
          <span class="relative inline-flex size-2.5 rounded-full" :class="runs.length ? 'bg-success' : 'bg-accented'" />
        </span>
        <div>
          <h1 class="text-2xl font-bold">Running</h1>
          <p class="text-sm text-muted">
            {{ runs.length }} running<span v-if="waiting" class="font-medium text-warning"> · {{ waiting }} waiting on you</span>
          </p>
        </div>
      </div>

      <GraphRunsRunning @waiting="graphsWaiting = $event" />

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
      <div v-else class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-default py-16 text-center">
        <UIcon name="i-lucide-activity" class="size-8 text-muted" />
        <p class="font-medium">Nothing is running</p>
        <p class="text-sm text-muted">
          A project's jButton or its Run setup tab starts a run; a research project's Run research runs its tickets; a review project's Start review starts a review.
          Monitor runs show on the <NuxtLink to="/monitors" class="text-primary hover:underline">Monitors</NuxtLink> page.
        </p>
      </div>

      <HerdrUntracked />
      <ClosedSessions />
    </UContainer>
  </div>
</template>
