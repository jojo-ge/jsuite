<script setup lang="ts">
// Monitors: the codebase's repeatable checks — of the services it runs on and
// reports to (hosting, error tracking, security scanning…) and of the code
// itself (a hygiene sweep). jTicket knows none of those tools: a Fable 5.2
// setup session explores the codebase, works out how it reaches the thing,
// proves the check once and writes the monitor's recipe.
//
// Run starts one Opus 5.5 session on the recipe. Each run is its own project
// of mode 'monitor' — its findings are record-only tickets there, marked new
// or recurring against the run before — and those projects live here, off
// the projects board and Today. Nothing in one is dispatched. See
// ~/utils/monitors.ts.
import { RUN_STATUS_META, SEVERITY_META, canRunMonitor, monitorsToRun, runAgo, runCountsText, type MonitorRunSummary, type MonitorView } from '~/utils/monitors'

useHead({ title: 'Monitors' })

const { selectedPath, current, label } = useCodebase()
const { available: herdrUp } = useHerdr()
const { revision } = useLiveStatus()
const { render } = useMarkdown()
const { monitors, ready, refresh, busy, create, setup, cancelSetup, discover, run, runMany, cancelRun, remove } = useMonitors()

onMounted(refresh)
// A setup session PUTs a recipe, a run POSTs its report — both land in the store.
watch([revision, selectedPath], refresh)

// "12m ago" keeps moving while the page sits open.
const now = ref(new Date())
let tick: ReturnType<typeof setInterval> | undefined
onMounted(() => { tick = setInterval(() => { now.value = new Date() }, 60_000) })
onUnmounted(() => { if (tick) clearInterval(tick) })

// Tick monitors to run only those; with none ticked the button runs every one that can.
const picked = ref<string[]>([])
const toRun = computed(() => monitorsToRun(monitors.value, picked.value))
function pick(key: string, on: boolean) {
  picked.value = on ? [...picked.value.filter((k) => k !== key), key] : picked.value.filter((k) => k !== key)
}
async function runPicked() {
  await runMany(toRun.value.monitors.map((m) => m.key))
  // Like the board: the next press means every monitor again, not a stale subset.
  picked.value = []
}
// Another codebase's monitors are other monitors.
watch(selectedPath, () => { picked.value = [] })

// ── New monitor ──
const newOpen = ref(false)
const form = reactive({ purpose: '', name: '' })
function openNew() {
  form.purpose = ''
  form.name = ''
  newOpen.value = true
}
async function submitNew(dispatch: boolean) {
  const made = await create({ purpose: form.purpose.trim(), ...(form.name.trim() ? { name: form.name.trim() } : {}) }, dispatch)
  if (made) newOpen.value = false
}

// ── Per-monitor view state ──
const openRecipe = ref<Record<string, boolean>>({})
const openRuns = ref<Record<string, boolean>>({})

const STATE_BADGE = {
  draft: { color: 'neutral', label: 'Draft — no recipe yet' },
  ready: { color: 'success', label: 'Ready' },
  stale: { color: 'warning', label: 'Stale' },
} as const

function menuFor(m: MonitorView) {
  return [
    [
      m.settingUp
        ? { label: 'Cancel setup', icon: 'i-lucide-circle-slash', onSelect: () => cancelSetup(m) }
        : { label: m.state === 'draft' ? 'Set up in herdr' : 'Set up again', icon: 'i-lucide-terminal', disabled: !herdrUp.value, onSelect: () => setup(m) },
    ],
    [{ label: 'Delete monitor', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => remove(m) }],
  ]
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const stalled = (r: MonitorRunSummary | null) => !!r && r.status === 'running' && r.live === false
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-bold">Monitors</h1>
          <p class="max-w-2xl text-sm text-muted">
            Repeatable checks of what this codebase runs on, and of the code itself. An agent explores the codebase to set
            each one up; every run is its own project holding what it found.
          </p>
        </div>
        <div v-if="selectedPath" class="flex flex-wrap items-center gap-2">
          <UTooltip text="One Fable 5.2 session explores the codebase's tooling, proposes monitors in its herdr pane, and sets up the ones you pick">
            <UButton icon="i-lucide-telescope" size="sm" color="neutral" variant="soft" :disabled="!herdrUp" :loading="busy === 'discover'" @click="discover()">
              Discover
            </UButton>
          </UTooltip>
          <UButton icon="i-lucide-plus" size="sm" color="neutral" variant="soft" @click="openNew">New monitor</UButton>
          <UButton v-if="toRun.selected" size="sm" color="neutral" variant="ghost" @click="picked = []">Clear</UButton>
          <UTooltip :text="toRun.selected ? 'Run only the ticked monitors' : 'Tick monitors to run only some — with none ticked, this runs every monitor that has a recipe'">
            <UButton icon="i-lucide-play" size="sm" :disabled="!herdrUp || !toRun.monitors.length" :loading="busy === 'run:many'" @click="runPicked">
              {{ toRun.selected ? 'Run selected' : 'Run all' }} ({{ toRun.monitors.length }})
            </UButton>
          </UTooltip>
        </div>
      </div>

      <p v-if="!selectedPath" class="text-sm text-muted">Pick a codebase in the sidebar first.</p>

      <template v-else>
        <p v-if="!herdrUp" class="mb-4 text-xs text-muted">herdr isn't running — monitors are set up and run by sessions in herdr.</p>

        <div v-if="!ready" class="flex items-center gap-2 py-10 text-sm text-muted">
          <UIcon name="i-lucide-loader-2" class="animate-spin" /> Loading monitors…
        </div>

        <div v-else-if="!monitors.length" class="flex flex-col items-center gap-3 rounded-lg border border-dashed border-default px-6 py-16 text-center">
          <UIcon name="i-lucide-radar" class="size-10 text-muted" />
          <div class="max-w-xl">
            <p class="font-medium">No monitors for {{ label(current) }} yet</p>
            <p class="mt-1 text-sm text-muted">
              Say what to watch — "new production errors", "droplet health and disk", "open security findings", "codebase
              hygiene" — and a setup session works out how this codebase reaches it. Or let Discover propose them.
            </p>
          </div>
          <div class="flex gap-2">
            <UButton icon="i-lucide-plus" @click="openNew">New monitor</UButton>
            <UButton icon="i-lucide-telescope" color="neutral" variant="soft" :disabled="!herdrUp" :loading="busy === 'discover'" @click="discover()">Discover</UButton>
          </div>
        </div>

        <div v-else class="space-y-4">
          <section v-for="m in monitors" :key="m.id" class="rounded-lg border border-default">
            <!-- Identity, standing, actions -->
            <div class="flex flex-wrap items-start gap-3 px-5 pt-4">
              <UCheckbox
                :model-value="picked.includes(m.key) && canRunMonitor(m)"
                :disabled="!herdrUp || !canRunMonitor(m)"
                class="mt-1"
                :aria-label="`Pick ${m.key} for Run selected`"
                @update:model-value="pick(m.key, $event === true)"
              />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-mono text-xs text-muted">{{ m.key }}</span>
                  <h2 class="font-semibold">{{ m.name }}</h2>
                  <UBadge v-if="m.tool" color="neutral" variant="subtle" size="sm">{{ m.tool }}</UBadge>
                  <UBadge v-if="m.settingUp" color="info" variant="subtle" size="sm" icon="i-lucide-loader-circle" :ui="{ leadingIcon: 'animate-spin' }">Setting up</UBadge>
                  <UBadge v-else-if="m.state !== 'ready'" :color="STATE_BADGE[m.state].color" variant="subtle" size="sm">{{ STATE_BADGE[m.state].label }}</UBadge>
                  <UBadge v-if="m.state !== 'draft' && !m.verified" color="warning" variant="outline" size="sm">unverified</UBadge>
                </div>
                <p v-if="m.purpose" class="mt-0.5 text-sm text-muted">{{ m.purpose }}</p>
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <template v-if="m.running && !stalled(m.running)">
                  <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-loader-circle" :ui="{ leadingIcon: 'animate-spin' }" :to="`/projects/${m.running.project}`">
                    Running · {{ m.running.project }}
                  </UButton>
                  <UButton size="sm" color="neutral" variant="ghost" :loading="busy === `cancel:${m.running.project}`" @click="cancelRun(m.running)">Cancel</UButton>
                </template>
                <UTooltip v-else :text="m.state === 'draft' ? 'A draft has no recipe yet — set it up first' : 'One Opus 5.5 session follows the recipe, read-only, and reports into a new monitor project'">
                  <UButton size="sm" icon="i-lucide-play" :disabled="!herdrUp || m.state === 'draft'" :loading="busy === `run:${m.key}`" @click="run(m)">Run</UButton>
                </UTooltip>
                <UButton
                  v-if="m.state === 'draft' && !m.settingUp"
                  size="sm"
                  color="neutral"
                  variant="soft"
                  icon="i-lucide-terminal"
                  :disabled="!herdrUp"
                  :loading="busy === `setup:${m.key}`"
                  @click="setup(m)"
                >
                  Set up
                </UButton>
                <UDropdownMenu :items="menuFor(m)" :content="{ align: 'end' }">
                  <UButton icon="i-lucide-ellipsis" size="sm" color="neutral" variant="ghost" :aria-label="`More actions for ${m.key}`" />
                </UDropdownMenu>
              </div>
            </div>

            <div class="space-y-3 px-5 pb-4 pt-3">
              <UAlert
                v-if="stalled(m.running)"
                color="warning"
                variant="subtle"
                icon="i-lucide-unplug"
                :title="`${m.running!.project} is marked running, but its session is gone`"
                description="It never reported. Run the monitor again — that closes this run as “could not run”."
              />
              <UAlert
                v-if="m.state === 'stale'"
                color="warning"
                variant="subtle"
                icon="i-lucide-file-diff"
                title="Files the recipe rests on have changed since it was written"
                :description="`${m.changed.join(', ')} — it still runs; set it up again to bring the recipe up to date.`"
              />

              <!-- The newest run that reported -->
              <div v-if="m.lastRun" class="rounded-md bg-elevated/40 px-3 py-2.5 text-sm">
                <div class="flex flex-wrap items-center gap-2">
                  <UBadge :color="RUN_STATUS_META[m.lastRun.status].color" variant="subtle" size="sm" :icon="RUN_STATUS_META[m.lastRun.status].icon">
                    {{ RUN_STATUS_META[m.lastRun.status].label }}
                  </UBadge>
                  <span class="text-xs text-muted">{{ runAgo(m.lastRun.reportedAt, now) }}</span>
                  <span v-if="m.lastRun.status !== 'error'" class="text-xs text-muted">· {{ runCountsText(m.lastRun) }}</span>
                  <UBadge v-if="m.lastRun.worst" :color="SEVERITY_META[m.lastRun.worst].color" variant="outline" size="sm">worst: {{ SEVERITY_META[m.lastRun.worst].label.toLowerCase() }}</UBadge>
                  <NuxtLink :to="`/projects/${m.lastRun.project}`" class="ml-auto text-xs text-primary hover:underline">Open {{ m.lastRun.project }}</NuxtLink>
                </div>
                <p v-if="m.lastRun.summary" class="mt-1.5 text-default">{{ m.lastRun.summary }}</p>
              </div>
              <p v-else-if="m.state !== 'draft'" class="text-sm text-muted">Not run yet.</p>
              <p v-else-if="!m.settingUp" class="text-sm text-muted">
                A draft: it says what to watch, not yet how. Its setup session works that out with you in its herdr pane and writes the recipe.
              </p>

              <!-- Recipe and runs, folded -->
              <div class="flex flex-wrap gap-x-5 gap-y-1">
                <button
                  v-if="m.recipe"
                  type="button"
                  class="flex items-center gap-1.5 text-xs text-primary hover:underline"
                  @click="openRecipe[m.id] = !openRecipe[m.id]"
                >
                  <UIcon :name="openRecipe[m.id] ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
                  {{ openRecipe[m.id] ? 'Hide the recipe' : 'Read the recipe' }}
                </button>
                <button
                  v-if="m.runCount"
                  type="button"
                  class="flex items-center gap-1.5 text-xs text-primary hover:underline"
                  @click="openRuns[m.id] = !openRuns[m.id]"
                >
                  <UIcon :name="openRuns[m.id] ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
                  {{ m.runCount }} run{{ m.runCount === 1 ? '' : 's' }}
                </button>
              </div>

              <div v-if="openRecipe[m.id] && m.recipe" class="space-y-2">
                <div class="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
                  <span>Written {{ when(m.updatedAt) }}<template v-if="m.author"> by {{ m.author }}</template></span>
                  <span>{{ m.sources.length }} source file{{ m.sources.length === 1 ? '' : 's' }} watched</span>
                </div>
                <div v-if="m.access" class="rounded-md border border-default px-3 py-2 text-xs">
                  <span class="font-semibold text-muted">Access</span>
                  <div class="jx-prose jx-prose-sm" v-html="render(m.access)" />
                </div>
                <div class="jx-prose jx-prose-sm rounded-lg border border-default bg-elevated/30 px-4 py-3" v-html="render(m.recipe)" />
              </div>

              <div v-if="openRuns[m.id] && m.runs.length" class="divide-y divide-default overflow-hidden rounded-lg border border-default">
                <NuxtLink
                  v-for="r in m.runs"
                  :key="r.projectId"
                  :to="`/projects/${r.project}`"
                  class="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-elevated/40"
                >
                  <UIcon
                    :name="RUN_STATUS_META[r.status].icon"
                    class="size-4 shrink-0"
                    :class="[RUN_STATUS_META[r.status].text, r.status === 'running' && r.live !== false ? 'animate-spin' : '']"
                    :aria-label="RUN_STATUS_META[r.status].label"
                  />
                  <span class="w-16 shrink-0 font-mono text-xs text-muted">{{ r.project }}</span>
                  <span class="w-28 shrink-0 text-xs text-muted">{{ when(r.startedAt) }}</span>
                  <span class="shrink-0 text-xs">{{ r.reportedAt && r.status !== 'error' ? runCountsText(r) : RUN_STATUS_META[r.status].label }}</span>
                  <span class="truncate text-xs text-muted">{{ r.summary }}</span>
                </NuxtLink>
                <p v-if="m.runCount > m.runs.length" class="px-3 py-1.5 text-xs text-muted">
                  and {{ m.runCount - m.runs.length }} older
                </p>
              </div>
            </div>
          </section>
        </div>
      </template>
    </UContainer>

    <!-- New monitor: what to watch; the setup session works out how -->
    <UModal v-model:open="newOpen" title="New monitor" :ui="{ content: 'sm:max-w-lg' }">
      <template #body>
        <div class="flex flex-col gap-4 text-sm">
          <UFormField label="What should it watch?" help="In your own words. A service this codebase uses, or the code itself — the setup session finds out how to check it here.">
            <UTextarea
              v-model="form.purpose"
              :rows="3"
              autofocus
              class="w-full"
              placeholder="e.g. New and regressed production errors in Sentry since the last run"
            />
          </UFormField>
          <UFormField label="Name" help="Optional — left blank, the first few words above name it.">
            <UInput v-model="form.name" class="w-full" placeholder="e.g. Production errors" />
          </UFormField>
          <p class="text-xs text-muted">
            Setup is one Fable 5.2 session in herdr. It asks you in its pane for anything the repo can't say (which
            account, a login), runs the check once to prove it, and records the recipe here. It never stores a secret.
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="newOpen = false">Cancel</UButton>
          <UButton color="neutral" variant="soft" :disabled="!form.purpose.trim() || !!busy" @click="submitNew(false)">Save as draft</UButton>
          <UButton icon="i-lucide-terminal" :disabled="!form.purpose.trim() || !herdrUp || !!busy" :loading="busy === 'create'" @click="submitNew(true)">
            Create and set up
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
