<script setup lang="ts">
// The jButton's finished loops, newest first — the project page's Loops tab.
// A finished build's final review is a row of its own.
// Reads project.auto.history, which the server's loop appends to as each loop
// ends; the live loop itself is <AutoLoopPanel>'s.
import type { Project } from '~/composables/useTracker'
import { localStamp } from '~/composables/useTracker'

const props = defineProps<{ project: Project }>()

const history = computed(() => [...(props.project.auto?.history ?? [])].reverse())
</script>

<template>
  <p v-if="!history.length" class="rounded-md border border-dashed border-default px-4 py-6 text-center text-sm text-muted">
    No finished loops yet — the jButton records each one here as it ends.
  </p>
  <ul v-else class="overflow-hidden rounded-lg border border-default text-sm">
    <li
      v-for="h in history"
      :key="`${h.loop}-${h.endedAt}`"
      class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-default/60 px-4 py-2.5 last:border-0"
    >
      <UIcon :name="h.final ? 'i-lucide-shield-check' : h.plan ? 'i-lucide-list-ordered' : 'i-lucide-repeat'" class="size-4 text-muted" />
      <span class="font-medium">{{ h.final ? 'Final review' : h.plan ? `Run plan ${h.loop}` : `Loop ${h.loop}` }}</span>
      <UTooltip v-if="h.plan" :text="h.plan.map((r, i) => `${i + 1}. ${r.kind}${r.skipped ? ` (skipped: ${r.skipped})` : ''}`).join(' · ')">
        <span class="text-muted">{{ h.plan.filter((r) => !r.skipped).length }}/{{ h.plan.length }} steps ran</span>
      </UTooltip>
      <span v-if="h.final" class="text-muted">
        the whole branch against its base — {{ h.fixTickets.length }} finding{{ h.fixTickets.length === 1 ? '' : 's' }} filed
      </span>
      <span v-else class="text-muted">
        {{ h.tickets.length }} ticket{{ h.tickets.length === 1 ? '' : 's' }},
        {{ h.fixTickets.length }} fix{{ h.fixTickets.length === 1 ? '' : 'es' }}
      </span>
      <span v-if="h.forced?.length" class="text-warning">closed by the loop: {{ h.forced.join(', ') }}</span>
      <template v-if="h.plan">
        <template v-for="r in h.plan" :key="r.stepId">
          <NuxtLink v-if="r.archReviewKey" :to="reviewPath(r.archReviewKey)" class="text-primary hover:underline">architectural review</NuxtLink>
          <NuxtLink v-if="r.reviewKey" :to="reviewPath(r.reviewKey)" class="text-primary hover:underline">review</NuxtLink>
          <NuxtLink v-if="r.sliceDoc" :to="`/docs/${r.sliceDoc}`" class="font-mono text-primary hover:underline">{{ r.sliceDoc }}</NuxtLink>
        </template>
      </template>
      <template v-else>
        <NuxtLink v-if="h.archReviewKey" :to="reviewPath(h.archReviewKey)" class="text-primary hover:underline">architectural review</NuxtLink>
        <NuxtLink v-if="h.reviewKey" :to="reviewPath(h.reviewKey)" class="text-primary hover:underline">review</NuxtLink>
      </template>
      <span class="ml-auto text-xs text-dimmed">{{ localStamp(h.endedAt) }}</span>
    </li>
  </ul>
</template>
