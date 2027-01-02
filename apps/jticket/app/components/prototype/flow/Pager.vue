<script setup lang="ts">
// PROTOTYPE. Where you are in the step, and the one way on: the next thing to settle, or the end of the step.
import { itemDone, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { items, i, item, goTo, nextAt, ready } = useFlowDesk(() => props.step)
</script>

<template>
  <div v-if="step !== 'build'" class="flex items-center gap-3 text-sm">
    <div class="flex items-center">
      <button v-for="(x, k) in items" :key="x.id" class="grid size-6 place-items-center" :title="x.label" :aria-label="`${k + 1}. ${x.label}`" :aria-current="k === i" @click="goTo(k)">
        <span class="block rounded-full" :class="[k === i ? 'size-3 ring-2 ring-primary ring-offset-2 ring-offset-default' : 'size-2.5', itemDone(x) ? 'bg-primary' : 'bg-accented']" />
      </button>
    </div>
    <span class="text-muted">{{ i + 1 }} of {{ items.length }}</span>
    <PrototypeFlowFinish v-if="ready" class="ml-auto" size="lg" :step="step" @go="emit('go', $event)" />
    <UButton v-else-if="nextAt >= 0" class="ml-auto min-w-0" size="lg" :color="itemDone(item) ? 'primary' : 'neutral'" :variant="itemDone(item) ? 'solid' : 'outline'" trailing-icon="i-lucide-arrow-right" :label="itemDone(item) ? `Next: ${items[nextAt]!.label}` : 'Skip for now'" @click="goTo(nextAt)" />
  </div>
</template>
