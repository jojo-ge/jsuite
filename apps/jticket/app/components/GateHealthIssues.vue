<script setup lang="ts">
// Gate health's issue list: every gate issue of the codebase once — a flaky
// test, a timeout, an infrastructure failure, a test a monitor found failing,
// and the derived figures over their line — the unsolved ones first, the
// most sightings in the last 14 days first. A row opens to its sightings,
// each linking the ticket or project it was seen for, and its history. Chips
// narrow it by status, gate, kind and load reading, kept in the URL. File as
// ticket and Dismiss are the operator's: nothing here files or notifies by
// itself. See ~/utils/gateIssues.ts.
import {
  GATES,
  GATE_ISSUE_STATUSES,
  GATE_LABELS,
  GATE_STATUS_META,
  KIND_META,
  LOAD_READING_META,
  RECENT_DAYS,
  gateIssueTitle,
  isUnsolved,
  sightingLoad,
  type GateIssueKind,
  type GateIssueView,
  type GateSighting,
  type LoadReading,
} from '~/utils/gateIssues'
import type { GateHealthList } from '~/composables/useGateHealth'

const props = defineProps<{ list: GateHealthList | null; error: string; busy: string }>()
const emit = defineEmits<{ file: [issue: GateIssueView]; dismiss: [issue: GateIssueView, dismissed: boolean] }>()

const STATUS_CHIPS = ['unsolved', ...GATE_ISSUE_STATUSES, 'all'] as const
const KINDS = Object.keys(KIND_META) as GateIssueKind[]
const READINGS = Object.keys(LOAD_READING_META) as LoadReading[]
const status = useQueryParam('status', STATUS_CHIPS, 'unsolved')
const gate = useQueryParam('gate', ['', ...GATES] as const, '')
const kind = useQueryParam('kind', ['', ...KINDS] as const, '')
const reading = useQueryParam('reading', ['', ...READINGS] as const, '')

const all = computed(() => props.list?.issues ?? [])
const counts = computed(() => props.list?.counts ?? { open: 0, filed: 0, fixed: 0, dismissed: 0, unsolved: 0 })
const byStatus = computed(() =>
  all.value.filter((i) => (status.value === 'all' ? true : status.value === 'unsolved' ? isUnsolved(i.status) : i.status === status.value)),
)
const shown = computed(() =>
  byStatus.value.filter(
    (i) => (!gate.value || i.gate === gate.value) && (!kind.value || i.kinds.includes(kind.value)) && (!reading.value || (i.family !== 'derived' && i.reading === reading.value)),
  ),
)
const chipCount = (s: (typeof STATUS_CHIPS)[number]) => (s === 'all' ? all.value.length : s === 'unsolved' ? counts.value.unsolved : counts.value[s])
const STATUS_LABEL: Record<(typeof STATUS_CHIPS)[number], string> = { unsolved: 'Unsolved', all: 'All', ...Object.fromEntries(GATE_ISSUE_STATUSES.map((s) => [s, GATE_STATUS_META[s].label])) } as Record<(typeof STATUS_CHIPS)[number], string>
const gatesHere = computed(() => GATES.filter((g) => byStatus.value.some((i) => i.gate === g)))
const kindsHere = computed(() => KINDS.filter((k) => byStatus.value.some((i) => i.kinds.includes(k))))

const open = ref<Record<string, boolean>>({})
const date = (iso: string) => (iso ? new Date(iso).toLocaleString() : '')
const SOURCE_LABEL: Record<GateSighting['source'], string> = { session: 'session', sweep: 'merge sweep', monitor: 'monitor', shell: 'shell' }
const loadText = (s: GateSighting) =>
  [s.load.scope ? `${s.load.scope} run` : '', s.load.lock ? `lock ${s.load.lock}` : '', s.load.agents !== null ? `${s.load.agents} agent${s.load.agents === 1 ? '' : 's'} working` : ''].filter(Boolean).join(' · ') || 'load unknown'
const LOAD_TONE = { busy: 'text-warning', quiet: 'text-success', unknown: 'text-dimmed' } as const

const loadThresholds = computed(() => props.list?.thresholds.load)
const derivedThresholds = computed(() => props.list?.thresholds.derived)
</script>

<template>
  <section class="space-y-3">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="text-lg font-semibold">Issues</h2>
      <UButton
        v-for="s in STATUS_CHIPS"
        :key="s"
        size="xs"
        :color="status === s ? 'primary' : 'neutral'"
        :variant="status === s ? 'soft' : 'ghost'"
        @click="status = s"
      >{{ STATUS_LABEL[s] }} <span class="text-muted">{{ chipCount(s) }}</span></UButton>
    </div>
    <div v-if="all.length" class="flex flex-wrap items-center gap-1.5 text-xs">
      <span class="text-muted">Gate</span>
      <UButton size="xs" :color="!gate ? 'primary' : 'neutral'" :variant="!gate ? 'soft' : 'ghost'" @click="gate = ''">Any</UButton>
      <UButton v-for="g in gatesHere" :key="g" size="xs" :color="gate === g ? 'primary' : 'neutral'" :variant="gate === g ? 'soft' : 'ghost'" @click="gate = g">{{ GATE_LABELS[g] }}</UButton>
      <span class="ml-3 text-muted">Kind</span>
      <UButton size="xs" :color="!kind ? 'primary' : 'neutral'" :variant="!kind ? 'soft' : 'ghost'" @click="kind = ''">Any</UButton>
      <UButton v-for="k in kindsHere" :key="k" size="xs" :icon="KIND_META[k].icon" :color="kind === k ? 'primary' : 'neutral'" :variant="kind === k ? 'soft' : 'ghost'" @click="kind = k">{{ KIND_META[k].label }}</UButton>
      <span class="ml-3 text-muted">Load</span>
      <UButton size="xs" :color="!reading ? 'primary' : 'neutral'" :variant="!reading ? 'soft' : 'ghost'" @click="reading = ''">Any</UButton>
      <UTooltip v-for="r in READINGS" :key="r" :text="LOAD_READING_META[r].hint">
        <UButton size="xs" :color="reading === r ? 'primary' : 'neutral'" :variant="reading === r ? 'soft' : 'ghost'" @click="reading = r">{{ LOAD_READING_META[r].label }}</UButton>
      </UTooltip>
    </div>

    <p v-if="error" class="text-sm text-error">{{ error }}</p>
    <div v-else-if="!list" class="text-sm text-muted">Loading…</div>
    <div v-else-if="!shown.length" class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">
      <template v-if="!all.length">
        Nothing reported here yet. A session that sees a test fail and then pass when its file is rerun alone reports it — <code class="font-mono">jt flake</code> — and so does a merge sweep in its report;
        the gate figures open issues of their own when one crosses its line.
      </template>
      <template v-else-if="status === 'unsolved' && !gate && !kind && !reading">No unsolved gate issue. {{ counts.fixed }} fixed, {{ counts.dismissed }} dismissed.</template>
      <template v-else>No issue matches these chips.</template>
    </div>

    <ul v-else class="space-y-2">
      <li v-for="i in shown" :key="i.id" class="rounded-lg border border-default bg-elevated/30">
        <button type="button" class="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-left" :aria-expanded="!!open[i.id]" @click="open[i.id] = !open[i.id]">
          <UIcon :name="open[i.id] ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-4 shrink-0 text-muted" />
          <span class="font-mono text-xs text-muted">{{ i.key }}</span>
          <UBadge :color="GATE_STATUS_META[i.status].color" variant="subtle" size="sm" :icon="GATE_STATUS_META[i.status].icon">{{ GATE_STATUS_META[i.status].label }}</UBadge>
          <UTooltip v-for="k in i.kinds" :key="k" :text="KIND_META[k].hint">
            <UBadge color="neutral" variant="outline" size="sm" :icon="KIND_META[k].icon">{{ KIND_META[k].label }}</UBadge>
          </UTooltip>
          <UBadge color="neutral" variant="soft" size="sm">{{ GATE_LABELS[i.gate] }}</UBadge>
          <UBadge v-if="i.cameBack" color="warning" variant="solid" size="sm" icon="i-lucide-rotate-ccw">came back</UBadge>
          <span class="min-w-0 flex-1 truncate text-sm font-medium" :title="gateIssueTitle(i)">{{ gateIssueTitle(i) }}</span>
          <template v-if="i.derived">
            <UTooltip :text="i.derived.detail">
              <span class="text-xs tabular-nums" :class="i.derived.over ? 'text-warning' : 'text-success'">{{ i.derived.figure }} <span class="text-muted">/ line {{ i.derived.threshold }}</span></span>
            </UTooltip>
          </template>
          <template v-else>
            <UTooltip :text="LOAD_READING_META[i.reading].hint">
              <span class="text-xs text-muted">{{ LOAD_READING_META[i.reading].label }}</span>
            </UTooltip>
            <span class="text-xs tabular-nums text-muted">{{ i.recent }} in {{ RECENT_DAYS }}d · {{ i.seen }} seen · {{ i.reruns }} rerun{{ i.reruns === 1 ? '' : 's' }}</span>
          </template>
          <span class="text-xs text-dimmed">{{ date(i.lastSeenAt) }}</span>
        </button>

        <div v-if="i.notSeen && isUnsolved(i.status)" class="border-t border-default px-4 py-1.5 text-xs text-muted">
          <UIcon name="i-lucide-eye-off" class="mr-1 size-3.5 align-[-2px]" />Not seen in the last monitor pass ({{ i.notSeen.runs }} runs, {{ date(i.notSeen.at) }}) — a clean pass closes nothing.
        </div>

        <div v-if="open[i.id]" class="space-y-3 border-t border-default px-4 py-3 text-xs">
          <dl class="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-0.5">
            <template v-if="i.file"><dt class="text-muted">File</dt><dd class="font-mono">{{ i.file }}</dd></template>
            <template v-if="i.test"><dt class="text-muted">Test</dt><dd class="font-mono">{{ i.test }}</dd></template>
            <template v-if="i.suite"><dt class="text-muted">Suite</dt><dd class="font-mono">{{ i.suite }}</dd></template>
            <template v-if="i.derived"><dt class="text-muted">Figure</dt><dd>{{ i.derived.detail }} — the line is {{ i.derived.threshold }}; it closes by itself once back under</dd></template>
            <dt class="text-muted">First seen</dt><dd>{{ date(i.firstSeenAt) }}</dd>
            <template v-if="i.fix"><dt class="text-muted">Fixed inline</dt><dd>{{ date(i.fix.at) }}<span v-if="i.fix.ticketKey"> by {{ i.fix.ticketKey }}</span><span v-if="i.fix.pr"> ({{ i.fix.pr }})</span></dd></template>
            <template v-if="i.tickets.length">
              <dt class="text-muted">Filed as</dt>
              <dd class="flex flex-wrap gap-x-2">
                <NuxtLink v-for="t in i.tickets" :key="t.ticketId" :to="`/tickets/${t.ticketKey}`" class="font-mono hover:underline">{{ t.ticketKey }}</NuxtLink>
                <span v-if="i.ticketNow" class="text-muted">(now {{ i.ticketNow.status.replace('_', ' ') }})</span>
              </dd>
            </template>
          </dl>

          <div v-if="i.sightings.length">
            <h3 class="mb-1 font-semibold uppercase tracking-wide text-muted">Sightings <span class="font-normal normal-case text-dimmed">— the latest {{ i.sightings.length }}<template v-if="i.seen > i.sightings.length"> of {{ i.seen }}</template></span></h3>
            <ul class="space-y-1.5">
              <li v-for="s in [...i.sightings].reverse()" :key="s.id" class="rounded border border-default/60 px-2 py-1.5">
                <div class="flex flex-wrap items-center gap-x-2">
                  <span class="text-muted">{{ date(s.at) }}</span>
                  <span>{{ KIND_META[s.kind].label.toLowerCase() }}</span>
                  <span class="text-dimmed">from a {{ SOURCE_LABEL[s.source] }}</span>
                  <NuxtLink v-if="s.ticketKey" :to="`/tickets/${s.ticketKey}`" class="font-mono hover:underline">{{ s.ticketKey }}</NuxtLink>
                  <NuxtLink v-if="s.projectKey" :to="`/projects/${s.projectKey}`" class="font-mono text-muted hover:underline">{{ s.projectKey }}</NuxtLink>
                  <NuxtLink v-if="s.monitorKey && s.monitorKey !== s.projectKey" :to="`/projects/${s.monitorKey}`" class="font-mono text-muted hover:underline">{{ s.monitorKey }}</NuxtLink>
                  <span v-if="s.reruns" class="tabular-nums">{{ s.reruns }} rerun{{ s.reruns === 1 ? '' : 's' }}</span>
                  <span :class="LOAD_TONE[sightingLoad(s.load)]">{{ loadText(s) }}</span>
                </div>
                <p v-if="s.command" class="mt-0.5 truncate font-mono text-dimmed" :title="s.command">{{ s.command }}</p>
                <pre v-if="s.error" class="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-elevated/60 p-1.5 font-mono text-[11px] text-muted">{{ s.error }}</pre>
              </li>
            </ul>
          </div>

          <div v-if="i.history.length">
            <h3 class="mb-1 font-semibold uppercase tracking-wide text-muted">History</h3>
            <ul class="space-y-0.5 text-muted">
              <li v-for="(h, n) in i.history" :key="n"><span class="text-dimmed">{{ date(h.at) }}</span> {{ h.detail || h.event }}</li>
            </ul>
          </div>
          <p class="font-mono text-[11px] text-dimmed">{{ i.fingerprint }}</p>
        </div>

        <div class="flex flex-wrap items-center gap-2 border-t border-default px-4 py-2 text-xs">
          <template v-if="i.ticketNow && i.status === 'filed'">
            <span class="text-muted">Filed as</span>
            <NuxtLink :to="`/tickets/${i.ticketNow.key}`" class="font-mono hover:underline">{{ i.ticketNow.key }}</NuxtLink>
            <span class="text-muted">on {{ i.ticketNow.projectKey }} ({{ i.ticketNow.status.replace('_', ' ') }}) — finishing it marks this fixed</span>
          </template>
          <span v-else-if="i.status === 'fixed'" class="text-muted">
            <template v-if="i.derived">Back under its line {{ date(i.derived.recoveredAt) }} — it opens again if the figure crosses it.</template>
            <template v-else-if="i.fix && (!i.ticketNow || i.fix.at >= i.lastSeenAt)">Fixed inline {{ date(i.fix.at) }}<template v-if="i.fix.ticketKey"> by {{ i.fix.ticketKey }}</template><template v-if="i.fix.pr"> ({{ i.fix.pr }})</template> — a later sighting reopens it.</template>
            <template v-else-if="i.ticketNow">Fixed by <NuxtLink :to="`/tickets/${i.ticketNow.key}`" class="font-mono hover:underline">{{ i.ticketNow.key }}</NuxtLink> — a later sighting reopens it.</template>
          </span>
          <span v-else-if="i.status === 'dismissed'" class="text-muted">Dismissed {{ date(i.dismissedAt ?? '') }} — sightings still count on it; it stays out of the number.</span>
          <span class="flex-1" />
          <template v-if="i.status === 'open'">
            <UButton size="xs" color="primary" variant="soft" icon="i-lucide-ticket-plus" :loading="busy === `file:${i.key}`" :disabled="!!busy" @click="emit('file', i)">File as ticket</UButton>
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-archive-x" :loading="busy === `dismiss:${i.key}`" :disabled="!!busy" @click="emit('dismiss', i, true)">Dismiss</UButton>
          </template>
          <UButton
            v-else-if="i.status === 'dismissed'"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-undo-2"
            :loading="busy === `dismiss:${i.key}`"
            :disabled="!!busy"
            @click="emit('dismiss', i, false)"
          >Restore</UButton>
        </div>
      </li>
    </ul>

    <details v-if="loadThresholds && derivedThresholds" class="rounded-lg border border-default px-4 py-2 text-xs text-muted">
      <summary class="cursor-pointer font-medium text-default">How issues are read</summary>
      <ul class="mt-2 list-disc space-y-1 pl-5">
        <li>
          <strong>Load reading</strong> — each sighting is stamped with the run's scope, whether the machine's lock was held or queued for, and how many agents were working.
          A sighting is busy when it was a whole run, the lock was taken, or {{ loadThresholds.busyAgents }}+ agents were working.
          With at least {{ loadThresholds.minSightings }} sightings of known load, <em>under load</em> is {{ Math.round(loadThresholds.underLoadShare * 100) }}%+ busy;
          <em>fails alone</em> is {{ loadThresholds.failsAloneMin }}+ quiet ones; anything else is <em>unclear</em>.
        </li>
        <li><strong>Never green</strong> — {{ derivedThresholds.neverGreenWholeRuns }}+ whole runs of a gate in {{ derivedThresholds.windowDays }} days, none passing.</li>
        <li><strong>Recurring cause</strong> — one lint rule or type error failing in {{ derivedThresholds.recurringCauseSessions }}+ sessions in {{ derivedThresholds.windowDays }} days.</li>
        <li><strong>Caught late</strong> — a gate red at {{ derivedThresholds.caughtLateSweeps }}+ merge sweeps in {{ derivedThresholds.windowDays }} days.</li>
        <li>Derived issues open and close by themselves as their figures cross the line, read every 10 minutes whether this page is open or not. A dismissed one stays dismissed while its figure is over.</li>
        <li>A reported issue closes when its ticket finishes, a session reports it fixed, or it is dismissed; a sighting after a fix reopens it, history kept.</li>
      </ul>
    </details>
  </section>
</template>
