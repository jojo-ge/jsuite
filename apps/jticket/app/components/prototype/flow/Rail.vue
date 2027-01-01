<script setup lang="ts">
// PROTOTYPE. The eight steps, as one thin line on top.
import { FLOW_STEPS, type StepId } from '~/composables/useFlowProto'
defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s } = useFlowProto()
</script>

<template>
  <header class="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-default px-2 py-1.5 text-sm">
    <b class="mr-3 shrink-0 px-2 font-semibold">Pause a commitment</b>
    <button v-for="f in FLOW_STEPS" :key="f.id" class="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5" :class="f.id === step ? 'bg-primary text-inverted' : 'text-muted hover:bg-elevated'" @click="emit('go', f.id)"><UIcon :name="s.done[f.id] ? 'i-lucide-check' : f.icon" class="size-4" />{{ f.label }}</button>
    <slot />
  </header>
</template>
