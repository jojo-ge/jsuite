<script setup lang="ts">
// One retro backlog finding's standing, as a strip under the finding: its
// RF key and status, the projects whose retros reported it, the ticket it was
// filed as, and File as ticket / Dismiss. Used by the Retros page and a
// project's Retro tab. See ~/utils/retroBacklog.ts.
import { RETRO_STATUS_META, type RetroFindingView } from '~/utils/retroBacklog'

const props = defineProps<{ finding: RetroFindingView; busy?: string; currentProject?: string }>()
defineEmits<{ file: []; dismiss: [dismissed: boolean] }>()

const meta = computed(() => RETRO_STATUS_META[props.finding.status])
</script>

<template>
  <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
    <UBadge :color="meta.color" variant="subtle" size="sm" :icon="meta.icon">{{ finding.key }} · {{ meta.label }}</UBadge>
    <span class="text-muted">Seen in {{ finding.projects }} project{{ finding.projects === 1 ? '' : 's' }}:</span>
    <template v-for="s in finding.sightings" :key="s.projectId">
      <span v-if="s.projectKey === currentProject" class="font-mono font-medium">{{ s.projectKey }}</span>
      <NuxtLink v-else :to="`/projects/${s.projectKey}?tab=retro`" class="font-mono text-muted hover:text-highlighted hover:underline">{{ s.projectKey }}</NuxtLink>
    </template>
    <template v-if="finding.ticketNow">
      <span class="text-muted">· filed as</span>
      <NuxtLink :to="`/tickets/${finding.ticketNow.key}`" class="font-mono hover:underline">{{ finding.ticketNow.key }}</NuxtLink>
      <span class="text-muted">on {{ finding.ticketNow.projectKey }} ({{ finding.ticketNow.status.replace('_', ' ') }})</span>
    </template>
    <span class="flex-1" />
    <template v-if="finding.status === 'open'">
      <UButton size="xs" color="primary" variant="soft" icon="i-lucide-ticket-plus" :loading="busy === `file:${finding.key}`" :disabled="!!busy" @click="$emit('file')">File as ticket</UButton>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-archive-x" :loading="busy === `dismiss:${finding.key}`" :disabled="!!busy" @click="$emit('dismiss', true)">Dismiss</UButton>
    </template>
    <UButton
      v-else-if="finding.status === 'dismissed'"
      size="xs"
      color="neutral"
      variant="ghost"
      icon="i-lucide-undo-2"
      :loading="busy === `dismiss:${finding.key}`"
      :disabled="!!busy"
      @click="$emit('dismiss', false)"
    >Restore</UButton>
  </div>
</template>
