<script setup lang="ts">
// Gate health's last monitor pass, as one line above the figures: when a
// monitor ran the suite, how many times, how the runs went, what it said.
// A clean pass closes nothing — the issues it did not see say so on their
// rows. See ~/utils/gateIssues.ts (GatePass).
import { formatDuration } from '~/utils/fleetLocks'
import type { GatePass } from '~/utils/gateIssues'

const props = defineProps<{ pass: GatePass | null }>()

const red = computed(() => props.pass?.runs.filter((r) => r.outcome === 'failed').length ?? 0)
const when = computed(() => (props.pass ? new Date(props.pass.at).toLocaleString() : ''))
</script>

<template>
  <div class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-default px-4 py-2.5 text-sm">
    <UIcon name="i-lucide-scan-eye" class="size-4 shrink-0 text-muted" />
    <span class="font-medium">Last monitor pass</span>
    <template v-if="pass">
      <span class="text-muted">{{ when }}</span>
      <NuxtLink :to="`/projects/${pass.projectKey}`" class="font-mono text-xs hover:underline">{{ pass.projectKey }}</NuxtLink>
      <span class="flex items-center gap-1" :aria-label="`${pass.runs.length} runs`">
        <UTooltip v-for="(r, i) in pass.runs" :key="i" :text="`Run ${i + 1}: ${r.outcome}${r.failed ? `, ${r.failed} failed` : ''}${r.ms ? ` in ${formatDuration(r.ms)}` : ''}${r.note ? ` — ${r.note}` : ''}`">
          <span class="inline-block size-2.5 rounded-sm" :class="r.outcome === 'passed' ? 'bg-success' : 'bg-error'" />
        </UTooltip>
      </span>
      <span class="text-xs text-muted">{{ pass.runs.length }} runs, {{ red }} red · {{ pass.sightings }} sighting{{ pass.sightings === 1 ? '' : 's' }}</span>
      <span v-if="pass.summary" class="basis-full text-xs text-muted">{{ pass.summary }}</span>
    </template>
    <span v-else class="text-xs text-muted">
      None yet. A monitor whose recipe reports here runs the suite three to five times and reads recent sessions for flakes —
      <NuxtLink to="/monitors" class="text-primary hover:underline">Monitors</NuxtLink>.
    </span>
  </div>
</template>
