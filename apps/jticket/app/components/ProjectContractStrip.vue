<script setup lang="ts">
// A contract build's page says whose turn its contract is, on every tab but the contract's own.
import type { Project, Ticket } from '~/utils/tracker'
import { contractFacts, contractPhase, decidingNow, decisionsDue } from '~/utils/contractPage'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const facts = computed(() => contractFacts(props.tickets))
const phase = computed(() => contractPhase(props.project.contract, facts.value))
const says = computed(() => {
  if (props.project.doneAt || !facts.value.contract) return null
  if (phase.value === 'approve' && facts.value.approvals.length) return { text: 'The contract is written. Read it and approve it, and the work that waits for it starts.', needsYou: true, label: 'Read and approve' }
  if (!decisionsDue(props.tickets) || phase.value === 'none') return null
  const { text, needsYou } = decidingNow(props.project.contract)
  return { text: `${text[0]!.toUpperCase()}${text.slice(1)}.`, needsYou, label: 'Open the contract' }
})
</script>

<template>
  <div v-if="says" class="mb-4 flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm" :class="says.needsYou ? 'border-warning/60 bg-warning/5' : 'border-default bg-elevated/30'" role="status" data-testid="contract-strip">
    <UIcon :name="says.needsYou ? 'i-lucide-hand' : 'i-lucide-loader-circle'" class="size-5 shrink-0" :class="says.needsYou ? 'text-warning' : 'animate-spin text-info'" />
    <p class="min-w-0 flex-1">{{ says.text }}</p>
    <UButton size="sm" :color="says.needsYou ? 'primary' : 'neutral'" :variant="says.needsYou ? 'solid' : 'soft'" trailing-icon="i-lucide-arrow-right" :to="`/projects/${project.key}?tab=contract`">{{ says.label }}</UButton>
  </div>
</template>
