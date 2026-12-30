<script setup lang="ts">
// The Running page's graph runs (PROJ-126): one row per graph whose run is on
// or still merging a change down — how many of its builds have shipped, the
// build it is on, and whether it stands still for you. Each build's own run
// keeps its own card below; this row is the run that starts them, and it links
// to the graph, where its buttons are. GET /api/graph-runs.
import type { GraphQuestionsNow } from '~/utils/graphQuestions'
import type { GraphRunNodeView, GraphRunSummary } from '~/utils/graphRun'

interface Row {
  graph: { id: string; key: string; title: string }
  name: string
  url: string
  on: boolean
  nodes: GraphRunNodeView[]
  summary: GraphRunSummary
  questions: GraphQuestionsNow
}

const emit = defineEmits<{ waiting: [n: number] }>()
const { selectedPath } = useCodebase()
const { revision } = useLiveStatus()
const { data, refresh } = useFetch<Row[]>('/api/graph-runs', {
  query: computed(() => (selectedPath.value ? { repo: selectedPath.value } : {})),
  default: () => [],
  server: false,
  lazy: true,
})
watch(revision, () => refresh())
const rows = computed(() => data.value ?? [])
watch(rows, (r) => emit('waiting', r.filter((x) => x.summary.needsYou).length), { immediate: true })

const nameOf = (n: GraphRunNodeView) => n.projectKey ?? n.title
/** The run stands before its first build, asking (a hold shows on that build, with its Retry). */
const asking = (r: Row) => (r.questions.held ? '' : r.questions.text)
/** The build the run is on now: the one it waits on you for, else the one running or starting. */
const current = (r: Row) => r.nodes.find((n) => n.needsYou) ?? r.nodes.find((n) => n.state === 'running' || n.state === 'starting') ?? r.nodes.find((n) => n.mergeDown) ?? null
</script>

<template>
  <section v-if="rows.length" class="mb-4" data-testid="graph-runs-running">
    <h2 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Graph runs</h2>
    <ul class="divide-y divide-default rounded-lg border border-default">
      <li v-for="r in rows" :key="r.graph.id">
        <NuxtLink :to="r.url" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 hover:bg-elevated/50">
          <UIcon :name="r.summary.needsYou ? 'i-lucide-hand' : 'i-lucide-route'" class="size-4 shrink-0" :class="r.summary.needsYou ? 'text-warning' : 'text-info'" />
          <span class="shrink-0 font-mono text-xs text-muted">{{ r.graph.key }}</span>
          <span class="min-w-0 flex-1 truncate text-sm font-medium">{{ r.name }}</span>
          <span class="shrink-0 text-xs text-muted">{{ r.summary.shipped }}/{{ r.summary.total }} builds shipped</span>
          <span v-if="asking(r)" class="w-full truncate text-xs text-warning sm:w-auto sm:max-w-md" :title="asking(r)" data-testid="graph-run-asking">{{ asking(r) }}</span>
          <span v-else-if="current(r)" class="w-full truncate text-xs sm:w-auto sm:max-w-md" :class="current(r)!.needsYou ? 'text-warning' : 'text-muted'" :title="current(r)!.why">
            {{ nameOf(current(r)!) }} — {{ current(r)!.mergeDown && !current(r)!.needsYou ? current(r)!.mergeDown : current(r)!.why }}
          </span>
          <UBadge v-if="r.summary.needsYou" color="warning" variant="subtle" size="sm" class="shrink-0">Waiting on you</UBadge>
          <UBadge v-else-if="!r.on" color="neutral" variant="subtle" size="sm" class="shrink-0">Merging down</UBadge>
        </NuxtLink>
      </li>
    </ul>
  </section>
</template>
