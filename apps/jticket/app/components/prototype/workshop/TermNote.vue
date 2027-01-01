<script setup lang="ts">
// PROTOTYPE. Your note on a word or a line, and what Claude did with it.
import type { TermNote } from '~/utils/workshopTerms'
defineProps<{ notes: TermNote[]; writing: boolean; busy: boolean; label: string; long?: boolean; quiet?: boolean }>()
defineEmits<{ open: []; close: []; send: [] }>()
const text = defineModel<string>({ required: true })
</script>

<template>
  <div class="mt-3 space-y-3">
    <div v-for="n in notes" :key="n.id" class="border-l-2 border-accented pl-3 text-base">
      <p class="whitespace-pre-wrap text-muted">{{ n.text }}</p>
      <template v-if="n.state === 'done'">
        <p class="mt-1"><b class="font-medium">Claude</b> {{ n.says ?? 'I finished without an answer to this.' }}</p>
        <p v-for="c in n.changed" :key="c" class="mt-1 flex items-start gap-2 text-sm"><UIcon name="i-lucide-check" class="mt-0.5 size-4 shrink-0 text-success" /><span>{{ c }}</span></p>
      </template>
      <p v-else class="mt-1 flex items-center gap-2 text-sm text-muted" role="status"><UIcon :name="n.state === 'queued' ? 'i-lucide-clock' : 'i-lucide-loader-circle'" class="size-3.5" :class="n.state !== 'queued' && 'animate-spin'" />{{ n.state === 'queued' ? 'Waiting until Claude has finished' : 'Claude is on it' }}</p>
    </div>
    <form v-if="writing" class="space-y-2" @submit.prevent="$emit('send')">
      <UTextarea id="board-note" v-model="text" :rows="3" autoresize size="lg" class="w-full" :maxlength="2000" :aria-label="label" placeholder="What should Claude know?" @keydown.enter.exact.prevent="$emit('send')" @keydown.esc.stop="$emit('close')" />
      <div class="flex gap-2"><UButton type="submit" size="lg" label="Send note" :disabled="!text.trim()" :loading="busy" /><UButton size="lg" color="neutral" variant="ghost" label="Cancel" @click="$emit('close')" /></div>
    </form>
    <UButton v-else-if="!quiet" color="neutral" variant="ghost" :size="long ? 'lg' : 'md'" class="-ml-2.5" icon="i-lucide-message-square-plus" :label="long ? label : 'Add a note'" :aria-label="label" @click="$emit('open')" />
  </div>
</template>
