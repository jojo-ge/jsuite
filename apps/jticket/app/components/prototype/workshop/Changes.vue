<script setup lang="ts">
// PROTOTYPE. What you sent and how far it is: waiting for Claude to be quiet, being done, done.
const { changes } = useWorkshop()
const LOOK = {
  queued: { says: 'Waiting', icon: 'i-lucide-clock', css: 'text-muted' },
  applying: { says: 'Being done', icon: 'i-lucide-loader-circle', css: 'animate-spin text-muted' },
  done: { says: 'Done', icon: 'i-lucide-circle-check', css: 'text-success' },
}
</script>

<template>
  <ul v-if="changes.length" class="max-h-48 space-y-1.5 overflow-y-auto text-left text-sm" aria-label="Your changes">
    <li v-for="m in changes" :key="m.id" class="flex items-start gap-2">
      <UIcon :name="LOOK[m.state ?? 'done'].icon" class="mt-0.5 size-4 shrink-0" :class="LOOK[m.state ?? 'done'].css" />
      <span class="min-w-0 flex-1 truncate"><span v-if="m.about" class="text-muted">{{ m.about }}: </span>{{ m.text || `${m.notes?.length ?? 0} notes` }}</span>
      <span class="shrink-0 text-muted">{{ LOOK[m.state ?? 'done'].says }}</span>
    </li>
  </ul>
</template>
