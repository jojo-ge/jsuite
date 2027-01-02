<script setup lang="ts">
// PROTOTYPE. The one button that ends a step: it says what is left until nothing is.
import { FLOW_STEPS, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId; size?: 'sm' | 'md' | 'lg' | 'xl' }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, left, finish } = useFlowProto()
const x = computed(() => FLOW_STEPS.find((f) => f.id === props.step)!)
const todo = computed(() => left(props.step))
function press() {
  const next = finish(props.step)
  if (next !== props.step) emit('go', next)
}
</script>

<template>
  <UButton :size="size ?? 'md'" :disabled="!!todo || step === 'build'" :trailing-icon="todo || step === 'build' ? undefined : 'i-lucide-arrow-right'" :label="todo || (s.done[step] && step !== 'build' ? 'Next step' : x.verb)" @click="press" />
</template>
