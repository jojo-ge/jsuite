<script setup lang="ts">
// A graph's run, above its drawing (PROJ-126). Off: one button, **Run graph**,
// whose confirmation says what the press does — each build starts when those
// before it have shipped, the contracts you approve, and where the run will
// stop — and asks which slot the run keeps, and which it may use beside it when
// the graph forks (GET …/slots, SlotPicker). On: every build as a chip in the order work flows (shipped,
// running, starting, waiting, stopped, held, ended without a push, waiting its
// turn), where the questions before the start are (with a button to the pane
// that asks them), the run's slots with **Change**, the builds the run stands
// still on for you with their one button — **Continue** past a stop, **Retry**
// on a hold, **Approve** on a contract written — and **Stop**, which starts nothing further and leaves the builds
// already running to finish by themselves. Either way, the pull requests the
// graph goes out in, in the order they are merged, with what holds each and
// **Checked** once you have looked.
//
// It reads GET /api/graphs/:key/run and drives POST …/run; the rules are
// ~/utils/graphRun.ts and nothing here advances the run — the server's tick does.
import type { ReleaseHold } from '~/utils/contracts'
import type { SlotCandidate } from '~/utils/fleetSlots'
import type { GraphQuestionsNow } from '~/utils/graphQuestions'
import { GRAPH_BUILDS_MAX, type GraphRunSlots } from '~/utils/graphSlots'
import { GRAPH_RUN_STATE_LABEL, replacedSlotsText, type GraphRun, type GraphRunNodeState, type GraphRunNodeView, type GraphRunSummary, type OwnSlotBuild } from '~/utils/graphRun'

interface Release {
  nodeId: string
  name: string
  title: string
  carries: string[]
  after: string
  url: string
  shipped: boolean
  holds: ReleaseHold[]
}
interface RunView {
  graph: { id: string; key: string; title: string }
  on: boolean
  run: GraphRun | null
  nodes: GraphRunNodeView[]
  summary: GraphRunSummary
  plannedStops: Array<{ nodeId: string; name: string; reason: 'hitl' | 'upstream-open'; why: string }>
  contracts: Array<{ nodeId: string; name: string; title: string; tickets: string[] }>
  releases: Release[]
  blocked: string
  slotVar: string
  forks: boolean
  questions: GraphQuestionsNow
}
interface SlotsView {
  slotVar: string
  why: string
  slots: SlotCandidate[]
  proposed: SlotCandidate | null
  forks: boolean
  ownSlots: OwnSlotBuild[]
  chosen: GraphRunSlots | null
  lost: string
}

const props = defineProps<{ graphKey: string }>()
const emit = defineEmits<{ changed: []; select: [nodeId: string] }>()
const toast = useToast()

const url = computed(() => `/api/graphs/${encodeURIComponent(props.graphKey)}/run`)
const { data: view, refresh } = useFetch<RunView>(url, { server: false, lazy: true })
const busy = ref('')

async function post(body: Record<string, unknown>, what: string, tag = what) {
  busy.value = tag
  try {
    view.value = await $fetch<RunView>(url.value, { method: 'POST', body })
    emit('changed')
    return true
  } catch (err: any) {
    toast.add({ title: `Couldn't ${what}`, description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error' })
    return false
  } finally {
    busy.value = ''
  }
}

// ── Start: a confirmation that says what one press does ──
const confirm = ref({ open: false, planner: 'runplan' as 'runplan' | 'loop' })
const PLANNERS = [
  { label: 'A run plan for each build', value: 'runplan', hint: 'One Fable session writes each build\'s run plan as it comes up — told nobody is there, so it asks nothing and proposes no split.' },
  { label: 'The plain loop', value: 'loop', hint: 'Each build runs the jButton\'s loop: implement the frontier, merge, review, fix, again.' },
]
const toStart = computed(() => (view.value?.nodes ?? []).filter((n) => n.state !== 'shipped'))
const first = computed(() => toStart.value.filter((n) => n.state === 'starting' || n.state === 'held'))
const queuedCount = computed(() => toStart.value.filter((n) => n.state === 'queued').length)
// The questions the run asks before its first build: what a start would ask, and the pane that asks now.
const toAsk = computed(() => view.value?.questions.tickets ?? [])
const { focus } = useHerdr()
async function goToQuestions() {
  await focus({ agent: view.value!.questions.agent }).catch((err) => toast.add({ title: 'herdr', description: herdrErrorText(err), color: 'error', icon: 'i-lucide-triangle-alert' }))
}
const ticketStops = computed(() => view.value?.plannedStops ?? [])
const heldReleases = computed(() => (view.value?.releases ?? []).filter((r) => r.holds.length))
// Shown once there is something to say of them: a run, a hold, or builds that go out together.
const showReleases = computed(() => !!view.value && (!!view.value.run || view.value.releases.some((r) => r.holds.length || r.carries.length)))

/** Closing a contract's approval tickets is what starts the builds after it. */
async function approve(n: GraphRunNodeView) {
  const { projectKey, tickets } = n.approve!
  if (!window.confirm(`Approve ${projectKey}'s contract? ${tickets.join(' and ')} ${tickets.length === 1 ? 'is' : 'are'} marked done, and every build after it starts.`)) return
  busy.value = n.nodeId
  try {
    for (const key of tickets) await $fetch(`/api/tickets/${key}`, { method: 'PATCH', body: { status: 'done' } })
    await refresh()
    emit('changed')
  } catch (err: any) {
    toast.add({ title: "Couldn't approve the contract", description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error' })
  } finally {
    busy.value = ''
  }
}
// ── The run's slots: read from the fleet when a modal that asks for one opens ──
const slotsView = ref<SlotsView | null>(null)
const slotsLoading = ref(false)
const pick = ref({ slot: '', second: 'auto' })
const FIRST_FREE = { value: '', label: 'The next one that comes free', hint: 'None is free now: the run waits and starts by itself.' }
const slotExtras = computed(() => (slotsView.value?.proposed ? [] : [FIRST_FREE]))
const SECOND_EXTRAS = [
  { value: 'auto', label: 'Automatic', hint: `Takes other slots that are free when several builds are ready, up to ${GRAPH_BUILDS_MAX} in all, and gives them back after.` },
  { value: 'none', label: "Don't use one", hint: 'One build runs at a time.' },
]
async function loadSlots() {
  slotsLoading.value = true
  slotsView.value = null
  try {
    const got = await $fetch<SlotsView>(url.value.replace(/\/run$/, '/slots'))
    slotsView.value = got
    pick.value = { slot: got.proposed?.value ?? '', second: got.chosen?.second ?? 'auto' }
    return got
  } catch (err: any) {
    toast.add({ title: "Couldn't read the slots", description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error' })
    return null
  } finally {
    slotsLoading.value = false
  }
}
const slotName = (value: string) => slotsView.value?.slots.find((s) => s.value === value)?.name ?? `slot ${value}`
// A slot picked as the run's own can't be its second too.
watch(() => pick.value.slot, (v) => { if (v && v === pick.value.second) pick.value.second = 'auto' })
// The builds whose own slot the run won't go by, said before it starts.
const replaced = computed(() => (slotsView.value ? replacedSlotsText(slotsView.value.ownSlots, { slot: pick.value.slot, second: slotsView.value.forks ? pick.value.second : 'none' }, slotName) : ''))
const pickedSlots = () => (slotsView.value?.slots.length ? { slot: pick.value.slot, second: pick.value.second } : {})

function openStart() {
  confirm.value.open = true
  if (view.value?.slotVar) loadSlots()
}
async function start() {
  if (await post({ planner: confirm.value.planner, ...pickedSlots() }, 'start the run', 'start')) confirm.value.open = false
}

// Another slot for a run that is on: from Change, from a build held for want of one, or on Continue when the run's slot went to something else.
const repick = ref({ open: false, why: '', body: {} as Record<string, unknown> })
async function openRepick(why = '', body: Record<string, unknown> = {}) {
  repick.value = { open: true, why, body }
  await loadSlots()
}
async function applyRepick() {
  if (await post({ ...repick.value.body, ...pickedSlots() }, 'change the slot', 'repick')) repick.value.open = false
}
const runSlots = computed(() => (view.value?.on ? view.value.run?.slots ?? null : null))
const stop = () => post({ stop: true }, 'stop the run', 'stop')
async function act(n: GraphRunNodeView) {
  if (n.action === 'continue' && runSlots.value?.primary) {
    busy.value = n.nodeId
    const got = await loadSlots()
    busy.value = ''
    if (got?.lost) {
      repick.value = { open: true, why: `The run's slot can't be used any more — ${got.lost}.`, body: { continue: n.nodeId } }
      return
    }
  }
  await post(n.action === 'continue' ? { continue: n.nodeId } : { retry: n.nodeId }, n.action === 'continue' ? 'continue' : 'retry', n.nodeId)
}
const noSlot = (n: GraphRunNodeView) => view.value?.run?.nodes[n.nodeId]?.hold?.reason === 'no-slot'

/** Merge-down, asked from a build's panel on the page. */
async function mergeDown(nodeId: string, projectKey: string) {
  if (!window.confirm(`Merge ${projectKey} down? Every build below it merges ${projectKey}'s branch in locally, has the codebase's full gate run on the merged tip, and is pushed once green. Nothing is merged into the default branch.`)) return
  if (await post({ mergeDown: nodeId }, 'merge down', `md-${nodeId}`)) toast.add({ title: `Merging ${projectKey} down`, description: 'Each build below takes it in, is gated and pushed in turn.', color: 'success' })
}
defineExpose({ reload: () => refresh(), mergeDown })

const CHIP: Record<GraphRunNodeState, { icon: string; tone: string }> = {
  shipped: { icon: 'i-lucide-circle-check', tone: 'text-success' },
  running: { icon: 'i-lucide-loader-circle', tone: 'text-info' },
  starting: { icon: 'i-lucide-play', tone: 'text-info' },
  waiting: { icon: 'i-lucide-circle-dashed', tone: 'text-muted' },
  stopped: { icon: 'i-lucide-hand', tone: 'text-warning' },
  held: { icon: 'i-lucide-triangle-alert', tone: 'text-warning' },
  unshipped: { icon: 'i-lucide-cloud-off', tone: 'text-warning' },
  queued: { icon: 'i-lucide-hourglass', tone: 'text-muted' },
}
const nameOf = (n: GraphRunNodeView) => n.projectKey ?? n.title
const needsYou = computed(() => (view.value?.nodes ?? []).filter((n) => n.needsYou))
// Each with its own row and button; a build waiting for the questions is told by their line above.
const standing = computed(() => needsYou.value.filter((n) => n.state !== 'waiting' || n.approve))
const mergingDown = computed(() => (view.value?.nodes ?? []).filter((n) => n.mergeDown))
const lastEvent = computed(() => view.value?.run?.log.at(-1) ?? null)
const ended = computed(() => (!view.value?.on && view.value?.run?.ended ? view.value.run.ended : null))
const showLog = ref(false)
const logRows = computed(() => [...(view.value?.run?.log ?? [])].reverse().slice(0, 40))
const logName = (nodeId: string) => (nodeId ? nameOf(view.value!.nodes.find((n) => n.nodeId === nodeId) ?? ({ projectKey: null, title: 'a build' } as GraphRunNodeView)) : props.graphKey)
</script>

<template>
  <section v-if="view" class="rounded-lg border p-3" :class="view.on && needsYou.some((n) => n.needsYou) ? 'border-warning/60' : 'border-default'" data-testid="graph-run-strip">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span class="flex items-center gap-1.5 text-sm font-semibold">
        <UIcon :name="view.on ? 'i-lucide-loader-circle' : 'i-lucide-route'" class="size-4" :class="view.on ? 'animate-spin text-info' : 'text-muted'" />
        {{ view.on ? 'Graph run on' : 'Graph run' }}
      </span>
      <span class="text-xs text-muted">{{ view.summary.shipped }}/{{ view.summary.total }} builds shipped</span>
      <span v-if="view.on && view.summary.needsYou" class="flex items-center gap-1 text-xs font-medium text-warning">
        <UIcon name="i-lucide-hand" class="size-3.5" /> waiting on you
      </span>
      <span v-else-if="ended" class="text-xs text-muted">{{ ended.reason === 'complete' ? 'finished' : 'stopped' }} {{ ended.at.slice(0, 16).replace('T', ' ') }}</span>
      <div class="ml-auto flex items-center gap-2">
        <UButton v-if="view.run?.log.length" size="xs" color="neutral" variant="ghost" :icon="showLog ? 'i-lucide-chevron-up' : 'i-lucide-list'" @click="showLog = !showLog">{{ showLog ? 'Hide log' : 'Log' }}</UButton>
        <UButton v-if="view.on" size="xs" color="neutral" variant="soft" icon="i-lucide-square" :loading="busy === 'stop'" @click="stop">Stop</UButton>
        <UTooltip v-else :text="view.blocked || 'Start each build when those before it have shipped'">
          <UButton size="xs" icon="i-lucide-play" :disabled="!!view.blocked" @click="openStart">Run graph</UButton>
        </UTooltip>
      </div>
    </div>

    <!-- The questions before the first build -->
    <div v-if="view.questions.text && !view.questions.held" class="mt-2 flex items-start gap-2 text-xs" data-testid="graph-run-questions">
      <UIcon name="i-lucide-message-circle-question-mark" class="mt-0.5 size-3.5 shrink-0 text-warning" />
      <span class="min-w-0 flex-1">{{ view.graph.key }} is {{ view.questions.text }}<template v-if="toAsk.length"> · {{ toAsk.map((t) => t.key).join(', ') }}</template></span>
      <UButton v-if="view.questions.agent" size="xs" color="neutral" variant="soft" icon="i-lucide-square-terminal" @click="goToQuestions">Go to questions</UButton>
    </div>

    <!-- The slots the run keeps -->
    <div v-if="runSlots" class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted" data-testid="graph-run-slots">
      <UIcon name="i-lucide-server" class="size-3.5" />
      <span>
        <template v-if="runSlots.primary">Keeps <strong class="font-medium text-default">slot {{ runSlots.primary }}</strong> until it ends</template>
        <template v-else>No slot yet: takes the next one that comes free</template><template v-if="runSlots.extras.length">, and <strong class="font-medium text-default">slot{{ runSlots.extras.length === 1 ? '' : 's' }} {{ runSlots.extras.join(', ') }}</strong> while a build is in {{ runSlots.extras.length === 1 ? 'it' : 'them' }}</template><template v-else-if="view.forks">{{ runSlots.second === 'none' ? ' · one build at a time' : ` · other slots: ${runSlots.second === 'auto' ? 'automatic' : `slot ${runSlots.second}`}` }}</template>
      </span>
      <UButton size="xs" color="neutral" variant="link" @click="openRepick()">Change</UButton>
    </div>

    <!-- Every build, in the order work flows -->
    <ul v-if="view.on || view.run" class="mt-2 flex flex-wrap gap-1.5">
      <li v-for="n in view.nodes" :key="n.nodeId">
        <button
          type="button"
          class="flex items-center gap-1 rounded-full border border-default px-2 py-0.5 text-xs hover:border-primary"
          :title="`${GRAPH_RUN_STATE_LABEL[n.state]} — ${n.why}${n.mergeDown ? ` · ${n.mergeDown}` : ''}`"
          @click="emit('select', n.nodeId)"
        >
          <UIcon :name="CHIP[n.state].icon" class="size-3.5" :class="[CHIP[n.state].tone, n.state === 'running' && 'animate-spin']" />
          <span class="font-mono">{{ nameOf(n) }}</span>
          <span class="text-muted">{{ GRAPH_RUN_STATE_LABEL[n.state].toLowerCase() }}</span>
          <UIcon v-if="n.mergeDown" name="i-lucide-git-merge" class="size-3 text-info" />
        </button>
      </li>
    </ul>

    <!-- Where the run stands still, each with its way on -->
    <ul v-if="view.on && standing.length" class="mt-3 space-y-1.5">
      <li v-for="n in standing" :key="n.nodeId" class="flex flex-wrap items-start gap-2 rounded-md bg-elevated/50 px-2.5 py-1.5 text-xs">
        <UIcon :name="CHIP[n.state].icon" class="mt-0.5 size-3.5 shrink-0" :class="CHIP[n.state].tone" />
        <div class="min-w-0 flex-1">
          <p><span class="font-mono font-medium">{{ nameOf(n) }}</span> <span class="text-muted">{{ GRAPH_RUN_STATE_LABEL[n.state].toLowerCase() }}</span></p>
          <p class="text-muted">{{ n.why }}</p>
        </div>
        <UButton v-if="noSlot(n)" size="xs" icon="i-lucide-server" @click="openRepick(n.why, { retry: n.nodeId })">Pick a slot</UButton>
        <template v-if="n.approve">
          <UButton size="xs" color="neutral" variant="soft" :to="`/projects/${n.approve.projectKey}?tab=docs`">Read it</UButton>
          <UButton size="xs" icon="i-lucide-check" :loading="busy === n.nodeId" data-testid="graph-run-approve" @click="approve(n)">Approve</UButton>
        </template>
        <UButton v-else-if="n.action" size="xs" :color="n.action === 'continue' ? 'primary' : 'neutral'" :variant="n.action === 'continue' ? 'solid' : 'soft'" :loading="busy === n.nodeId" @click="act(n)">
          {{ n.action === 'continue' ? 'Continue' : n.state === 'unshipped' ? 'Run it again' : 'Retry' }}
        </UButton>
        <UButton v-else-if="n.projectKey" size="xs" color="neutral" variant="soft" :to="`/projects/${n.projectKey}`">Open {{ n.projectKey }}</UButton>
      </li>
    </ul>
    <!-- What it goes out in, in the order it is merged -->
    <details v-if="showReleases" class="mt-3 text-xs" :open="heldReleases.length > 0" data-testid="graph-releases">
      <summary class="cursor-pointer text-muted">
        {{ view.releases.length }} pull request{{ view.releases.length === 1 ? '' : 's' }} to merge, in this order<template v-if="heldReleases.length"> · <span class="text-warning">{{ heldReleases.length }} held for a check</span></template>
      </summary>
      <ol class="mt-1.5 space-y-1.5">
        <li v-for="(r, i) in view.releases" :key="r.nodeId" class="rounded-md bg-elevated/50 px-2.5 py-1.5">
          <p class="flex flex-wrap items-baseline gap-x-2">
            <span class="text-dimmed">{{ i + 1 }}.</span>
            <button type="button" class="font-mono font-medium hover:underline" @click="emit('select', r.nodeId)">{{ r.name }}</button>
            <span v-if="r.name !== r.title" class="min-w-0 truncate">{{ r.title }}</span>
            <span v-if="r.carries.length" class="text-muted">with {{ r.carries.join(', ') }}</span>
            <span v-if="r.after" class="text-dimmed">after {{ r.after }}</span>
            <a v-if="r.url" :href="r.url" target="_blank" rel="noopener" class="ml-auto text-primary hover:underline">Pull request</a>
            <span v-else class="ml-auto text-dimmed">{{ r.shipped ? 'pushed' : 'not built yet' }}</span>
          </p>
          <div v-for="h in r.holds" :key="`${h.nodeId}-${h.ticket}-${h.text}`" class="mt-1 flex items-start gap-2 text-warning">
            <UIcon name="i-lucide-hand" class="mt-0.5 size-3.5 shrink-0" />
            <span class="min-w-0 flex-1">Not before {{ h.text }}</span>
            <UButton v-if="h.kind !== 'ticket'" size="xs" color="neutral" variant="soft" :loading="busy === `checked-${h.nodeId}`" @click="post({ checked: h.nodeId }, 'mark it checked', `checked-${h.nodeId}`)">Checked</UButton>
          </div>
        </li>
      </ol>
    </details>
    <p v-if="mergingDown.length" class="mt-2 text-xs text-info">
      Merging down: <span v-for="(n, i) in mergingDown" :key="n.nodeId">{{ i ? '; ' : '' }}{{ nameOf(n) }} — {{ n.mergeDown }}</span>
    </p>
    <p v-if="view.on && lastEvent && !showLog" class="mt-2 truncate text-xs text-dimmed">
      Last: {{ logName(lastEvent.nodeId) }} {{ lastEvent.kind }}<template v-if="lastEvent.detail"> — {{ lastEvent.detail }}</template>
    </p>
    <ol v-if="showLog" class="mt-2 max-h-56 space-y-0.5 overflow-y-auto border-t border-default pt-2 text-xs">
      <li v-for="(e, i) in logRows" :key="i" class="flex gap-2">
        <span class="shrink-0 font-mono text-dimmed">{{ e.at.slice(5, 16).replace('T', ' ') }}</span>
        <span class="shrink-0 font-mono">{{ logName(e.nodeId) }}</span>
        <span class="text-muted">{{ e.kind }}<template v-if="e.detail"> — {{ e.detail }}</template></span>
      </li>
    </ol>

    <UModal v-model:open="confirm.open" :title="`Run ${graphKey}`" :ui="{ content: 'sm:max-w-xl' }">
      <template #body>
        <div class="space-y-3 text-sm">
          <p>
            Each build starts when the builds before it have <strong>shipped</strong> — their own runs ended with a whole-branch review, a push and a pull request.
            Nothing merges into the default branch. A build that brings others together merges their pull requests into its own.
          </p>
          <ul class="list-disc space-y-1 pl-5 text-muted">
            <li><strong class="text-default">{{ toStart.length }}</strong> build{{ toStart.length === 1 ? '' : 's' }} to go<template v-if="first.length">, starting with {{ first.map(nameOf).join(', ') }}</template><template v-if="queuedCount">; {{ queuedCount }} more wait{{ queuedCount === 1 ? 's' : '' }} its turn, {{ GRAPH_BUILDS_MAX }} running at most</template>.</li>
            <li v-if="toAsk.length" data-testid="graph-run-asks-first">
              First a session asks you about <strong class="text-default">{{ toAsk.length }}</strong> open HITL ticket{{ toAsk.length === 1 ? '' : 's' }} ({{ toAsk.map((t) => `${t.key} of ${t.project}`).join(', ') }}): what words can settle becomes an agent's work, and what you skip stays yours. No build starts before it reports, and nothing is asked after.
            </li>
            <li v-for="c in view.contracts" :key="c.nodeId" data-testid="graph-run-contract">
              It waits for you to approve <strong class="text-default">{{ c.name }}</strong>'s contract ({{ c.tickets.join(', ') }}) once it is written; the builds after it then start side by side.
            </li>
            <li v-if="heldReleases.length">
              It builds on without waiting for a check. The pull request{{ heldReleases.length === 1 ? '' : 's' }} of <strong class="text-default">{{ heldReleases.map((r) => r.name).join(', ') }}</strong> stay{{ heldReleases.length === 1 ? 's a draft' : ' drafts' }} until you have checked what {{ heldReleases.length === 1 ? 'it waits' : 'they wait' }} for.
            </li>
            <li v-for="s in ticketStops" :key="`${s.nodeId}-${s.why}`" data-testid="graph-run-ticket-stop">
              It stops before <strong class="text-default">{{ s.name }}</strong> if this still holds by then: {{ s.why }}.
            </li>
            <li data-testid="graph-run-stop-rule">It also stops when a build ends without a push, leaves an AFK ticket open, or leaves a HITL ticket open that an AFK ticket of a later build is blocked by.</li>
            <li>Any other open HITL ticket doesn't stop it: you are told (a review's advisory notes aside), and later builds stack on work nobody has walked. A fix you make then is merged down into them.</li>
          </ul>
          <template v-if="view.slotVar">
            <p v-if="slotsLoading" class="flex items-center gap-2 text-muted"><UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" /> Reading the slots…</p>
            <p v-else-if="slotsView?.why" class="text-warning">The slots can't be read — {{ slotsView.why }}. Builds start without one.</p>
            <template v-else-if="slotsView">
              <UFormField label="Slot" hint="kept from the first build to the last">
                <SlotPicker v-model="pick.slot" :slots="slotsView.slots" :extras="slotExtras" label="Slot" />
              </UFormField>
              <UFormField v-if="slotsView.forks" label="Other slots" hint="only while several builds have work side by side">
                <SlotPicker v-model="pick.second" :slots="slotsView.slots" :extras="SECOND_EXTRAS" :except="pick.slot" label="Other slots" />
              </UFormField>
              <p v-if="replaced" class="text-warning" data-testid="graph-run-replaced-slots">{{ replaced }}</p>
            </template>
          </template>
          <UFormField label="How each build's run is planned">
            <URadioGroup v-model="confirm.planner" :items="PLANNERS.map((p) => ({ label: p.label, description: p.hint, value: p.value }))" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="confirm.open = false">Cancel</UButton>
          <UButton icon="i-lucide-play" :loading="busy === 'start'" :disabled="slotsLoading" @click="start">Run graph</UButton>
        </div>
      </template>
    </UModal>

    <UModal v-model:open="repick.open" :title="`${graphKey}'s slot`" :ui="{ content: 'sm:max-w-xl' }">
      <template #body>
        <div class="space-y-3 text-sm">
          <p v-if="repick.why" class="text-warning">{{ repick.why }}</p>
          <p class="text-muted">Used from the next build on. A build that is running stays where it is.</p>
          <p v-if="slotsLoading" class="flex items-center gap-2 text-muted"><UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" /> Reading the slots…</p>
          <p v-else-if="slotsView?.why" class="text-warning">The slots can't be read — {{ slotsView.why }}.</p>
          <template v-else-if="slotsView">
            <UFormField label="Slot">
              <SlotPicker v-model="pick.slot" :slots="slotsView.slots" :extras="slotExtras" label="Slot" />
            </UFormField>
            <UFormField v-if="slotsView.forks" label="Other slots">
              <SlotPicker v-model="pick.second" :slots="slotsView.slots" :extras="SECOND_EXTRAS" :except="pick.slot" label="Other slots" />
            </UFormField>
          </template>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="repick.open = false">Cancel</UButton>
          <UButton icon="i-lucide-server" :loading="busy === 'repick'" :disabled="slotsLoading || !slotsView?.slots.length" @click="applyRepick">
            {{ pick.slot ? `Use ${slotName(pick.slot)}` : 'Use the next free one' }}{{ repick.body.continue ? ' and continue' : repick.body.retry ? ' and retry' : '' }}
          </UButton>
        </div>
      </template>
    </UModal>
  </section>
</template>
