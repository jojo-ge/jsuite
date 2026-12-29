<script setup lang="ts">
// A build whose run ended with a push while HITL tickets were open: each one,
// still to walk, with its link — the same tickets its roll-up PR lists. Shows
// nothing while a run is on (the run's own strip says what it waits for) or
// once none is open. See ~/utils/stillToWalk.ts.
import type { Project, Ticket } from '~/composables/useTracker'
import { stillToWalk } from '~/utils/stillToWalk'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const open = computed(() => stillToWalk(props.project, props.tickets))
</script>

<template>
  <section v-if="open.length" class="mb-6 rounded-lg border border-warning/50 bg-warning/5 px-4 py-3">
    <h2 class="flex items-center gap-1.5 text-sm font-semibold">
      <UIcon name="i-lucide-footprints" class="size-4 text-warning" /> Still to walk
    </h2>
    <p class="mt-0.5 text-xs text-muted">This build is pushed with {{ open.length === 1 ? 'a HITL ticket' : `${open.length} HITL tickets` }} open.</p>
    <ul class="mt-2 space-y-1 text-sm">
      <li v-for="t in open" :key="t.id">
        <NuxtLink :to="`/tickets/${t.key}`" class="flex items-baseline gap-2 hover:text-primary">
          <span class="shrink-0 font-mono text-xs text-muted">{{ t.key }}</span>
          <span class="min-w-0">{{ t.title }}</span>
        </NuxtLink>
      </li>
    </ul>
  </section>
</template>
