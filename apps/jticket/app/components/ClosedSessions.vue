<script setup lang="ts">
// The herdr panes jTicket closed in this codebase because their work was over
// (the session sweeper: a finished ticket's or job's pane, quiet for its
// grace), newest first — and Reopen, which brings a session back in a new
// herdr tab with its transcript loaded. On the Running page.
import { agoLabel } from '~/composables/useTracker'
import type { SessionLine } from '~/composables/useSessions'
import { roleWord } from '~/utils/herdrProjection'

const { selectedPath } = useCodebase()
const { data, refresh } = useFetch<{ sessions: SessionLine[] }>('/api/sessions', {
  query: computed(() => ({ closed: 1, repo: selectedPath.value ?? '', limit: 30 })),
  lazy: true,
  server: false,
})
const sessions = computed(() => data.value?.sessions ?? [])

// The sweeper closing a pane shows up as a herdr change.
const { herdr } = useHerdr()
watch(herdr, () => refresh())

const { busy, reopen } = useSessionReopen(refresh)
const now = new Date()
const SHOWN = 8
const all = ref(false)
const shown = computed(() => (all.value ? sessions.value : sessions.value.slice(0, SHOWN)))
</script>

<template>
  <section v-if="sessions.length" class="mt-8">
    <div class="mb-2 flex items-baseline gap-2">
      <h2 class="text-sm font-semibold">Closed by jTicket</h2>
      <span class="text-xs text-muted">sessions whose work was over — Reopen brings one back with its transcript</span>
    </div>
    <ul class="flex flex-col divide-y divide-default rounded-lg border border-default">
      <li v-for="s in shown" :key="s.id" class="flex items-center gap-2 px-3 py-2 text-sm">
        <UIcon name="i-lucide-terminal" class="size-4 shrink-0 text-muted" />
        <NuxtLink v-if="s.ticketKey" :to="`/tickets/${s.ticketKey}`" class="shrink-0 font-mono text-xs hover:text-primary">{{ s.ticketKey }}</NuxtLink>
        <span v-else class="shrink-0 text-xs font-medium">{{ roleWord(s.role) }}</span>
        <NuxtLink v-if="s.projectKey" :to="`/projects/${s.projectKey}`" class="shrink-0 font-mono text-xs text-muted hover:text-primary">{{ s.projectKey }}</NuxtLink>
        <span class="min-w-0 truncate text-xs text-muted">{{ s.closed?.reason }}</span>
        <span class="ml-auto shrink-0 text-xs text-dimmed">{{ s.closed ? agoLabel(s.closed.at, now) : '' }}</span>
        <UButton v-if="s.canReopen" size="xs" variant="soft" icon="i-lucide-history" :loading="busy === s.id" :disabled="!!busy && busy !== s.id" @click="reopen(s)">Reopen</UButton>
        <UTooltip v-else :text="`Can't reopen: ${s.why}`">
          <span class="shrink-0 text-xs text-dimmed">can't reopen</span>
        </UTooltip>
      </li>
    </ul>
    <UButton v-if="sessions.length > SHOWN" class="mt-1" size="xs" variant="ghost" color="neutral" @click="all = !all">
      {{ all ? 'Show fewer' : `Show all ${sessions.length}` }}
    </UButton>
  </section>
</template>
