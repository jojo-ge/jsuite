<script setup lang="ts">
// PROTOTYPE. One planning comment and what replaces it. The new words can be edited before they go in.
import { WORDS } from '~/composables/useFlowProto'
const props = defineProps<{ id: string }>()
const { s, acceptWord, open } = useFlowProto()
const w = computed(() => WORDS.find((x) => x.id === props.id)!)
</script>

<template>
  <div class="text-sm">
    <div class="flex items-center gap-2"><span class="font-medium">{{ w.fate }}</span><button class="truncate font-mono text-xs text-muted hover:underline" @click="open(w.file, s.words[id] ? s.after[id] : w.before.trim())">{{ w.file.split('/').pop() }}</button></div>
    <p class="mt-1.5 rounded-sm bg-error/10 px-2 py-1 font-mono text-xs line-through decoration-error/60">{{ w.before.trim() }}</p>
    <UInput v-if="w.after" v-model="s.after[id]" :disabled="s.words[id]" class="mt-1 w-full font-mono" size="sm" aria-label="The new comment" />
    <p class="mt-1.5 text-muted">{{ w.why }}</p>
    <UButton class="mt-2" size="xs" :variant="s.words[id] ? 'soft' : 'outline'" color="neutral" :disabled="s.words[id]" :icon="s.words[id] ? 'i-lucide-check' : undefined" :label="s.words[id] ? 'Done' : 'Accept'" @click="acceptWord(id)" />
  </div>
</template>
