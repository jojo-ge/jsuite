<script setup lang="ts">
// PROTOTYPE. One question of the grill: a story, and how each answer ends it.
import { QUESTIONS } from '~/composables/useFlowProto'
const props = defineProps<{ id: string; large?: boolean; bare?: boolean }>()
const emit = defineEmits<{ answered: [] }>()
const { s, answer } = useFlowProto()
const q = computed(() => QUESTIONS.find((x) => x.id === props.id)!)
function pick(o: string) { answer(props.id, o); emit('answered') }
</script>

<template>
  <div>
    <template v-if="!bare">
      <h3 class="font-semibold text-highlighted" :class="large ? 'text-3xl leading-tight' : 'text-base'">{{ q.q }}</h3>
      <p class="text-muted" :class="large ? 'mt-4 max-w-prose text-lg' : 'mt-1 text-sm'">{{ q.story }}</p>
    </template>
    <div class="grid gap-2" :class="large ? 'mt-8 gap-3' : 'mt-3'">
      <button
        v-for="o in q.options"
        :key="o.id"
        class="rounded-md border text-left transition-colors"
        :class="[large ? 'p-5' : 'p-3', s.answers[id] === o.id ? 'border-primary bg-elevated' : 'border-default hover:border-accented hover:bg-elevated/50']"
        :aria-pressed="s.answers[id] === o.id"
        @click="pick(o.id)"
      >
        <span class="flex items-center gap-2 font-medium" :class="large ? 'text-lg' : 'text-sm'">
          <UIcon :name="s.answers[id] === o.id ? 'i-lucide-circle-check-big' : 'i-lucide-circle'" class="size-4 shrink-0" />{{ o.label }}
          <span v-if="o.rec" class="ml-auto shrink-0 text-xs font-normal text-muted">Recommended</span>
        </span>
        <span class="mt-1 block pl-6 text-muted" :class="large ? 'text-base' : 'text-sm'">{{ o.ending }}</span>
      </button>
    </div>
  </div>
</template>
