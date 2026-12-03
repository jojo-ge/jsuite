<script setup lang="ts">
// A build whose open tickets are mostly planning — research, decision and
// Figure-out work — says so, and offers to copy them up into a new or
// existing plan or research project (CopyUpModal). It only warns: nothing
// here holds a run, a dispatch or a merge. See ~/utils/planningWork.ts.
import type { Project, Ticket } from '~/composables/useTracker'
import { planningWarning, planningWarningText } from '~/utils/planningWork'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()

const warning = computed(() => planningWarning(props.tickets))
const alreadyCopied = computed(() => warning.value.planning.length - warning.value.copyable.length)
const copyable = computed(() => {
  const keys = new Set(warning.value.copyable)
  return props.tickets.filter((t) => keys.has(t.key))
})
const open = ref(false)
</script>

<template>
  <UAlert
    v-if="warning.warn"
    class="mb-4"
    color="warning"
    variant="subtle"
    icon="i-lucide-compass"
    title="This build is mostly planning"
  >
    <template #description>
      <p>
        {{ planningWarningText(warning) }} — work for a plan or research project, not a build.
        <template v-if="alreadyCopied">
          {{ alreadyCopied }} copied up already: the plan's last step amends {{ alreadyCopied === 1 ? 'it' : 'them' }} with the decision.
        </template>
        Nothing is held: runs and dispatches go on as usual.
      </p>
      <UButton v-if="copyable.length" class="mt-2" size="xs" color="warning" variant="soft" icon="i-lucide-copy" @click="open = true">
        Copy {{ copyable.length }} into a plan or research project
      </UButton>
    </template>
  </UAlert>

  <CopyUpModal v-model:open="open" :project="project" :tickets="copyable" />
</template>
