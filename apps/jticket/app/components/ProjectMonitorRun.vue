<script setup lang="ts">
// A monitor project's banner: the run it records — which monitor, how it came
// out, what the session said, how its findings stand against the run before
// (new / recurring / gone). The findings themselves are the tickets on the
// board below: records, never dispatched — each tagged with the priority the
// run triaged it as, which is what **Move to build** picks by (it files the
// findings at a level and up as work on a new build project; MonitorPromoteModal).
// While the run is out, this is where it is cancelled. See ~/utils/monitors.ts.
import type { Project, Ticket } from '~/composables/useTracker'
import { MONITOR_PRIORITIES, PRIORITY_META, RUN_STATUS_META, SEVERITY_META, findingPriority, runAgo } from '~/utils/monitors'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const { busy, cancelRun } = useMonitors()

const run = computed(() => props.project.monitorRun ?? null)
const meta = computed(() => RUN_STATUS_META[run.value?.status ?? 'cancelled'])
const findings = computed(() => props.tickets.filter((t) => t.monitorFinding))
const byPriority = computed(() =>
  MONITOR_PRIORITIES.map((p) => ({ priority: p, n: findings.value.filter((t) => findingPriority(t.monitorFinding!) === p).length })).filter((c) => c.n),
)
/** Findings of this run that Move to build already filed as work. */
const moved = computed(() => findings.value.filter((t) => t.promoted).length)
const promoteOpen = ref(false)
const fresh = computed(() => findings.value.filter((t) => t.monitorFinding!.state === 'new').length)
const recurring = computed(() => findings.value.length - fresh.value)
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const showGone = ref(false)

async function cancel() {
  if (!window.confirm(`Cancel this run of ${run.value?.monitorKey}? Its herdr tab is closed; the project stays as the record that it was started.`)) return
  await cancelRun({ project: props.project.key })
}
</script>

<template>
  <section v-if="run" class="mb-6 rounded-lg border border-default px-5 py-4">
    <div class="flex flex-wrap items-center gap-2">
      <UBadge :color="meta.color" variant="subtle" :icon="meta.icon" :ui="{ leadingIcon: run.status === 'running' ? 'animate-spin' : '' }">{{ meta.label }}</UBadge>
      <NuxtLink to="/monitors" class="text-sm font-medium hover:text-primary">
        <span class="font-mono text-xs text-muted">{{ run.monitorKey }}</span> {{ run.monitorName }}
      </NuxtLink>
      <span class="text-xs text-muted">
        started {{ when(run.startedAt) }}<template v-if="run.reportedAt"> · reported {{ runAgo(run.reportedAt) }}</template>
      </span>
      <span v-if="run.headOid" class="font-mono text-xs text-muted" title="The commit the check read">@ {{ run.headOid.slice(0, 9) }}</span>
      <UButton
        v-if="run.status === 'running'"
        size="xs"
        color="neutral"
        variant="soft"
        class="ml-auto"
        :loading="busy === `cancel:${project.key}`"
        @click="cancel"
      >
        Cancel run
      </UButton>
      <UTooltip v-else-if="run.reportedAt && findings.length" text="File the findings at a priority level and up as tickets on a new build project">
        <UButton size="xs" icon="i-lucide-hammer" color="neutral" variant="soft" class="ml-auto" @click="promoteOpen = true">Move to build</UButton>
      </UTooltip>
    </div>

    <p v-if="run.status === 'running'" class="mt-3 text-sm text-muted">
      One session is following the monitor's recipe<template v-if="run.session"> (agent <span class="font-mono text-xs">{{ run.session.agent }}</span> in herdr)</template>.
      Its findings land here when it reports.
    </p>
    <p v-else-if="run.summary" class="mt-3 max-w-3xl text-sm">{{ run.summary }}</p>
    <p v-else-if="run.status === 'cancelled'" class="mt-3 text-sm text-muted">Cancelled before it reported.</p>

    <div v-if="run.reportedAt && run.status !== 'error'" class="mt-3 flex flex-wrap items-center gap-2 text-xs">
      <span v-if="!findings.length" class="text-muted">No findings.</span>
      <UTooltip v-for="c in byPriority" :key="c.priority" :text="`${c.n} finding${c.n === 1 ? '' : 's'} the run triaged as ${c.priority} priority`">
        <UBadge :color="PRIORITY_META[c.priority].color" variant="subtle" size="sm">
          {{ c.n }} {{ PRIORITY_META[c.priority].label.toLowerCase() }}
        </UBadge>
      </UTooltip>
      <span v-if="findings.length" class="text-muted">{{ fresh }} new · {{ recurring }} recurring<template v-if="moved"> · {{ moved }} moved to a build</template></span>
      <button v-if="run.gone.length" type="button" class="flex items-center gap-1 text-primary hover:underline" @click="showGone = !showGone">
        <UIcon :name="showGone ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
        {{ run.gone.length }} gone since the run before
      </button>
      <span v-if="run.comparedTo" class="text-muted">
        · compared with <NuxtLink :to="`/projects/${run.comparedTo}`" class="text-primary hover:underline">{{ run.comparedTo }}</NuxtLink>
      </span>
      <span v-else class="text-muted">· the monitor's first report — nothing to compare with</span>
    </div>

    <ul v-if="showGone && run.gone.length" class="mt-2 space-y-1 text-sm">
      <li v-for="g in run.gone" :key="g.fingerprint" class="flex items-center gap-2 text-muted">
        <UIcon name="i-lucide-circle-check" class="size-3.5 shrink-0 text-success" />
        <UBadge :color="SEVERITY_META[g.severity].color" variant="outline" size="sm">{{ SEVERITY_META[g.severity].label.toLowerCase() }}</UBadge>
        <span class="truncate line-through decoration-muted/50">{{ g.title }}</span>
      </li>
    </ul>

    <MonitorPromoteModal v-model:open="promoteOpen" :project="project" />
  </section>
</template>
