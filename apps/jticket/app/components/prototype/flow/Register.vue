<script setup lang="ts">
// PROTOTYPE. The codebase's contracts that this plan touches.
import { REGISTER } from '~/composables/useFlowProto'
const { s } = useFlowProto()
</script>

<template>
  <ul class="divide-y divide-default text-sm">
    <li v-for="c in REGISTER" :key="c.id" class="flex items-center gap-3 py-2.5">
      <span class="w-12 shrink-0 font-mono text-xs text-muted">{{ c.id }}</span>
      <span class="min-w-0 flex-1"><span class="block font-medium">{{ c.name }}</span><span class="block text-muted">{{ c.note }}</span></span>
      <span class="flex shrink-0 items-center gap-1 text-xs" :class="c.state === 'missing' ? 'text-warning' : 'text-muted'"><UIcon v-if="s.done.lock && c.state !== 'missing'" name="i-lucide-lock" class="size-3.5" />{{ { new: 'New', changed: 'Changed', missing: 'No contract' }[c.state] }}</span>
    </li>
  </ul>
</template>
