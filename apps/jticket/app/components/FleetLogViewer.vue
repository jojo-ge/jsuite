<script setup lang="ts">
// One environment's logs, streamed: an EventSource on GET /api/fleet/logs
// that opens with the tail and then appends lines as they are written. The
// server follows the source only while this is open, and a reconnect resumes
// from the last event id — so nothing here polls or re-fetches.
//
// The source picker is the environment's own `logs` plus `job`, the output of
// the last action run on it. Follow keeps the view pinned to the bottom until
// you scroll up; Pause closes the stream and Resume opens a fresh tail.
import { JOB_LOG_SOURCE, type FleetEnvView } from '~/utils/fleet'

const props = defineProps<{ repo: string; env: FleetEnvView; source: string }>()
const emit = defineEmits<{ 'update:source': [id: string] }>()

const MAX_LINES = 5_000
const TAILS = [200, 500, 2000, 5000]

const sources = computed(() => [...props.env.logs.map((l) => ({ id: l.id, label: l.label })), { id: JOB_LOG_SOURCE, label: 'last action' }])
const current = computed(() => (sources.value.some((s) => s.id === props.source) ? props.source : sources.value[0]!.id))

const tail = ref(500)
const lines = ref<string[]>([])
const state = ref<'connecting' | 'live' | 'paused' | 'offline'>('connecting')
const follow = ref(true)
const filter = ref('')
const box = ref<HTMLElement | null>(null)

const shown = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return q ? lines.value.filter((l) => l.toLowerCase().includes(q)) : lines.value
})
const text = computed(() => shown.value.join('\n'))

let es: EventSource | null = null
function close() {
  es?.close()
  es = null
}
function scrollDown() {
  if (!follow.value) return
  nextTick(() => {
    if (box.value) box.value.scrollTop = box.value.scrollHeight
  })
}
function connect() {
  close()
  lines.value = []
  state.value = 'connecting'
  const query = new URLSearchParams({ repo: props.repo, env: props.env.id, source: current.value, tail: String(tail.value) })
  es = new EventSource(`/api/fleet/logs?${query}`)
  es.onopen = () => {
    state.value = 'live'
  }
  es.onmessage = (e) => {
    const batch = JSON.parse(e.data) as { lines: string[]; reset: boolean }
    const next = batch.reset ? batch.lines : lines.value.concat(batch.lines)
    lines.value = next.length > MAX_LINES ? next.slice(-MAX_LINES) : next
    state.value = 'live'
    scrollDown()
  }
  es.onerror = () => {
    state.value = es?.readyState === EventSource.CLOSED ? 'offline' : 'connecting'
  }
}
function togglePause() {
  if (state.value === 'paused') return connect()
  close()
  state.value = 'paused'
}
// Scrolling up lets go of the bottom; scrolling back down takes it again.
function onScroll() {
  const el = box.value
  if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight < 24
}

onMounted(connect)
onUnmounted(close)
watch([() => props.repo, () => props.env.id, current, tail], connect)

async function copy() {
  await navigator.clipboard.writeText(text.value).catch(() => {})
}

const STATE_META = {
  connecting: { dot: 'bg-warning', label: 'connecting' },
  live: { dot: 'bg-success', label: 'live' },
  paused: { dot: 'bg-muted', label: 'paused' },
  offline: { dot: 'bg-error', label: 'offline' },
} as const
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <div class="flex flex-wrap items-center gap-1.5">
      <UButton
        v-for="s in sources"
        :key="s.id"
        size="xs"
        :color="s.id === current ? 'primary' : 'neutral'"
        :variant="s.id === current ? 'solid' : 'soft'"
        @click="emit('update:source', s.id)"
      >
        {{ s.label }}
      </UButton>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UInput v-model="filter" size="xs" icon="i-lucide-search" placeholder="Filter lines" class="w-56" />
      <USelect v-model="tail" size="xs" :items="TAILS.map((n) => ({ label: `last ${n}`, value: n }))" class="w-28" />
      <UButton size="xs" color="neutral" variant="soft" :icon="state === 'paused' ? 'i-lucide-play' : 'i-lucide-pause'" @click="togglePause">
        {{ state === 'paused' ? 'Resume' : 'Pause' }}
      </UButton>
      <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-eraser" @click="lines = []">Clear</UButton>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-copy" @click="copy">Copy</UButton>
      <span class="ml-auto flex items-center gap-1.5 text-xs text-muted">
        <span class="size-2 rounded-full" :class="STATE_META[state].dot" />
        {{ STATE_META[state].label }}
        <span v-if="!follow && state === 'live'">· scrolled up — new lines keep arriving below</span>
        <span>· {{ shown.length }} line{{ shown.length === 1 ? '' : 's' }}</span>
      </span>
    </div>

    <pre
      ref="box"
      class="h-[62vh] overflow-auto whitespace-pre rounded-lg border border-default bg-neutral-950 p-3 font-mono text-xs leading-5 text-neutral-200"
      @scroll.passive="onScroll"
    >{{ text || (state === 'connecting' ? 'Opening the stream…' : 'Nothing logged yet.') }}</pre>
  </div>
</template>
