<script setup lang="ts">
// Move to build — a monitor run's findings, filed as work on a NEW build
// project. The human picks a level (the run's triage: critical only, high and
// up, medium and up, all); every move makes its own build project in the
// run's codebase — never one that already exists — each finding at that level
// becomes a ticket there, and the finding itself stays on the run as its
// record: the next run still reads it to tell recurring from new. A finding
// an earlier run already moved isn't filed twice. See ~/utils/monitorPromote.ts.
import type { Project } from '~/composables/useTracker'
import { PRIORITY_META } from '~/utils/monitors'
import { PROMOTE_LEVELS, promoteLevelLabel, rowsAtLevel, type PromoteLevel, type PromoteRow, type PromotedWork } from '~/utils/monitorPromote'

interface Place {
  offered: boolean
  why: string
  monitor: { key: string; name: string } | null
  findings: PromoteRow[]
  counts: Record<PromoteLevel, { findings: number; movable: number }>
  titles: Record<PromoteLevel, string>
}
interface Result {
  project: { id: string; key: string; title: string; url: string } | null
  sent: { key: string; ticketKey: string }[]
  already: { key: string; ticketKey: string }[]
  refused: { key: string; why: string }[]
}

const props = defineProps<{ project: Project }>()
const open = defineModel<boolean>('open', { required: true })

const toast = useToast()
const router = useRouter()
const { refresh: refreshTracker } = useTracker()

const place = ref<Place | null>(null)
const loadError = ref('')
const level = ref<PromoteLevel>('high')
/** The new build project's title — the level's default until the human types their own. */
const title = ref('')
const titleEdited = ref(false)
const afk = ref(true)
/** Findings at the level the human unticked — left where they are. */
const skipped = ref(new Set<string>())
const moving = ref(false)

async function load() {
  loadError.value = ''
  try {
    place.value = await $fetch<Place>(`/api/projects/${props.project.key}/monitor-run/promote`)
  } catch (err) {
    place.value = null
    loadError.value = herdrErrorText(err)
  }
}

watch(open, async (isOpen) => {
  if (!isOpen) return
  skipped.value = new Set()
  afk.value = true
  titleEdited.value = false
  await load()
  const p = place.value
  if (!p) return
  // Start at the most urgent level that has something to move.
  level.value = PROMOTE_LEVELS.find((l) => p.counts[l.level].movable)?.level ?? 'low'
  title.value = p.titles[level.value]
})
// A new level is a new pick: every finding it takes in is ticked again, and
// the project is named for it unless the human named it themselves.
watch(level, (l) => {
  skipped.value = new Set()
  if (!titleEdited.value && place.value) title.value = place.value.titles[l]
})

const rows = computed(() => rowsAtLevel(place.value?.findings ?? [], level.value))
const picked = computed(() => rows.value.filter((r) => r.movable && !skipped.value.has(r.key)))
const canMove = computed(() => picked.value.length > 0 && !!title.value.trim())

function toggle(key: string, on: boolean | 'indeterminate') {
  const next = new Set(skipped.value)
  if (on === true) next.delete(key)
  else next.add(key)
  skipped.value = next
}

const workStatus = (w: PromotedWork) => STATUS_META[w.status as keyof typeof STATUS_META]?.label ?? w.status

async function move() {
  if (!place.value || !canMove.value) return
  moving.value = true
  try {
    const res = await $fetch<Result>(`/api/projects/${props.project.key}/monitor-run/promote`, {
      method: 'POST',
      body: { level: level.value, ticketKeys: picked.value.map((r) => r.key), title: title.value.trim(), agency: afk.value ? 'afk' : 'hitl' },
    })
    open.value = false
    const left = [
      res.already.length ? `${res.already.length} already moved` : '',
      res.refused.length ? `${res.refused.length} refused (${res.refused.map((r) => r.key).join(', ')})` : '',
    ].filter(Boolean).join(' · ')
    const made = res.project
    toast.add({
      title: made ? `Moved ${res.sent.length} finding${res.sent.length === 1 ? '' : 's'} to the new build ${made.key}` : 'Nothing to move — no project was made',
      description: [made?.title, left].filter(Boolean).join(' — '),
      color: made ? 'success' : 'warning',
      icon: 'i-lucide-hammer',
      actions: made ? [{ label: `Open ${made.key}`, onClick: () => { router.push(made.url) } }] : [],
    })
  } catch (err) {
    toast.add({ title: 'Could not move the findings', description: herdrErrorText(err), color: 'error', icon: 'i-lucide-triangle-alert' })
  } finally {
    moving.value = false
    await refreshTracker().catch(() => {})
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="`Move ${project.monitorRun?.monitorKey ?? project.key}'s findings to a build`" :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <p v-if="loadError" class="text-sm text-error">{{ loadError }}</p>
      <p v-else-if="!place" class="text-sm text-muted">Reading the run's findings…</p>
      <p v-else-if="!place.offered" class="text-sm text-muted">{{ place.why }}.</p>
      <div v-else class="flex flex-col gap-4 text-sm">
        <p class="text-xs text-muted">
          This makes a new build project and files every finding at the level you pick on it as a bug ticket — its title,
          description and a link back here. Nothing goes into a project that already exists. The finding itself stays on this
          run as its record, so the next run still knows what is recurring; one an earlier run already moved isn't filed twice.
        </p>

        <!-- The level: the run's triage, read as a threshold -->
        <div>
          <p class="mb-1.5 text-xs font-semibold text-muted">How far down</p>
          <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <button
              v-for="l in PROMOTE_LEVELS"
              :key="l.level"
              type="button"
              class="rounded-md border px-3 py-2 text-left transition-colors"
              :class="level === l.level ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated/50'"
              :aria-pressed="level === l.level"
              @click="level = l.level"
            >
              <span class="block font-medium">{{ l.label }}</span>
              <span class="block text-xs text-muted">
                {{ place.counts[l.level].movable }} to move<template v-if="place.counts[l.level].findings > place.counts[l.level].movable">
                  · {{ place.counts[l.level].findings - place.counts[l.level].movable }} moved</template>
              </span>
            </button>
          </div>
        </div>

        <!-- Where to -->
        <UFormField label="New build project" help="Made for this move, in this run's codebase.">
          <UInput v-model="title" icon="i-lucide-hammer" class="w-full" placeholder="e.g. Sentry fixes" @update:model-value="titleEdited = true" />
        </UFormField>
        <div class="rounded-md border border-default bg-elevated/40 px-3 py-2.5">
          <UCheckbox v-model="afk" label="Agents may pick these up (AFK)" />
          <p class="mt-1 text-xs text-muted">
            <template v-if="!afk">Filed HITL: each waits for you to look at it first.</template>
            <template v-else>Filed AFK: ready to run like any other ticket on the new build. Nothing is started.</template>
          </p>
        </div>

        <!-- What the level takes in -->
        <div class="space-y-1">
          <p class="text-xs font-semibold text-muted">
            {{ promoteLevelLabel(level) }} · {{ picked.length }} of {{ rows.length }} finding{{ rows.length === 1 ? '' : 's' }}
          </p>
          <p v-if="!rows.length" class="rounded-md border border-dashed border-default px-3 py-3 text-center text-muted">
            This run has no finding at that level.
          </p>
          <ul v-else class="max-h-80 divide-y divide-default overflow-y-auto rounded-lg border border-default">
            <li v-for="r in rows" :key="r.key" class="flex items-center gap-2 px-3 py-1.5" :class="r.movable ? '' : 'opacity-60'">
              <UCheckbox
                :model-value="r.movable && !skipped.has(r.key)"
                :disabled="!r.movable"
                :aria-label="`Move ${r.key}`"
                @update:model-value="(on) => toggle(r.key, on)"
              />
              <UBadge :color="PRIORITY_META[r.priority].color" variant="subtle" size="sm" class="w-16 shrink-0 justify-center">
                {{ PRIORITY_META[r.priority].label.toLowerCase() }}
              </UBadge>
              <NuxtLink :to="`/tickets/${r.key}`" class="shrink-0 font-mono text-xs text-muted hover:text-primary">{{ r.key }}</NuxtLink>
              <span class="min-w-0 flex-1 truncate" :title="r.title">{{ r.title }}</span>
              <span v-if="r.work" class="shrink-0 text-xs" :class="r.movable ? 'text-warning' : 'text-muted'" :title="r.note">
                <template v-if="r.movable">{{ r.work.ticketKey }} closed, still found</template>
                <template v-else>
                  <NuxtLink :to="`/tickets/${r.work.ticketKey}`" class="font-mono hover:text-primary">{{ r.work.ticketKey }}</NuxtLink>
                  · {{ workStatus(r.work) }}
                </template>
              </span>
              <UBadge v-else-if="r.state === 'new'" color="info" variant="outline" size="sm">new</UBadge>
            </li>
          </ul>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
        <UButton icon="i-lucide-hammer" :disabled="!canMove" :loading="moving" @click="move">
          Move {{ picked.length }} to a new build
        </UButton>
      </div>
    </template>
  </UModal>
</template>
