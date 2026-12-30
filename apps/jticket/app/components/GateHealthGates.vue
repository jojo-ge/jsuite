<script setup lang="ts">
// Gate health's row per gate (tests, end-to-end, lint, typecheck, guards,
// build) over the window: how often it is red, how long it takes, how many
// whole and filtered runs, the minutes it costs per ticket, the runs that
// were wasted and the failures it let through to a merge sweep. A row opens
// to its top failure causes, the sessions behind each wasted run and the
// sweeps that caught it late. The figures come apart from the issue list
// (GET /api/gate-health/figures). See ~/utils/gateFigures.ts.
import { formatDuration } from '~/utils/fleetLocks'
import { GATE_WINDOWS, WASTE_META, type GateStats, type WasteReason } from '~/utils/gateFigures'
import { GATE_LABELS } from '~/utils/gateIssues'
import type { GateHealthFigures } from '~/composables/useGateHealth'

const props = defineProps<{ figures: GateHealthFigures | null; loading: boolean; error: string }>()
const days = defineModel<number>('days', { required: true })

const dur = (ms: number | null) => (ms === null ? '—' : formatDuration(ms))
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`)
const date = (iso: string) => (iso ? new Date(iso).toLocaleString() : '')

const rows = computed(() => props.figures?.gates ?? [])
const anyRuns = computed(() => rows.value.some((g) => g.runs > 0))
const open = ref<Record<string, boolean>>({})
const REASONS = Object.keys(WASTE_META) as WasteReason[]
const redTone = (g: GateStats) => (g.redRate === null ? '' : g.redRate >= 0.5 ? 'text-error' : g.redRate >= 0.2 ? 'text-warning' : '')
</script>

<template>
  <section class="space-y-3">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="text-lg font-semibold">Gates</h2>
      <span class="text-xs text-muted">over the last</span>
      <UButton
        v-for="d in GATE_WINDOWS"
        :key="d"
        size="xs"
        :color="days === d ? 'primary' : 'neutral'"
        :variant="days === d ? 'soft' : 'ghost'"
        @click="days = d"
      >{{ d }} days</UButton>
      <UIcon v-if="loading" name="i-lucide-loader-circle" class="size-4 animate-spin text-muted" />
      <span v-if="figures" class="ml-auto text-xs text-dimmed">
        {{ figures.sessions.read }} session{{ figures.sessions.read === 1 ? '' : 's' }} read<template v-if="figures.sessions.missing">, {{ figures.sessions.missing }} with no transcript or digest left</template> · {{ figures.sweeps }} merge sweep{{ figures.sweeps === 1 ? '' : 's' }} checked the tip
      </span>
    </div>

    <p v-if="error" class="text-sm text-error">{{ error }}</p>
    <div v-else-if="!figures" class="rounded-lg border border-default px-4 py-6 text-sm text-muted">Reading the sessions' gate runs…</div>
    <div v-else-if="!anyRuns" class="rounded-lg border border-dashed border-default px-4 py-6 text-center text-sm text-muted">
      No gate run in the last {{ figures.days }} days. The figures come from the checks jTicket's sessions ran here, classified by this codebase's verification rules.
    </div>
    <div v-else class="overflow-x-auto rounded-lg border border-default">
      <table class="w-full text-sm">
        <thead class="bg-elevated/40 text-left text-xs text-muted">
          <tr>
            <th class="px-3 py-2 font-medium">Gate</th>
            <th class="px-3 py-2 text-right font-medium">Runs</th>
            <th class="px-3 py-2 text-right font-medium"><UTooltip text="Failed runs over runs that said how they went">Red</UTooltip></th>
            <th class="px-3 py-2 text-right font-medium"><UTooltip text="Median duration, over the runs a command ran on their own">Typical</UTooltip></th>
            <th class="px-3 py-2 text-right font-medium"><UTooltip text="The 90th percentile, over the same runs">Slow</UTooltip></th>
            <th class="px-3 py-2 text-right font-medium">Whole · filtered</th>
            <th class="px-3 py-2 text-right font-medium">Minutes · per ticket</th>
            <th class="px-3 py-2 text-right font-medium"><UTooltip text="A rerun after a pass with nothing edited, or a whole suite in an auto run's ticket session">Wasted</UTooltip></th>
            <th class="px-3 py-2 text-right font-medium"><UTooltip text="Merge sweeps red on this gate, of the sweeps that checked the tip">Caught late</UTooltip></th>
            <th class="px-3 py-2 font-medium">Top cause</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in rows" :key="g.gate">
            <tr
              class="cursor-pointer border-t border-default hover:bg-elevated/40"
              :class="g.runs ? '' : 'text-dimmed'"
              :aria-expanded="!!open[g.gate]"
              @click="open[g.gate] = !open[g.gate]"
            >
              <td class="px-3 py-2 font-medium">
                <UIcon :name="open[g.gate] ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="mr-1 size-3.5 align-[-2px] text-muted" />{{ GATE_LABELS[g.gate] }}
              </td>
              <td class="px-3 py-2 text-right tabular-nums">{{ g.runs }}<span v-if="g.unknown" class="text-dimmed"> ({{ g.unknown }} ?)</span></td>
              <td class="px-3 py-2 text-right tabular-nums" :class="redTone(g)">{{ pct(g.redRate) }}</td>
              <td class="px-3 py-2 text-right tabular-nums">{{ dur(g.medianMs) }}</td>
              <td class="px-3 py-2 text-right tabular-nums">{{ dur(g.p90Ms) }}</td>
              <td class="px-3 py-2 text-right tabular-nums">{{ g.whole }} · {{ g.filtered }}</td>
              <td class="px-3 py-2 text-right tabular-nums">{{ g.totalMinutes }} · {{ g.minutesPerTicket ?? '—' }}</td>
              <td class="px-3 py-2 text-right tabular-nums" :class="g.wasted.count ? 'text-warning' : ''">{{ g.wasted.count }}<span v-if="g.wasted.count" class="text-xs"> · {{ g.wasted.minutes }}m</span></td>
              <td class="px-3 py-2 text-right tabular-nums" :class="g.lateCatches.red ? 'text-warning' : ''">{{ g.lateCatches.red }}/{{ g.lateCatches.sweeps }}</td>
              <td class="max-w-56 truncate px-3 py-2 font-mono text-xs">{{ g.causes[0] ? `${g.causes[0].id} (${g.causes[0].sessions})` : '' }}</td>
            </tr>
            <tr v-if="open[g.gate]" class="border-t border-default bg-elevated/20">
              <td colspan="10" class="space-y-4 px-4 py-3 text-xs">
                <div>
                  <h3 class="mb-1 font-semibold uppercase tracking-wide text-muted">Top failure causes</h3>
                  <p v-if="!g.causes.length" class="text-muted">No cause read off a failed run — a failure whose output shape isn't one the reader knows names none.</p>
                  <table v-else class="w-full">
                    <thead class="text-left text-dimmed">
                      <tr><th class="py-1 pr-3 font-medium">Cause</th><th class="py-1 pr-3 text-right font-medium">Failures</th><th class="py-1 pr-3 text-right font-medium">Sessions</th><th class="py-1 pr-3 font-medium">Example</th><th class="py-1 font-medium">Last seen</th></tr>
                    </thead>
                    <tbody>
                      <tr v-for="c in g.causes" :key="`${c.kind}:${c.id}`" class="align-top">
                        <td class="py-1 pr-3 font-mono">{{ c.id }}<div v-if="c.files.length" class="text-dimmed">{{ c.files.join(', ') }}</div></td>
                        <td class="py-1 pr-3 text-right tabular-nums">{{ c.failures }}</td>
                        <td class="py-1 pr-3 text-right tabular-nums">{{ c.sessions }}</td>
                        <td class="max-w-md truncate py-1 pr-3 font-mono text-muted" :title="c.example">{{ c.example }}</td>
                        <td class="py-1 text-muted">{{ date(c.lastSeen) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div>
                  <h3 class="mb-1 font-semibold uppercase tracking-wide text-muted">Wasted runs</h3>
                  <p class="mb-1 text-dimmed">
                    <span v-for="r in REASONS" :key="r" class="mr-4"><UTooltip :text="WASTE_META[r].hint"><span>{{ WASTE_META[r].label }}: {{ g.wasted.byReason[r].count }} · {{ g.wasted.byReason[r].minutes }}m</span></UTooltip></span>
                    A rerun after a failure is the retry rule, never waste.
                  </p>
                  <ul v-if="g.wasted.runs.length" class="space-y-0.5">
                    <li v-for="w in g.wasted.runs" :key="w.id" class="flex flex-wrap gap-x-2">
                      <span class="text-muted">{{ date(w.at) }}</span>
                      <NuxtLink v-if="w.ticketKey" :to="`/tickets/${w.ticketKey}`" class="font-mono hover:underline">{{ w.ticketKey }}</NuxtLink>
                      <NuxtLink v-else-if="w.projectKey" :to="`/projects/${w.projectKey}`" class="font-mono hover:underline">{{ w.projectKey }}</NuxtLink>
                      <span class="text-dimmed">{{ WASTE_META[w.reason].label }}</span>
                      <span class="max-w-xl truncate font-mono text-muted">{{ w.command }}</span>
                      <span class="tabular-nums text-muted">{{ w.minutes }}m</span>
                      <span class="font-mono text-dimmed">{{ w.sessionId.slice(0, 8) }}</span>
                    </li>
                  </ul>
                </div>

                <div>
                  <h3 class="mb-1 font-semibold uppercase tracking-wide text-muted">Caught late</h3>
                  <p v-if="!g.lateCatches.items.length" class="text-muted">No merge sweep found this gate red in the window{{ g.lateCatches.sweeps ? ` (${g.lateCatches.sweeps} checked the tip)` : '' }}.</p>
                  <ul v-else class="space-y-0.5">
                    <li v-for="l in g.lateCatches.items" :key="`${l.runId}:${l.at}`" class="flex flex-wrap gap-x-2">
                      <span class="text-muted">{{ date(l.at) }}</span>
                      <NuxtLink :to="`/projects/${l.projectKey}`" class="font-mono hover:underline">{{ l.projectKey }}</NuxtLink>
                      <span>{{ l.suites.join(', ') }} red</span>
                      <template v-if="l.tickets.length">
                        <span class="text-muted">· fix tickets</span>
                        <NuxtLink v-for="t in l.tickets" :key="t" :to="`/tickets/${t}`" class="font-mono hover:underline">{{ t }}</NuxtLink>
                      </template>
                      <span v-if="l.prs.length" class="text-muted">· landed before it with no full gate: <span class="font-mono">{{ l.prs.join(', ') }}</span></span>
                    </li>
                  </ul>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>
