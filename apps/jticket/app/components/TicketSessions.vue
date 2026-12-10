<script setup lang="ts">
// A ticket's claude sessions, one row each: open in a herdr pane (Go to),
// closed by jTicket once the ticket was finished (and why), or gone — with
// Reopen, which brings one back in a new herdr tab with its transcript loaded
// (`claude --resume`). Shown in the ticket modal under the timeline.
import { agoLabel } from '~/composables/useTracker'
import type { SessionLine } from '~/composables/useSessions'
import { roleWord } from '~/utils/herdrProjection'

const props = defineProps<{ ticketKey: string; enabled: boolean }>()

const { data, refresh } = useFetch<{ sessions: SessionLine[] }>(() => `/api/sessions?ticket=${props.ticketKey}`, {
  immediate: props.enabled,
  watch: [() => props.ticketKey],
  lazy: true,
  server: false,
})
const sessions = computed(() => data.value?.sessions ?? [])

// A pane opening or closing in herdr changes every row's state.
const { herdr } = useHerdr()
watch(herdr, () => { if (props.enabled) refresh() })

const { busy, reopen, goTo } = useSessionReopen(refresh)
const now = new Date()

const STATUS: Record<string, string> = { working: 'working', blocked: 'asking you', done: 'finished', idle: 'idle', unknown: 'open' }
const dot = (status: string) => (status === 'blocked' ? 'bg-warning' : status === 'working' ? 'bg-info' : 'bg-success')
</script>

<template>
  <div v-if="enabled && sessions.length" class="rounded-lg border border-default px-3 py-2.5">
    <div class="mb-1.5 text-xs font-medium">
      <UIcon name="i-lucide-terminal" class="mr-1 inline size-3.5 align-[-2px]" />Session{{ sessions.length === 1 ? '' : 's' }}
    </div>
    <ul class="flex flex-col gap-1.5">
      <li v-for="s in sessions" :key="s.id" class="flex items-center gap-2 text-xs">
        <span class="inline-flex size-2 shrink-0 rounded-full" :class="s.live ? dot(s.live.status) : 'bg-accented'" />
        <span class="shrink-0 font-medium text-default">{{ roleWord(s.role) }}</span>
        <span v-if="s.model" class="shrink-0 text-dimmed">{{ s.model }}</span>
        <span class="shrink-0 text-muted">started {{ agoLabel(s.dispatchedAt, now) }}</span>
        <span v-if="s.live" class="truncate text-muted">· open in herdr, {{ STATUS[s.live.status] ?? s.live.status }}</span>
        <UTooltip v-else-if="s.closed" :text="`jTicket closed its pane: ${s.closed.reason}`">
          <span class="truncate text-muted">· closed by jTicket {{ agoLabel(s.closed.at, now) }}</span>
        </UTooltip>
        <span v-else class="truncate text-dimmed">· not open</span>
        <div class="ml-auto shrink-0">
          <UButton v-if="s.live" size="xs" variant="ghost" color="neutral" icon="i-lucide-arrow-up-right" @click="goTo(s)">Go to</UButton>
          <UButton v-else-if="s.canReopen" size="xs" variant="soft" icon="i-lucide-history" :loading="busy === s.id" :disabled="!!busy && busy !== s.id" @click="reopen(s)">Reopen</UButton>
          <UTooltip v-else :text="`Can't reopen: ${s.why}`">
            <span class="text-dimmed">can't reopen</span>
          </UTooltip>
        </div>
      </li>
    </ul>
  </div>
</template>
