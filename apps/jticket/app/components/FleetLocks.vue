<script setup lang="ts">
// The lock view — Gate health's machine lock section (GateHealthLock.vue; the Fleet page's lock line leads there): what the codebase's verification locks are
// doing right now — who holds each, on which step, for how long, who waits —
// and, below, what the history says about how long runs take, how much they
// vary and how long they wait. The live part comes with the fleet snapshot
// (its `locks`); the history is GET /api/fleet/locks, read again whenever a
// run lets go. See ~/utils/fleetLocks.ts.
import {
  formatDuration,
  UNEVEN_SPREAD,
  type FleetLockPlace,
  type FleetLockRun,
  type FleetLockView,
  type LockCommandStats,
  type LockStats,
  type OpenLockRun,
} from '~/utils/fleetLocks'

const props = defineProps<{ repo: string; locks: FleetLockView[]; error: string }>()

interface History {
  from: string
  to: string
  open: OpenLockRun[]
  recent: FleetLockRun[]
  stats: LockStats[]
  recording: boolean
}

// ── The clock ──
const now = ref(Date.now())
let tick: ReturnType<typeof setInterval> | undefined
onMounted(() => { tick = setInterval(() => { now.value = Date.now() }, 1_000) })
onUnmounted(() => { if (tick) clearInterval(tick) })
const since = (iso: string) => formatDuration(now.value - Date.parse(iso))
const dur = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : formatDuration(ms))

// ── The history ──
const days = ref(7)
const DAY_OPTIONS = [{ label: 'Last day', value: 1 }, { label: 'Last 7 days', value: 7 }, { label: 'Last 30 days', value: 30 }, { label: 'Last 90 days', value: 90 }]
const history = ref<History | null>(null)
const loading = ref(false)
async function load() {
  if (!props.repo) return
  loading.value = true
  try {
    history.value = await $fetch<History>('/api/fleet/locks', { query: { repo: props.repo, days: days.value } })
  } catch {
    history.value = null
  } finally {
    loading.value = false
  }
}
onMounted(load)
watch(() => [props.repo, days.value], load)
// A run let go, got the lock or moved to its next step: the history has something new.
const shape = computed(() => props.locks.map((l) => `${l.id}:${l.holder?.pid ?? ''}:${l.holder?.step ?? ''}:${l.waiting.map((w) => w.pid).join(',')}`).join('|'))
let reload: ReturnType<typeof setTimeout> | undefined
watch(shape, () => {
  if (reload) clearTimeout(reload)
  // The sampler writes the run within a few seconds of seeing it end.
  reload = setTimeout(load, 6_000)
})

const statsOf = (lock: string): LockStats | null => history.value?.stats.find((s) => s.lock === lock) ?? null
const commandStats = (lock: string, command: string): LockCommandStats | null => statsOf(lock)?.commands.find((c) => c.command === command) ?? null
const openRun = (lock: string, pid: number): OpenLockRun | null => history.value?.open.find((r) => r.lock === lock && r.pid === pid) ?? null

/** The holder's steps so far — the finished ones from the sampler, the current one live. */
function holderSteps(lock: FleetLockView) {
  const h = lock.holder
  if (!h) return []
  const done = (openRun(lock.id, h.pid)?.steps ?? []).filter((s) => s.endedAt && s.name !== h.step)
  const typical = (name: string) => commandStats(lock.id, h.command)?.steps.find((s) => s.name === name)?.median ?? null
  return [
    ...done.map((s) => ({ name: s.name, ms: Date.parse(s.endedAt) - Date.parse(s.startedAt), typical: typical(s.name), current: false })),
    ...(h.step ? [{ name: h.step, ms: now.value - Date.parse(h.stepStartedAt || h.acquiredAt), typical: typical(h.step), current: true }] : []),
  ]
}

/** When the holder should let go, by its command's typical run — null when there's no history to go by. */
function expectedLeft(lock: FleetLockView): number | null {
  const h = lock.holder
  const typical = h ? commandStats(lock.id, h.command)?.held?.median : null
  if (!h || !typical) return null
  return typical - (now.value - Date.parse(h.acquiredAt))
}

/** "exp-load-b, inside main" for a sandbox; just the name for a checkout of its own. */
const placeLabel = (p: FleetLockPlace | null) => (p ? (p.rootName ? `${p.envName}, inside ${p.rootName}` : p.envName) : '')
const shortDir = (dir: string) => dir.replace(/^.*\/\.worktrees\//, '…/').replace(/^\/Users\/[^/]+/, '~')

// ── History table ──
const openCommands = ref(new Set<string>())
function toggle(key: string) {
  const next = new Set(openCommands.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  openCommands.value = next
}
const statsWithRuns = computed(() => history.value?.stats.filter((s) => s.runs) ?? [])
const showRecent = ref(false)
const recent = computed(() => (history.value?.recent ?? []).slice(0, 40))
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** One command's runs in the window, oldest first: how long each held the lock — the trend line. */
function trend(lock: string, command: string): number[] {
  return (history.value?.recent ?? []).filter((r) => r.lock === lock && r.command === command && r.heldMs !== null).map((r) => r.heldMs!).reverse()
}
function sparkPath(values: number[], w = 96, h = 20): string {
  if (values.length < 2) return ''
  const max = Math.max(...values) || 1
  return values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * w).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`).join(' ')
}
const uneven = (spread: number | null) => spread !== null && spread >= UNEVEN_SPREAD
</script>

<template>
  <div>
    <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-triangle-alert" title="The locks command could not be used" :description="error" class="mb-3" />

    <!-- Now -->
    <div class="divide-y divide-default">
      <div v-for="lock in locks" :key="lock.id" class="py-3 first:pt-0 last:pb-0">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span class="size-2.5 shrink-0 rounded-full" :class="lock.holder ? (lock.waiting.length ? 'bg-warning' : 'bg-info') : 'bg-success'" />
          <UTooltip :text="lock.about" :disabled="!lock.about">
            <span class="font-medium">{{ lock.name }}</span>
          </UTooltip>
          <span v-if="!lock.holder" class="text-xs text-muted">free</span>
          <template v-else>
            <span class="text-xs text-muted">held {{ since(lock.holder.acquiredAt) }}</span>
            <span v-if="lock.waiting.length" class="text-xs text-warning">· {{ lock.waiting.length }} waiting</span>
            <span v-if="expectedLeft(lock) !== null" class="text-xs text-muted">
              · {{ expectedLeft(lock)! > 0 ? `typically free in ~${dur(expectedLeft(lock))}` : `${dur(-expectedLeft(lock)!)} past its typical run` }}
            </span>
          </template>
        </div>

        <!-- The holder -->
        <div v-if="lock.holder" class="ml-4.5 mt-2 rounded-md bg-elevated/50 px-3 py-2 text-sm">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <UIcon name="i-lucide-play" class="size-3.5 text-info" />
            <span class="font-mono text-[13px]">{{ lock.holder.command }}</span>
            <NuxtLink v-if="lock.holder.place?.project" :to="`/projects/${lock.holder.place.project.key}`" class="text-xs text-primary hover:underline">
              {{ lock.holder.place.project.key }} · {{ lock.holder.place.project.title }}
            </NuxtLink>
            <NuxtLink v-else-if="lock.holder.place?.ticket" :to="`/tickets/${lock.holder.place.ticket.key}`" class="text-xs text-primary hover:underline">
              {{ lock.holder.place.ticket.key }} · {{ lock.holder.place.ticket.title }}
            </NuxtLink>
            <NuxtLink v-if="lock.holder.place" :to="{ query: { env: lock.holder.place.env } }" class="text-xs text-muted hover:underline">in {{ placeLabel(lock.holder.place) }}</NuxtLink>
            <span v-else-if="lock.holder.dir" class="font-mono text-[11px] text-dimmed">{{ shortDir(lock.holder.dir) }}</span>
            <span class="ml-auto text-xs text-muted">
              waited {{ dur(Date.parse(lock.holder.acquiredAt) - Date.parse(lock.holder.queuedAt)) }} · pid {{ lock.holder.pid }}
            </span>
          </div>
          <div v-if="holderSteps(lock).length" class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
            <template v-for="(s, i) in holderSteps(lock)" :key="s.name + i">
              <UIcon v-if="i" name="i-lucide-chevron-right" class="size-3 text-dimmed" />
              <UTooltip :text="s.typical ? `typically ${dur(s.typical)}` : 'no history for this step yet'">
                <span
                  class="rounded px-1.5 py-0.5"
                  :class="[
                    s.current ? 'bg-info/10 text-info' : 'bg-default text-muted',
                    s.typical && s.ms > s.typical * UNEVEN_SPREAD ? 'ring-1 ring-warning' : '',
                  ]"
                >
                  {{ s.name }} <span class="font-mono">{{ dur(s.ms) }}</span><span v-if="s.typical" class="text-dimmed"> / {{ dur(s.typical) }}</span>
                </span>
              </UTooltip>
            </template>
          </div>
        </div>

        <!-- The queue -->
        <div v-if="lock.waiting.length" class="ml-4.5 mt-2">
          <p class="mb-1 text-[11px] text-dimmed">
            {{ lock.order === 'fifo' ? 'Waiting — the first goes next' : 'Waiting, in the order they asked — the lock wakes any one of them, so this is not a promise of who goes next' }}
          </p>
          <ol class="space-y-1 text-sm">
            <li v-for="(w, i) in lock.waiting" :key="w.pid" class="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span class="w-4 text-right text-xs text-dimmed">{{ i + 1 }}.</span>
              <span class="font-mono text-[13px]">{{ w.command }}</span>
              <NuxtLink v-if="w.place?.project" :to="`/projects/${w.place.project.key}`" class="text-xs text-primary hover:underline">
                {{ w.place.project.key }} · {{ w.place.project.title }}
              </NuxtLink>
              <NuxtLink v-else-if="w.place?.ticket" :to="`/tickets/${w.place.ticket.key}`" class="text-xs text-primary hover:underline">
                {{ w.place.ticket.key }} · {{ w.place.ticket.title }}
              </NuxtLink>
              <NuxtLink v-if="w.place" :to="{ query: { env: w.place.env } }" class="text-xs text-muted hover:underline">in {{ placeLabel(w.place) }}</NuxtLink>
              <span v-else-if="w.dir" class="font-mono text-[11px] text-dimmed">{{ shortDir(w.dir) }}</span>
              <span class="ml-auto text-xs text-warning">waiting {{ since(w.queuedAt) }}</span>
            </li>
          </ol>
        </div>
      </div>
    </div>

    <!-- History -->
    <div class="mt-5 border-t border-default pt-4">
      <div class="mb-3 flex flex-wrap items-center gap-3">
        <h3 class="text-sm font-semibold">How runs have gone</h3>
        <USelect v-model="days" :items="DAY_OPTIONS" size="xs" class="w-36" />
        <UIcon v-if="loading" name="i-lucide-loader-2" class="size-3.5 animate-spin text-muted" />
        <span v-if="history && !history.recording" class="text-xs text-warning">not recording here — the history isn't growing (sandbox / JTICKET_FLEET_LOCKS=off)</span>
        <span class="ml-auto text-[11px] text-dimmed">typical = median · slow = 9 runs in 10 are faster · spread = slow ÷ typical</span>
      </div>

      <p v-if="history && !statsWithRuns.length" class="text-sm text-muted">
        No finished runs in this window yet. Every run that takes a lock from now on is kept — how long it waited, how long it held it, and each step.
      </p>

      <div v-for="s in statsWithRuns" :key="s.lock" class="mb-4 last:mb-0">
        <div class="mb-1.5 flex flex-wrap items-baseline gap-x-3 text-xs text-muted">
          <span class="text-sm font-medium text-default">{{ s.lockName }}</span>
          <span>{{ s.runs }} run{{ s.runs === 1 ? '' : 's' }}</span>
          <span>held {{ Math.round(s.busy * 100) }}% of the time</span>
          <span v-if="s.wait">typical wait {{ dur(s.wait.median) }} · longest {{ dur(s.wait.max) }}</span>
          <span v-if="s.leftQueue" class="text-warning">{{ s.leftQueue }} gave up waiting</span>
        </div>
        <div class="overflow-x-auto rounded-lg border border-default">
          <table class="w-full text-sm">
            <thead class="bg-elevated/50 text-left text-[11px] uppercase tracking-wide text-muted">
              <tr>
                <th class="px-3 py-1.5 font-medium">Command</th>
                <th class="px-3 py-1.5 text-right font-medium">Runs</th>
                <th class="px-3 py-1.5 text-right font-medium">Typical</th>
                <th class="px-3 py-1.5 text-right font-medium">Slow</th>
                <th class="px-3 py-1.5 text-right font-medium">Spread</th>
                <th class="px-3 py-1.5 text-right font-medium">Fastest – slowest</th>
                <th class="px-3 py-1.5 text-right font-medium">Typical wait</th>
                <th class="px-3 py-1.5 font-medium">Trend</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <template v-for="c in s.commands" :key="c.command">
                <tr class="hover:bg-elevated/30" :class="c.steps.length ? 'cursor-pointer' : ''" @click="c.steps.length && toggle(`${s.lock}\n${c.command}`)">
                  <td class="px-3 py-1.5">
                    <span class="flex items-center gap-1.5">
                      <UIcon v-if="c.steps.length" :name="openCommands.has(`${s.lock}\n${c.command}`) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5 text-muted" />
                      <span class="font-mono text-[13px]">{{ c.command }}</span>
                    </span>
                  </td>
                  <td class="px-3 py-1.5 text-right tabular-nums">{{ c.runs }}</td>
                  <td class="px-3 py-1.5 text-right font-mono tabular-nums">{{ dur(c.held?.median) }}</td>
                  <td class="px-3 py-1.5 text-right font-mono tabular-nums">{{ dur(c.held?.p90) }}</td>
                  <td class="px-3 py-1.5 text-right tabular-nums" :class="uneven(c.spread) ? 'text-warning' : 'text-muted'">
                    {{ c.spread === null ? '—' : `×${c.spread.toFixed(1)}` }}
                  </td>
                  <td class="px-3 py-1.5 text-right font-mono text-xs tabular-nums text-muted">{{ c.held ? `${dur(c.held.min)} – ${dur(c.held.max)}` : '—' }}</td>
                  <td class="px-3 py-1.5 text-right font-mono tabular-nums">{{ dur(c.wait?.median) }}</td>
                  <td class="px-3 py-1.5">
                    <svg v-if="sparkPath(trend(s.lock, c.command))" width="96" height="20" class="text-primary">
                      <path :d="sparkPath(trend(s.lock, c.command))" fill="none" stroke="currentColor" stroke-width="1.5" />
                    </svg>
                  </td>
                </tr>
                <tr v-for="st in openCommands.has(`${s.lock}\n${c.command}`) ? c.steps : []" :key="`${c.command}:${st.name}`" class="bg-elevated/20 text-muted">
                  <td class="py-1 pl-9 pr-3 font-mono text-xs">{{ st.name }}</td>
                  <td class="px-3 py-1 text-right text-xs tabular-nums">{{ st.count }}</td>
                  <td class="px-3 py-1 text-right font-mono text-xs tabular-nums text-default">{{ dur(st.median) }}</td>
                  <td class="px-3 py-1 text-right font-mono text-xs tabular-nums">{{ dur(st.p90) }}</td>
                  <td class="px-3 py-1 text-right text-xs tabular-nums" :class="uneven(st.spread) ? 'text-warning' : ''">{{ st.spread === null ? '—' : `×${st.spread.toFixed(1)}` }}</td>
                  <td class="px-3 py-1 text-right font-mono text-xs tabular-nums">{{ dur(st.min) }} – {{ dur(st.max) }}</td>
                  <td colspan="2" />
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Recent runs -->
      <div v-if="recent.length" class="mt-3">
        <button type="button" class="flex items-center gap-1 text-xs text-primary hover:underline" @click="showRecent = !showRecent">
          <UIcon :name="showRecent ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
          {{ showRecent ? 'Hide' : 'Show' }} the last {{ recent.length }} runs
        </button>
        <div v-if="showRecent" class="mt-2 divide-y divide-default overflow-hidden rounded-lg border border-default text-sm">
          <div v-for="r in recent" :key="`${r.lock}:${r.pid}:${r.queuedAt}`" class="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5">
            <span class="w-24 text-xs text-muted">{{ when(r.endedAt) }}</span>
            <UBadge color="neutral" variant="outline" size="sm">{{ r.lockName }}</UBadge>
            <span class="font-mono text-[13px]">{{ r.command }}</span>
            <NuxtLink v-if="r.project" :to="`/projects/${r.project}`" class="text-xs text-primary hover:underline">{{ r.project }}</NuxtLink>
            <NuxtLink v-else-if="r.ticket" :to="`/tickets/${r.ticket}`" class="text-xs text-primary hover:underline">{{ r.ticket }}</NuxtLink>
            <span v-if="r.steps.length" class="text-xs text-dimmed">
              {{ r.steps.map((st) => `${st.name} ${dur(Date.parse(st.endedAt) - Date.parse(st.startedAt))}`).join(' · ') }}
            </span>
            <span class="ml-auto text-xs tabular-nums">
              <span class="text-muted">waited {{ dur(r.waitMs) }}</span>
              <span v-if="r.ended === 'released'" class="ml-2 font-mono">held {{ dur(r.heldMs) }}</span>
              <span v-else class="ml-2 text-warning">gave up waiting</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
