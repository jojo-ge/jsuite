<script setup lang="ts">
// A research project's outcomes, on its Overview tab: every report a Produce
// outcome session made (~/utils/researchOutcome.ts), latest first — its
// summary and what it made, each linked — and the session out, with Cancel.
import type { Project } from '~/composables/useTracker'

const props = defineProps<{ project: Project }>()
const { cancel, isBusy } = useResearchOutcome()

const running = computed(() => props.project.researchOutcomes?.running ?? null)
const records = computed(() => [...(props.project.researchOutcomes?.records ?? [])].reverse())
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
// A project opens in this tab; a document in the reader.
const internal = (url: string) => url.replace(/^https?:\/\/[^/]+/, '')
</script>

<template>
  <div class="max-w-3xl space-y-3">
    <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Outcomes</h2>
    <div v-if="running" class="flex items-center gap-2 rounded-lg border border-default bg-elevated/30 px-4 py-3 text-sm">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-primary" />
      <span class="flex-1">A session is producing the outcome — since {{ when(running.startedAt) }}.</span>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :loading="isBusy(project, 'cancel')" @click="cancel(project)">Cancel</UButton>
    </div>
    <p v-if="!records.length && !running" class="text-sm text-muted">None yet — Produce outcome, in the header, makes what the outcome instruction asks for once you confirm.</p>
    <article v-for="r in records" :key="r.id" class="space-y-2 rounded-lg border border-default px-4 py-3">
      <p class="text-xs text-muted">{{ when(r.reportedAt) }}</p>
      <p v-if="r.summary" class="whitespace-pre-wrap text-sm">{{ r.summary }}</p>
      <ul v-if="r.products.length" class="flex flex-col gap-1 text-sm">
        <li v-for="p in r.products" :key="`${p.kind}:${p.key}`" class="flex items-baseline gap-2">
          <UIcon :name="p.kind === 'project' ? 'i-lucide-folder-kanban' : 'i-lucide-file-text'" class="size-3.5 shrink-0 self-center text-muted" />
          <span class="shrink-0 font-mono text-xs text-muted">{{ p.key }}</span>
          <NuxtLink v-if="p.url" :to="internal(p.url)" class="min-w-0 truncate text-primary hover:underline">{{ p.title }}</NuxtLink>
          <span v-else class="min-w-0 truncate">{{ p.title }}</span>
        </li>
      </ul>
      <p v-else class="text-xs text-muted">It reported making nothing.</p>
    </article>
  </div>
</template>
