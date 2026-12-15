<script setup lang="ts">
// A graph's run, above its drawing (PROJ-126). Off: one button, **Run graph**,
// whose confirmation says what the press does — each build starts when the one
// before it has shipped, and where the run will stop. On: every build as a
// chip in the order work flows (shipped, running, starting, waiting, stopped,
// held, ended without a push, a fork not started), the builds the run stands
// still on for you with their one button — **Continue** past a stop, **Retry**
// on a hold — and **Stop**, which starts nothing further and leaves the builds
// already running to finish by themselves.
//
// It reads GET /api/graphs/:key/run and drives POST …/run; the rules are
// ~/utils/graphRun.ts and nothing here advances the run — the server's tick does.
import { GRAPH_RUN_STATE_LABEL, type GraphRun, type GraphRunNodeState, type GraphRunNodeView, type GraphRunSummary } from '~/utils/graphRun'

interface RunView {
  graph: { id: string; key: string; title: string }
  on: boolean
  run: GraphRun | null
  nodes: GraphRunNodeView[]
  summary: GraphRunSummary
  plannedStops: Array<{ nodeId: string; name: string; reason: 'verify' | 'risk'; why: string }>
  blocked: string
  slotVar: string
}

const props = defineProps<{ graphKey: string }>()
const emit = defineEmits<{ changed: []; select: [nodeId: string] }>()
const toast = useToast()

const url = computed(() => `/api/graphs/${encodeURIComponent(props.graphKey)}/run`)
const { data: view, refresh } = useFetch<RunView>(url, { server: false, lazy: true })
const busy = ref('')

async function post(body: Record<string, unknown>, what: string, tag = what) {
  busy.value = tag
  try {
    view.value = await $fetch<RunView>(url.value, { method: 'POST', body })
    emit('changed')
    return true
  } catch (err: any) {
    toast.add({ title: `Couldn't ${what}`, description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error' })
    return false
  } finally {
    busy.value = ''
  }
}

// ── Start: a confirmation that says what one press does ──
const confirm = ref({ open: false, planner: 'runplan' as 'runplan' | 'loop' })
const PLANNERS = [
  { label: 'A run plan for each build', value: 'runplan', hint: 'One Fable session writes each build\'s run plan as it comes up — told nobody is there, so it asks nothing and proposes no split.' },
  { label: 'The plain loop', value: 'loop', hint: 'Each build runs the jButton\'s loop: implement the frontier, merge, review, fix, again.' },
]
const toStart = computed(() => (view.value?.nodes ?? []).filter((n) => n.state !== 'shipped'))
const first = computed(() => toStart.value.filter((n) => n.state === 'starting' || n.state === 'held'))
const plannedStops = computed(() => view.value?.plannedStops ?? [])
async function start() {
  if (await post({ planner: confirm.value.planner }, 'start the run', 'start')) confirm.value.open = false
}
const stop = () => post({ stop: true }, 'stop the run', 'stop')
const act = (n: GraphRunNodeView) => post(n.action === 'continue' ? { continue: n.nodeId } : { retry: n.nodeId }, n.action === 'continue' ? 'continue' : 'retry', n.nodeId)

/** Merge-down, asked from a build's panel on the page. */
async function mergeDown(nodeId: string, projectKey: string) {
  if (!window.confirm(`Merge ${projectKey} down? Every build below it merges ${projectKey}'s branch in locally, has the codebase's full gate run on the merged tip, and is pushed once green. Nothing is merged into the default branch.`)) return
  if (await post({ mergeDown: nodeId }, 'merge down', `md-${nodeId}`)) toast.add({ title: `Merging ${projectKey} down`, description: 'Each build below takes it in, is gated and pushed in turn.', color: 'success' })
}
defineExpose({ reload: () => refresh(), mergeDown })

const CHIP: Record<GraphRunNodeState, { icon: string; tone: string }> = {
  shipped: { icon: 'i-lucide-circle-check', tone: 'text-success' },
  running: { icon: 'i-lucide-loader-circle', tone: 'text-info' },
  starting: { icon: 'i-lucide-play', tone: 'text-info' },
  waiting: { icon: 'i-lucide-circle-dashed', tone: 'text-muted' },
  stopped: { icon: 'i-lucide-hand', tone: 'text-warning' },
  held: { icon: 'i-lucide-triangle-alert', tone: 'text-warning' },
  unshipped: { icon: 'i-lucide-cloud-off', tone: 'text-warning' },
  skipped: { icon: 'i-lucide-circle-slash', tone: 'text-muted' },
}
const nameOf = (n: GraphRunNodeView) => n.projectKey ?? n.title
const needsYou = computed(() => (view.value?.nodes ?? []).filter((n) => n.needsYou || n.state === 'skipped'))
const mergingDown = computed(() => (view.value?.nodes ?? []).filter((n) => n.mergeDown))
const lastEvent = computed(() => view.value?.run?.log.at(-1) ?? null)
const ended = computed(() => (!view.value?.on && view.value?.run?.ended ? view.value.run.ended : null))
const showLog = ref(false)
const logRows = computed(() => [...(view.value?.run?.log ?? [])].reverse().slice(0, 40))
const logName = (nodeId: string) => (nodeId ? nameOf(view.value!.nodes.find((n) => n.nodeId === nodeId) ?? ({ projectKey: null, title: 'a build' } as GraphRunNodeView)) : props.graphKey)
</script>

<template>
  <section v-if="view" class="rounded-lg border p-3" :class="view.on && needsYou.some((n) => n.needsYou) ? 'border-warning/60' : 'border-default'" data-testid="graph-run-strip">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span class="flex items-center gap-1.5 text-sm font-semibold">
        <UIcon :name="view.on ? 'i-lucide-loader-circle' : 'i-lucide-route'" class="size-4" :class="view.on ? 'animate-spin text-info' : 'text-muted'" />
        {{ view.on ? 'Graph run on' : 'Graph run' }}
      </span>
      <span class="text-xs text-muted">{{ view.summary.shipped }}/{{ view.summary.total }} builds shipped</span>
      <span v-if="view.on && view.summary.needsYou" class="flex items-center gap-1 text-xs font-medium text-warning">
        <UIcon name="i-lucide-hand" class="size-3.5" /> waiting on you
      </span>
      <span v-else-if="ended" class="text-xs text-muted">{{ ended.reason === 'complete' ? 'finished' : 'stopped' }} {{ ended.at.slice(0, 16).replace('T', ' ') }}</span>
      <div class="ml-auto flex items-center gap-2">
        <UButton v-if="view.run?.log.length" size="xs" color="neutral" variant="ghost" :icon="showLog ? 'i-lucide-chevron-up' : 'i-lucide-list'" @click="showLog = !showLog">{{ showLog ? 'Hide log' : 'Log' }}</UButton>
        <UButton v-if="view.on" size="xs" color="neutral" variant="soft" icon="i-lucide-square" :loading="busy === 'stop'" @click="stop">Stop</UButton>
        <UTooltip v-else :text="view.blocked || 'Start each build when the one before it has shipped'">
          <UButton size="xs" icon="i-lucide-play" :disabled="!!view.blocked" @click="confirm.open = true">Run graph</UButton>
        </UTooltip>
      </div>
    </div>

    <!-- Every build, in the order work flows -->
    <ul v-if="view.on || view.run" class="mt-2 flex flex-wrap gap-1.5">
      <li v-for="n in view.nodes" :key="n.nodeId">
        <button
          type="button"
          class="flex items-center gap-1 rounded-full border border-default px-2 py-0.5 text-xs hover:border-primary"
          :title="`${GRAPH_RUN_STATE_LABEL[n.state]} — ${n.why}${n.mergeDown ? ` · ${n.mergeDown}` : ''}`"
          @click="emit('select', n.nodeId)"
        >
          <UIcon :name="CHIP[n.state].icon" class="size-3.5" :class="[CHIP[n.state].tone, n.state === 'running' && 'animate-spin']" />
          <span class="font-mono">{{ nameOf(n) }}</span>
          <span class="text-muted">{{ GRAPH_RUN_STATE_LABEL[n.state].toLowerCase() }}</span>
          <UIcon v-if="n.mergeDown" name="i-lucide-git-merge" class="size-3 text-info" />
        </button>
      </li>
    </ul>

    <!-- Where the run stands still, each with its way on -->
    <ul v-if="view.on && needsYou.length" class="mt-3 space-y-1.5">
      <li v-for="n in needsYou" :key="n.nodeId" class="flex flex-wrap items-start gap-2 rounded-md bg-elevated/50 px-2.5 py-1.5 text-xs">
        <UIcon :name="CHIP[n.state].icon" class="mt-0.5 size-3.5 shrink-0" :class="CHIP[n.state].tone" />
        <div class="min-w-0 flex-1">
          <p><span class="font-mono font-medium">{{ nameOf(n) }}</span> <span class="text-muted">{{ GRAPH_RUN_STATE_LABEL[n.state].toLowerCase() }}</span></p>
          <p class="text-muted">{{ n.why }}</p>
        </div>
        <UButton v-if="n.action" size="xs" :color="n.action === 'continue' ? 'primary' : 'neutral'" :variant="n.action === 'continue' ? 'solid' : 'soft'" :loading="busy === n.nodeId" @click="act(n)">
          {{ n.action === 'continue' ? 'Continue' : n.state === 'unshipped' ? 'Run it again' : n.state === 'skipped' ? 'Start it' : 'Retry' }}
        </UButton>
        <UButton v-else-if="n.projectKey" size="xs" color="neutral" variant="soft" :to="`/projects/${n.projectKey}`">Open {{ n.projectKey }}</UButton>
      </li>
    </ul>
    <p v-if="mergingDown.length" class="mt-2 text-xs text-info">
      Merging down: <span v-for="(n, i) in mergingDown" :key="n.nodeId">{{ i ? '; ' : '' }}{{ nameOf(n) }} — {{ n.mergeDown }}</span>
    </p>
    <p v-if="view.on && lastEvent && !showLog" class="mt-2 truncate text-xs text-dimmed">
      Last: {{ logName(lastEvent.nodeId) }} {{ lastEvent.kind }}<template v-if="lastEvent.detail"> — {{ lastEvent.detail }}</template>
    </p>
    <ol v-if="showLog" class="mt-2 max-h-56 space-y-0.5 overflow-y-auto border-t border-default pt-2 text-xs">
      <li v-for="(e, i) in logRows" :key="i" class="flex gap-2">
        <span class="shrink-0 font-mono text-dimmed">{{ e.at.slice(5, 16).replace('T', ' ') }}</span>
        <span class="shrink-0 font-mono">{{ logName(e.nodeId) }}</span>
        <span class="text-muted">{{ e.kind }}<template v-if="e.detail"> — {{ e.detail }}</template></span>
      </li>
    </ol>

    <UModal v-model:open="confirm.open" :title="`Run ${graphKey}`" :ui="{ content: 'sm:max-w-xl' }">
      <template #body>
        <div class="space-y-3 text-sm">
          <p>
            Each build starts when the build before it has <strong>shipped</strong> — its own run ended with its whole-branch review, its push and its stacked PR.
            Nothing merges into the default branch, and every build keeps its own PR.
          </p>
          <ul class="list-disc space-y-1 pl-5 text-muted">
            <li><strong class="text-default">{{ toStart.length }}</strong> build{{ toStart.length === 1 ? '' : 's' }} to go<template v-if="first.length">, starting with {{ first.map(nameOf).join(', ') }}</template>.</li>
            <li v-for="s in plannedStops" :key="s.nodeId">
              It stops before <strong class="text-default">{{ s.name }}</strong> until you continue —
              {{ s.reason === 'verify' ? 'production verifies the build before it first' : 'the build before it is a high-risk step, checked first' }}<template v-if="s.why">: {{ s.why }}</template>.
            </li>
            <li v-if="!plannedStops.length">No cut in this graph is marked as a stop: the run goes from the first build to the last.</li>
            <li>It also stops when a build ends without a push, or leaves tickets open that aren't advisory.</li>
            <li v-if="view.slotVar">One slot for the whole graph (<span class="font-mono">{{ view.slotVar }}</span>): each build takes over the slot of the build before it in the same codebase; a build in another codebase takes one of its own. A fork takes another free one, and is left unstarted when none is.</li>
          </ul>
          <UFormField label="How each build's run is planned">
            <URadioGroup v-model="confirm.planner" :items="PLANNERS.map((p) => ({ label: p.label, description: p.hint, value: p.value }))" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="confirm.open = false">Cancel</UButton>
          <UButton icon="i-lucide-play" :loading="busy === 'start'" @click="start">Run graph</UButton>
        </div>
      </template>
    </UModal>
  </section>
</template>
