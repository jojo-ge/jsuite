<script setup lang="ts">
// PROTOTYPE. You explain the path back. The check is a word match here; in the real flow an agent reads it.
defineProps<{ large?: boolean }>()
const { s, explainParts, checkExplain } = useFlowProto()
const asked = ref(false)
function check() { asked.value = true; checkExplain() }
</script>

<template>
  <div>
    <h3 class="font-semibold text-highlighted" :class="large ? 'text-3xl leading-tight' : 'text-base'">Explain it back: what happens when Maya taps Pause?</h3>
    <p class="mt-1 text-sm text-muted">Two or three sentences, in your own words.</p>
    <UTextarea v-model="s.explained" :rows="large ? 6 : 4" class="mt-3 w-full" placeholder="The sheet asks…" @update:model-value="s.explainedOk = false" />
    <ul v-if="asked || s.explainedOk" class="mt-2 space-y-1 text-sm">
      <li v-for="p in explainParts" :key="p.id" class="flex items-center gap-2" :class="p.hit ? 'text-success' : 'text-muted'"><UIcon :name="p.hit ? 'i-lucide-circle-check' : 'i-lucide-circle-help'" class="size-4" />{{ p.label }}<template v-if="!p.hit">: you left this out</template></li>
    </ul>
    <UButton class="mt-3" size="sm" :disabled="!s.explained.trim() || s.explainedOk" :icon="s.explainedOk ? 'i-lucide-check' : undefined" :label="s.explainedOk ? 'You have the whole path' : 'Check my explanation'" @click="check" />
  </div>
</template>
