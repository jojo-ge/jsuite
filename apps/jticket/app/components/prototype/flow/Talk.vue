<script setup lang="ts">
// PROTOTYPE. Talking to the agent of this step. The replies are canned.
import type { StepId } from '~/composables/useFlowProto'
const props = withDefaults(defineProps<{ step: StepId; hints?: boolean; thread?: boolean }>(), { hints: true, thread: true })
const { s, say } = useFlowProto()
const text = ref('')
const mine = computed(() => s.chat.filter((c) => c.step === props.step))
const HINTS: Partial<Record<StepId, string[]>> = { grill: ['Why this one?'], design: ['Make the end date bigger', 'Warmer title'], contract: ['Make it 5 days', 'Why is this one line?'], join: ['What changes on the screen?'], review: ['Why lock the row?'], rewrite: ['Who writes these?'], lock: ['What can agents still change?'], build: ['What are you doing now?'] }
function send(t = text.value) {
  if (!t.trim()) return
  say(props.step, t.trim())
  text.value = ''
}
</script>

<template>
  <div>
    <div v-if="thread !== false && mine.length" class="mb-3 max-h-64 space-y-3 overflow-y-auto text-sm">
      <div v-for="c in mine" :key="c.id" :class="c.who === 'you' ? 'ml-10 rounded-md bg-elevated px-3 py-2' : 'mr-6'">{{ c.text }}</div>
    </div>
    <form class="flex gap-2" @submit.prevent="send()">
      <UInput v-model="text" class="flex-1" placeholder="Ask, or say what to change" />
      <UButton type="submit" color="neutral" variant="outline" icon="i-lucide-arrow-up" aria-label="Send" />
    </form>
    <div v-if="hints !== false" class="mt-2 flex flex-wrap gap-1.5">
      <button v-for="h in HINTS[step]" :key="h" class="rounded-full border border-default px-2.5 py-1 text-xs text-muted hover:bg-elevated hover:text-highlighted" @click="send(h)">{{ h }}</button>
    </div>
  </div>
</template>
