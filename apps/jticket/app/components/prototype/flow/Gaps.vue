<script setup lang="ts">
// PROTOTYPE. What the MVP does not do yet: the build's tickets. Before the lock they are picked; after it they are worked.
import { GAPS } from '~/composables/useFlowProto'
const { s } = useFlowProto()
</script>

<template>
  <ul class="divide-y divide-default text-sm">
    <li v-for="g in GAPS" :key="g.id" class="flex items-start gap-3 py-2.5" :class="s.done.lock && !s.gaps[g.id] && 'opacity-50'">
      <UCheckbox v-if="!s.done.lock" v-model="s.gaps[g.id]" class="mt-0.5" :aria-label="g.title" />
      <UIcon v-else :name="s.built[g.id] === 'done' ? 'i-lucide-circle-check-big' : s.built[g.id] === 'busy' ? 'i-lucide-loader-circle' : 'i-lucide-circle'" class="mt-0.5 size-4 shrink-0" :class="[s.built[g.id] === 'done' && 'text-success', s.built[g.id] === 'busy' && s.phase !== 'asking' && 'animate-spin text-info', s.built[g.id] === 'busy' && s.phase === 'asking' && 'text-warning']" />
      <span class="min-w-0 flex-1"><span class="block font-medium">{{ g.title }}</span><span class="block text-muted">{{ g.why }}</span></span>
      <span class="shrink-0 text-xs text-muted">{{ g.kind }}</span>
    </li>
  </ul>
</template>
