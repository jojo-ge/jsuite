<script setup lang="ts">
// Fleet: the codebase's local dev environments — what is running where, which
// project or ticket each belongs to, their logs, and the commands that drive
// them.
//
// jTicket knows no codebase's environments by name. A codebase answers a
// small contract instead (its fleet record: a `state` command that prints the
// environments as JSON, a `run` command that performs one action), written by
// the fleet setup session; this page is the generic view over whatever it
// reports. With no record the page still shows what jTicket can see by
// itself — git worktrees and compose containers — read-only.
//
// Live over GET /api/fleet/watch; logs stream from GET /api/fleet/logs. See
// ~/utils/fleet.ts. A codebase whose record has a `locks` command also gets a
// one-line lock summary that opens Gate health's machine lock section
// (/gate-health#locks — FleetLocks.vue, ~/utils/fleetLocks.ts); the old
// `?locks=1` link lands there too.
import { FLEET_STATUS_META, JOB_LOG_SOURCE, findFleetEnv, flatFleet, type FleetAction, type FleetEnvView, type FleetJob, type FleetParamValues } from '~/utils/fleet'
import { formatDuration } from '~/utils/fleetLocks'

useHead({ title: 'Fleet' })
// The lock reading moved to Gate health: an old ?locks=1 link still arrives at it.
definePageMeta({
  middleware: (to) => (to.query.locks === '1' ? navigateTo({ path: '/gate-health', hash: '#locks' }, { replace: true }) : undefined),
})

const route = useRoute()
const router = useRouter()
const { selectedPath, current, refreshCodebases } = useCodebase()
const { available: herdrUp } = useHerdr()
const { revision } = useLiveStatus()
const { render } = useMarkdown()
const { snapshot, live, busy, refresh, runAction, stopJob } = useFleet()
const { settingUp, runSetup, copySetup } = useFleetSetup()

// A setup session PUTs the record into the store: read the fleet again with it.
watch(revision, () => {
  refresh().catch(() => {})
  refreshCodebases().catch(() => {})
})

const environments = computed(() => snapshot.value?.environments ?? [])
const canRun = computed(() => snapshot.value?.source === 'contract' && !!snapshot.value.record?.run.length)
const counts = computed(() => {
  const roots = environments.value
  return {
    inUse: roots.filter((e) => e.exists).length,
    free: roots.filter((e) => !e.exists).length,
    children: roots.reduce((n, e) => n + e.children.length, 0),
    flagged: flatFleet(roots).filter((e) => e.flags.length).length,
  }
})

// "started 40s ago" keeps moving while a job runs.
const now = ref(Date.now())
let tick: ReturnType<typeof setInterval> | undefined
onMounted(() => { tick = setInterval(() => { now.value = Date.now() }, 5_000) })
onUnmounted(() => { if (tick) clearInterval(tick) })
function ago(iso: string): string {
  const s = Math.max(0, Math.round((now.value - new Date(iso).getTime()) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86_400)}d ago`
}

const jobOf = (root: string): FleetJob | null => snapshot.value?.jobs.find((j) => j.root === root) ?? null
const busyAction = (env: string) => (busy.value?.startsWith(`${env}\n`) ? busy.value.slice(env.length + 1) : null)

// ── Logs — the open viewer is in the URL (?env=&log=), so it can be linked ──
const logTarget = computed(() => {
  const env = typeof route.query.env === 'string' ? route.query.env : ''
  const log = typeof route.query.log === 'string' ? route.query.log : ''
  if (!env || !log) return null
  const found = findFleetEnv(environments.value, env)
  return found ? { env: found.env, source: log } : null
})
function openLogs(env: FleetEnvView, source?: string) {
  router.replace({ query: { ...route.query, env: env.id, log: source ?? env.logs[0]?.id ?? JOB_LOG_SOURCE } })
}
function closeLogs() {
  const { log: _log, ...query } = route.query
  router.replace({ query })
}
const logsOpen = computed({ get: () => !!logTarget.value, set: (open) => { if (!open) closeLogs() } })

// ── Test locks — a one-line summary here, the whole of it on Gate health (#locks) ──
const locks = computed(() => snapshot.value?.locks ?? [])
const hasLocks = computed(() => !!(locks.value.length || snapshot.value?.locksError))

// The first lock the codebase lists is the one the summary names (tnt: the machine's suite lock).
const mainLock = computed(() => locks.value[0] ?? null)
const otherHeld = computed(() => locks.value.slice(1).filter((l) => l.holder).length)
const longestWait = (l: { waiting: Array<{ queuedAt: string }> }) =>
  l.waiting.length ? formatDuration(now.value - Math.min(...l.waiting.map((w) => Date.parse(w.queuedAt)))) : ''
const highlighted = computed(() => (typeof route.query.env === 'string' ? route.query.env : ''))

// ── Running an action ──
// One with parameters, a question or a danger mark asks first; the rest run on the click.
const pending = ref<{ env: FleetEnvView; action: FleetAction } | null>(null)
const form = reactive<Record<string, string | boolean>>({})
const branches = ref<string[]>([])
async function start(env: FleetEnvView, action: FleetAction) {
  if (!action.params.length && !action.confirm && !action.danger) return run(env, action, {})
  for (const key of Object.keys(form)) delete form[key]
  for (const p of action.params) form[p.name] = p.type === 'boolean' ? p.default === true : String(p.default ?? '')
  pending.value = { env, action }
  if (action.params.some((p) => p.type === 'branch') && selectedPath.value) {
    branches.value = (await $fetch<{ branches: string[] }>('/api/fleet/branches', { query: { repo: selectedPath.value } }).catch(() => ({ branches: [] }))).branches
  }
}
const missing = computed(() => pending.value?.action.params.find((p) => p.required && p.type !== 'boolean' && !String(form[p.name] ?? '').trim()) ?? null)
async function confirmPending() {
  if (!pending.value || missing.value) return
  const { env, action } = pending.value
  const values: FleetParamValues = {}
  for (const p of action.params) {
    const v = form[p.name]
    if (p.type === 'boolean') values[p.name] = v === true
    else if (String(v ?? '').trim()) values[p.name] = String(v).trim()
  }
  pending.value = null
  await run(env, action, values)
}
const toast = useToast()
async function run(env: FleetEnvView, action: FleetAction, values: FleetParamValues) {
  const job = await runAction(env.id, action.id, values)
  if (!job) return
  toast.add({
    title: `${action.label} — ${env.name}`,
    description: job.command,
    icon: 'i-lucide-play',
    color: 'info',
    actions: [{ label: 'View log', onClick: () => openLogs(env, JOB_LOG_SOURCE) }],
  })
}

// ── Reserved — the operator's own: no run, graph or picker takes it for a build ──
const reserving = ref('')
async function setReserved(env: FleetEnvView, reserved: boolean) {
  const why = reserved ? window.prompt(`Reserve ${env.name}? No build is ever put in it until you take the mark off. What is it for? (optional)`, '') : ''
  if (why === null || !selectedPath.value) return
  reserving.value = env.id
  try {
    await $fetch('/api/fleet/reserve', { method: 'PUT', query: { repo: selectedPath.value }, body: { env: env.id, reserved, why } })
    await refresh()
  } catch (err: any) {
    toast.add({ title: 'Could not change that', description: err?.data?.statusMessage || err?.message || 'Request failed', icon: 'i-lucide-triangle-alert', color: 'error' })
  } finally {
    reserving.value = ''
  }
}

const SERVICE_DOT: Record<string, string> = { running: 'bg-success', restarting: 'bg-warning', paused: 'bg-warning', exited: 'bg-neutral-400 dark:bg-neutral-500', dead: 'bg-error', created: 'bg-neutral-400 dark:bg-neutral-500' }
const TICKET_BADGE: Record<string, 'neutral' | 'info' | 'success'> = { todo: 'neutral', in_progress: 'info', done: 'success', merged: 'success' }
const showNotes = ref(false)
const when = (iso: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-bold">Fleet</h1>
          <p class="max-w-2xl text-sm text-muted">
            This codebase's local dev environments: what is running where, the project or ticket each belongs to, their
            logs, and the commands that drive them.
          </p>
        </div>
        <div v-if="snapshot" class="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span class="flex items-center gap-1.5">
            <span class="size-2 rounded-full" :class="live === 'live' ? 'bg-success' : live === 'connecting' ? 'bg-warning' : 'bg-error'" />
            {{ live === 'live' ? 'live' : live }}
          </span>
          <UBadge v-if="snapshot.source === 'contract'" color="success" variant="subtle" size="sm">from the codebase's fleet record</UBadge>
          <UBadge v-else color="neutral" variant="subtle" size="sm">what jTicket can see — read-only</UBadge>
          <UBadge v-if="snapshot.state === 'stale'" color="warning" variant="subtle" size="sm">record is stale</UBadge>
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-refresh-cw" @click="refresh()">Refresh</UButton>
        </div>
      </div>

      <div v-if="!selectedPath" class="py-10 text-sm text-muted">Pick a codebase first.</div>
      <div v-else-if="!snapshot" class="flex items-center gap-2 py-10 text-sm text-muted">
        <UIcon name="i-lucide-loader-2" class="animate-spin" /> Reading the fleet…
      </div>

      <div v-else class="space-y-4">
        <!-- The record's own command failed: say so, and show jTicket's own read meanwhile. -->
        <UAlert
          v-if="snapshot.error"
          color="error"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          title="The fleet record's state command could not be used"
          :description="`${snapshot.error} — showing what jTicket can see by itself until it works again.`"
        />
        <UAlert
          v-else-if="snapshot.state === 'stale'"
          color="warning"
          variant="subtle"
          icon="i-lucide-file-diff"
          title="Files the fleet record rests on have changed since it was written"
          :description="`${snapshot.changed.join(', ')} — it still runs; re-run the fleet setup to bring it up to date.`"
        />

        <!-- No record: what the setup adds, and the button that runs it. -->
        <UCard v-if="!snapshot.record && current">
          <div class="flex flex-wrap items-center gap-4">
            <UIcon name="i-lucide-server-cog" class="size-6 shrink-0 text-muted" />
            <div class="min-w-0 flex-1 text-sm">
              <p class="font-medium">This codebase has no fleet record yet</p>
              <p class="text-muted">
                Below is what jTicket can see by itself: git worktrees and the compose containers started from them. The fleet
                setup asks the codebase for the rest — free places, processes on the host, log files, and its own
                commands as buttons.
              </p>
            </div>
            <div class="flex items-center gap-2">
              <UButton icon="i-lucide-terminal" size="sm" :disabled="!herdrUp" :loading="settingUp === current.path" @click="runSetup(current)">
                Set up in herdr
              </UButton>
              <UButton icon="i-lucide-copy" size="sm" color="neutral" variant="soft" @click="copySetup(current)">Copy prompt</UButton>
            </div>
          </div>
        </UCard>

        <!-- The codebase's verification locks, when its record has a locks command: one line, the rest on Gate health -->
        <NuxtLink
          v-if="hasLocks"
          :to="{ path: '/gate-health', hash: '#locks' }"
          class="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-default px-4 py-2.5 text-left text-sm hover:bg-elevated/50"
        >
          <UIcon name="i-lucide-lock" class="size-4 shrink-0 text-muted" />
          <span class="font-medium">Test locks</span>
          <span v-if="snapshot.locksError" class="text-error">the locks command failed</span>
          <template v-else-if="mainLock">
            <span class="size-2 shrink-0 rounded-full" :class="mainLock.holder ? (mainLock.waiting.length ? 'bg-warning' : 'bg-info') : 'bg-success'" />
            <span class="text-muted">{{ mainLock.name }}</span>
            <template v-if="mainLock.holder">
              <span class="font-mono text-[13px]">{{ mainLock.holder.command }}</span>
              <span v-if="mainLock.holder.place?.project" class="text-xs text-muted">{{ mainLock.holder.place.project.key }}</span>
              <span v-else-if="mainLock.holder.place?.ticket" class="text-xs text-muted">{{ mainLock.holder.place.ticket.key }}</span>
              <span v-if="mainLock.holder.step" class="rounded bg-info/10 px-1.5 py-0.5 text-xs text-info">{{ mainLock.holder.step }}</span>
              <span class="text-xs text-muted">held {{ formatDuration(now - Date.parse(mainLock.holder.acquiredAt)) }}</span>
            </template>
            <span v-else class="text-xs text-muted">free</span>
            <span v-if="mainLock.waiting.length" class="text-xs text-warning">
              {{ mainLock.waiting.length }} waiting · longest {{ longestWait(mainLock) }}
            </span>
            <span v-if="otherHeld" class="text-xs text-muted">· {{ otherHeld }} other lock{{ otherHeld === 1 ? '' : 's' }} held</span>
          </template>
          <span class="ml-auto flex items-center gap-1 text-xs text-primary">
            Details and history on Gate health<UIcon name="i-lucide-chevron-right" class="size-3.5" />
          </span>
        </NuxtLink>

        <div v-if="environments.length" class="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
          <span>{{ counts.inUse }} environment{{ counts.inUse === 1 ? '' : 's' }} in use</span>
          <span v-if="counts.free">{{ counts.free }} free</span>
          <span v-if="counts.children">{{ counts.children }} inside them</span>
          <span v-if="counts.flagged" class="text-warning">{{ counts.flagged }} leftover{{ counts.flagged === 1 ? '' : 's' }}</span>
          <button v-if="snapshot.record?.notes" type="button" class="text-primary hover:underline" @click="showNotes = !showNotes">
            {{ showNotes ? 'Hide' : 'What these are' }}
          </button>
          <span v-if="snapshot.record" class="ml-auto">record updated {{ when(snapshot.record.updatedAt) }}</span>
        </div>
        <div
          v-if="showNotes && snapshot.record?.notes"
          class="jx-prose jx-prose-sm rounded-lg border border-default bg-elevated/30 px-4 py-3"
          v-html="render(snapshot.record.notes)"
        />

        <p v-if="!environments.length" class="py-10 text-center text-sm text-muted">No environments found — not even a git worktree.</p>

        <UCard
          v-for="env in environments"
          :key="env.id"
          :class="[highlighted === env.id ? 'ring-2 ring-primary' : '', env.exists ? '' : 'border-dashed opacity-80']"
        >
          <!-- The environment itself -->
          <div class="flex flex-wrap items-start gap-x-3 gap-y-2">
            <span class="mt-1.5 size-2.5 shrink-0 rounded-full" :class="FLEET_STATUS_META[env.status].dot" />
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h2 class="text-base font-semibold">{{ env.name }}</h2>
                <UBadge v-if="env.kind && env.kind !== env.name" color="neutral" variant="outline" size="sm">{{ env.kind }}</UBadge>
                <UBadge v-if="FLEET_STATUS_META[env.status].label" :color="FLEET_STATUS_META[env.status].color" variant="subtle" size="sm">
                  {{ FLEET_STATUS_META[env.status].label }}
                </UBadge>
                <UBadge v-if="env.reserved" color="warning" variant="subtle" size="sm" icon="i-lucide-lock">reserved{{ env.reserved.why ? ` — ${env.reserved.why}` : '' }}</UBadge>
                <NuxtLink v-if="env.project" :to="`/projects/${env.project.key}`" class="text-sm text-primary hover:underline">
                  {{ env.project.key }} · {{ env.project.title }}
                </NuxtLink>
                <NuxtLink v-else-if="env.ticket" :to="`/tickets/${env.ticket.key}`" class="text-sm text-primary hover:underline">
                  {{ env.ticket.key }} · {{ env.ticket.title }}
                </NuxtLink>
              </div>
              <div v-if="env.exists" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                <span v-if="env.branch" class="flex items-center gap-1 font-mono">
                  <UIcon name="i-lucide-git-branch" class="size-3.5" />{{ env.branch }}
                </span>
                <span v-if="env.dirty" class="text-warning">{{ env.dirty }} uncommitted</span>
                <span v-if="env.summary">{{ env.summary }}</span>
                <a v-if="env.url" :href="env.url" target="_blank" rel="noopener" class="flex items-center gap-1 text-primary hover:underline">
                  {{ env.url.replace(/^https?:\/\//, '') }}<UIcon name="i-lucide-external-link" class="size-3" />
                </a>
                <span v-for="f in env.facts" :key="f.label">{{ f.label }} <span class="font-mono text-default">{{ f.value }}</span></span>
              </div>
              <p v-else class="text-xs text-muted">{{ env.summary || 'Nothing is here yet.' }}</p>
              <p v-if="env.dir && env.exists" class="truncate font-mono text-[11px] text-dimmed">{{ env.dir }}</p>
              <p v-for="flag in env.flags" :key="flag" class="flex items-center gap-1.5 text-xs text-warning">
                <UIcon name="i-lucide-triangle-alert" class="size-3.5" />{{ flag }}
              </p>
            </div>
            <div class="flex flex-wrap items-center justify-end gap-1.5">
              <FleetActions :actions="env.actions" :disabled="!canRun || !!jobOf(env.id)?.running" :busy="busyAction(env.id)" size="sm" @run="start(env, $event)" />
              <UButton v-if="env.exists" size="sm" color="neutral" variant="soft" icon="i-lucide-scroll-text" @click="openLogs(env)">Logs</UButton>
              <UTooltip v-if="env.reserved || (snapshot.source === 'contract' && env.dir !== selectedPath)" :text="env.reserved ? 'Let builds use it again' : 'Keep it for yourself: no run, graph or picker takes it for a build'">
                <UButton size="sm" color="neutral" variant="ghost" :icon="env.reserved ? 'i-lucide-lock-open' : 'i-lucide-lock'" :loading="reserving === env.id" @click="setReserved(env, !env.reserved)">
                  {{ env.reserved ? 'Release' : 'Reserve' }}
                </UButton>
              </UTooltip>
            </div>
          </div>

          <!-- Services -->
          <div v-if="env.services.length" class="mt-3 flex flex-wrap gap-1.5">
            <UTooltip v-for="s in env.services" :key="s.name" :text="`${s.state}${s.detail ? ` — ${s.detail}` : ''}`">
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-md border border-default px-2 py-0.5 text-xs hover:bg-elevated"
                @click="openLogs(env, env.logs.find((l) => l.kind === 'compose' && l.service === s.name)?.id)"
              >
                <span class="size-1.5 rounded-full" :class="SERVICE_DOT[s.state] ?? 'bg-neutral-300 dark:bg-neutral-600'" />{{ s.name }}
              </button>
            </UTooltip>
          </div>

          <!-- The last action run here -->
          <div v-if="jobOf(env.id)" class="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-elevated/50 px-3 py-1.5 text-xs">
            <template v-for="job in [jobOf(env.id)!]" :key="job.id">
              <UIcon
                :name="job.running ? 'i-lucide-loader-2' : job.exitCode === 0 ? 'i-lucide-circle-check' : 'i-lucide-circle-x'"
                class="size-4"
                :class="job.running ? 'animate-spin text-info' : job.exitCode === 0 ? 'text-success' : 'text-error'"
              />
              <span class="font-medium">{{ job.label }}</span>
              <span v-if="job.env !== env.id" class="text-muted">on {{ findFleetEnv(environments, job.env)?.env.name ?? job.env }}</span>
              <span class="text-muted">
                {{ job.running ? `running — started ${ago(job.startedAt)}` : job.exitCode === 0 ? `finished — started ${ago(job.startedAt)}` : job.exitCode === null ? `ended without a result — started ${ago(job.startedAt)}` : `failed (exit ${job.exitCode}) — started ${ago(job.startedAt)}` }}
              </span>
              <span class="ml-auto flex items-center gap-1.5">
                <UButton v-if="job.running" size="xs" color="error" variant="soft" icon="i-lucide-square" @click="stopJob(env.id)">Stop</UButton>
                <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-scroll-text" @click="openLogs(env, JOB_LOG_SOURCE)">View log</UButton>
              </span>
            </template>
          </div>

          <!-- What was made inside it -->
          <div v-if="env.children.length" class="mt-4 divide-y divide-default overflow-hidden rounded-lg border border-default">
            <div
              v-for="child in env.children"
              :key="child.id"
              class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"
              :class="highlighted === child.id ? 'bg-primary/5' : ''"
            >
              <span class="size-2 shrink-0 rounded-full" :class="FLEET_STATUS_META[child.status].dot" />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-2">
                  <NuxtLink v-if="child.ticket" :to="`/tickets/${child.ticket.key}`" class="font-medium text-primary hover:underline">
                    {{ child.ticket.key }}
                  </NuxtLink>
                  <span class="truncate" :class="child.ticket ? '' : 'font-medium'">{{ child.ticket ? child.ticket.title : child.name }}</span>
                  <UBadge v-if="child.ticket" :color="TICKET_BADGE[child.ticket.status] ?? 'neutral'" variant="subtle" size="sm">
                    {{ child.ticket.status.replace('_', ' ') }}
                  </UBadge>
                  <UBadge v-if="child.kind" color="neutral" variant="outline" size="sm">{{ child.kind }}</UBadge>
                </div>
                <div class="flex flex-wrap items-center gap-x-3 text-xs text-muted">
                  <span v-if="child.branch" class="truncate font-mono">{{ child.branch }}</span>
                  <span v-if="child.summary">{{ child.summary }}</span>
                  <span v-if="child.dirty" class="text-warning">{{ child.dirty }} uncommitted</span>
                  <span v-for="flag in child.flags" :key="flag" class="flex items-center gap-1 text-warning">
                    <UIcon name="i-lucide-triangle-alert" class="size-3.5" />{{ flag }}
                  </span>
                </div>
              </div>
              <FleetActions :actions="child.actions" :disabled="!canRun || !!jobOf(env.id)?.running" :busy="busyAction(child.id)" :open="2" @run="start(child, $event)" />
              <UButton v-if="child.logs.length" size="xs" color="neutral" variant="ghost" icon="i-lucide-scroll-text" aria-label="Logs" @click="openLogs(child)" />
            </div>
          </div>
        </UCard>
      </div>
    </UContainer>

    <!-- Logs -->
    <UModal v-model:open="logsOpen" :title="logTarget ? `Logs — ${logTarget.env.name}` : 'Logs'" :ui="{ content: 'sm:max-w-6xl' }">
      <template #body>
        <FleetLogViewer
          v-if="logTarget && selectedPath"
          :repo="selectedPath"
          :env="logTarget.env"
          :source="logTarget.source"
          @update:source="openLogs(logTarget.env, $event)"
        />
      </template>
    </UModal>

    <!-- An action that asks first -->
    <UModal
      :open="!!pending"
      :title="pending ? `${pending.action.label} — ${pending.env.name}` : ''"
      :ui="{ content: 'sm:max-w-lg' }"
      @update:open="(open: boolean) => { if (!open) pending = null }"
    >
      <template #body>
        <div v-if="pending" class="flex flex-col gap-4 text-sm">
          <p v-if="pending.action.confirm || pending.action.danger" :class="pending.action.danger ? 'text-error' : ''">
            {{ pending.action.confirm || `${pending.action.label} on ${pending.env.name}? This can't be undone from here.` }}
          </p>
          <template v-for="p in pending.action.params" :key="p.name">
            <UCheckbox v-if="p.type === 'boolean'" v-model="(form[p.name] as boolean)" :label="p.label" :description="p.help || undefined" />
            <UFormField v-else :label="p.label" :help="p.help || undefined" :required="p.required">
              <USelect v-if="p.type === 'choice'" v-model="(form[p.name] as string)" :items="p.options" class="w-full" />
              <template v-else>
                <UInput v-model="(form[p.name] as string)" class="w-full font-mono" :list="p.type === 'branch' ? 'fleet-branches' : undefined" :placeholder="p.type === 'branch' ? 'branch name' : ''" />
              </template>
            </UFormField>
          </template>
          <datalist id="fleet-branches">
            <option v-for="b in branches" :key="b" :value="b" />
          </datalist>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="pending = null">Cancel</UButton>
          <UButton :color="pending?.action.danger ? 'error' : 'primary'" :disabled="!!missing" @click="confirmPending">
            {{ pending?.action.label ?? 'Run' }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
