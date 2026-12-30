<script setup lang="ts">
// Gate health's recent runs: the last 50 gate runs, newest first — when,
// which gate, whole or filtered, the command, who ran it, how it went, how
// long, and how long it waited for and held the machine's lock. A lock run
// no session of jTicket's accounts for (a suite run by hand) is listed too,
// marked as no agent's run. Chips for gate and outcome, kept in the URL.
// The join is matchLockRuns in ~/utils/gateFigures.ts.
import { formatDuration } from '~/utils/fleetLocks'
import { GATES, GATE_LABELS } from '~/utils/gateIssues'
import type { GateHealthFigures } from '~/composables/useGateHealth'

const props = defineProps<{ figures: GateHealthFigures | null }>()

const OUTCOMES = ['passed', 'failed', 'unknown'] as const
const gate = useQueryParam('rgate', ['', ...GATES] as const, '')
const outcome = useQueryParam('routcome', ['', ...OUTCOMES] as const, '')

const runs = computed(() => props.figures?.runs ?? [])
const shown = computed(() => runs.value.filter((r) => (!gate.value || r.gate === gate.value) && (!outcome.value || r.outcome === outcome.value)))
const gatesHere = computed(() => GATES.filter((g) => runs.value.some((r) => r.gate === g)))
const dur = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : formatDuration(ms))
const time = (iso: string) => new Date(iso).toLocaleString()
const OUTCOME_TONE = { passed: 'text-success', failed: 'text-error', unknown: 'text-dimmed' } as const
const WHO = { ticket: 'ticket session', sweep: 'merge sweep', other: 'other session' } as const
</script>

<template>
  <section class="space-y-3">
    <div class="flex flex-wrap items-center gap-1.5">
      <h2 class="mr-2 text-lg font-semibold">Recent runs</h2>
      <span class="text-xs text-muted">Gate</span>
      <UButton size="xs" :color="!gate ? 'primary' : 'neutral'" :variant="!gate ? 'soft' : 'ghost'" @click="gate = ''">Any</UButton>
      <UButton v-for="g in gatesHere" :key="g" size="xs" :color="gate === g ? 'primary' : 'neutral'" :variant="gate === g ? 'soft' : 'ghost'" @click="gate = g">{{ GATE_LABELS[g] }}</UButton>
      <span class="ml-3 text-xs text-muted">Outcome</span>
      <UButton size="xs" :color="!outcome ? 'primary' : 'neutral'" :variant="!outcome ? 'soft' : 'ghost'" @click="outcome = ''">Any</UButton>
      <UButton v-for="o in OUTCOMES" :key="o" size="xs" :color="outcome === o ? 'primary' : 'neutral'" :variant="outcome === o ? 'soft' : 'ghost'" @click="outcome = o">{{ o }}</UButton>
    </div>

    <div v-if="!figures" class="text-sm text-muted">Reading the sessions' gate runs…</div>
    <div v-else-if="!shown.length" class="rounded-lg border border-dashed border-default px-4 py-6 text-center text-sm text-muted">
      {{ runs.length ? 'No run matches these chips.' : `No gate run in the last ${figures.days} days.` }}
    </div>
    <div v-else class="overflow-x-auto rounded-lg border border-default">
      <table class="w-full text-xs">
        <thead class="bg-elevated/40 text-left text-muted">
          <tr>
            <th class="px-3 py-2 font-medium">When</th>
            <th class="px-3 py-2 font-medium">Gate</th>
            <th class="px-3 py-2 font-medium">Scope</th>
            <th class="px-3 py-2 font-medium">Command</th>
            <th class="px-3 py-2 font-medium">Who</th>
            <th class="px-3 py-2 font-medium">Outcome</th>
            <th class="px-3 py-2 text-right font-medium">Took</th>
            <th class="px-3 py-2 text-right font-medium">Lock wait</th>
            <th class="px-3 py-2 text-right font-medium">Lock held</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in shown" :key="r.id" class="border-t border-default align-top" :class="r.source === 'lock' ? 'bg-elevated/20' : ''">
            <td class="whitespace-nowrap px-3 py-1.5 text-muted">{{ time(r.at) }}</td>
            <td class="px-3 py-1.5">{{ r.gate ? GATE_LABELS[r.gate] : '—' }}</td>
            <td class="px-3 py-1.5 text-muted">{{ r.scope || '—' }}</td>
            <td class="max-w-md truncate px-3 py-1.5 font-mono" :title="r.command">{{ r.command }}</td>
            <td class="whitespace-nowrap px-3 py-1.5">
              <UTooltip v-if="r.source === 'lock'" :text="r.note">
                <span class="text-warning">not an agent's run</span>
              </UTooltip>
              <template v-else>
                <span class="text-muted">{{ WHO[r.who || 'other'] }}</span>
              </template>
              <NuxtLink v-if="r.ticketKey" :to="`/tickets/${r.ticketKey}`" class="ml-1 font-mono hover:underline">{{ r.ticketKey }}</NuxtLink>
              <NuxtLink v-else-if="r.projectKey" :to="`/projects/${r.projectKey}`" class="ml-1 font-mono hover:underline">{{ r.projectKey }}</NuxtLink>
            </td>
            <td class="px-3 py-1.5" :class="OUTCOME_TONE[r.outcome]">{{ r.outcome }}<span v-if="r.outcome === 'failed' && r.failed" class="text-muted"> ({{ r.failed }})</span></td>
            <td class="px-3 py-1.5 text-right tabular-nums">
              <UTooltip v-if="r.shared && r.wallMs !== null" text="One command ran several gates, and only its whole time is known: this is an even share of it">
                <span class="text-muted">~{{ dur(r.wallMs) }}</span>
              </UTooltip>
              <template v-else>{{ dur(r.wallMs) }}</template>
            </td>
            <td class="px-3 py-1.5 text-right tabular-nums">{{ r.lock ? dur(r.lock.waitMs) : '' }}</td>
            <td class="px-3 py-1.5 text-right tabular-nums">{{ r.lock ? dur(r.lock.heldMs) : '' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
