<script setup lang="ts">
// The briefing in front of one graph node, and its Move on button. It informs
// and never refuses: every upstream's state, the node's own project, the
// base a build would start from (and the upstream builds it could stack on),
// then the flags — what isn't in the expected state. Move on works into every
// node but a proposed review or plan-review one (moveOnRefusal — said in its
// place): it creates the project of a proposed node, records the stacking
// choice and keeps this briefing on the node; it starts nothing.
//
// A build with no slot variable, in a codebase with slots, takes one when its
// run starts (Automatic, the default). One can be kept for it here instead
// (TICK-1252): the slots that can be had, then the held ones with who holds
// them. Move on sets the pick as the codebase's slot variable. While the
// graph's own run is on there is no picker: that run gives the build one of
// its slots whatever was picked (TICK-2125), so it points at the graph's page.
//
// A research upstream shows what it delivered: its outcome instruction, every
// outcome with what it made, its findings documents and the tickets an outcome
// misses.
//
// GitHub and git facts are time-boxed on the server; while some read
// 'unknown' (`incomplete`) the briefing asks again a few times.
import { moveOnRefusal, sliceDisplay, type Briefing, type ProjectFacts } from '~/utils/graphs'
import { verdictBadge } from '~/utils/prList'
import { finalReviewChip } from '~/utils/finalReview'
import { OUTCOME_MISSING_LABEL } from '~/utils/researchOutcome'

const props = defineProps<{ graphKey: string; nodeId: string; compact?: boolean; runOn?: boolean }>()
const emit = defineEmits<{ entered: [projectKey: string] }>()

const toast = useToast()
const briefing = ref<Briefing | null>(null)
const error = ref('')
const loading = ref(false)
const stackOn = ref<string>('')
// Once the human picks a base, the briefing previews that pick.
const picked = ref(false)
const note = ref('')
const entering = ref(false)
// The slot to set on Move on: none (its run takes one) until the human picks.
const NO_SLOT = '__none'
const slotPick = ref(NO_SLOT)
const slotPicked = ref(false)

let polls = 0
let timer: ReturnType<typeof setTimeout> | null = null
async function load(again = false) {
  if (timer) clearTimeout(timer)
  if (!again) polls = 0
  loading.value = !briefing.value
  try {
    const q = picked.value ? `?stackOn=${encodeURIComponent(stackOn.value)}` : ''
    briefing.value = await $fetch<Briefing>(`/api/graphs/${props.graphKey}/nodes/${props.nodeId}/briefing${q}`)
    error.value = ''
    if (!slotPicked.value) slotPick.value = NO_SLOT
    if (briefing.value.incomplete && polls++ < 3) timer = setTimeout(() => load(true), 2500)
  } catch (err: any) {
    error.value = String(err?.data?.statusMessage ?? err?.message ?? err)
  } finally {
    loading.value = false
  }
}
onBeforeUnmount(() => timer && clearTimeout(timer))

// The first load takes the node's stored choice; changing the pick previews it.
watch(
  () => [props.graphKey, props.nodeId],
  async () => {
    briefing.value = null
    picked.value = false
    stackOn.value = ''
    note.value = ''
    slotPicked.value = false
    await load()
    // load() may have filled it in — TypeScript still holds it to the null set above.
    stackOn.value = (briefing.value as Briefing | null)?.base?.stackOn ?? ''
  },
  { immediate: true },
)
// Whether a slot can be picked turns on the graph's run: started or ended with the briefing open, it is read again.
watch(() => props.runOn, () => load())
function pickBase(v: string) {
  stackOn.value = v === DEFAULT_BASE ? '' : v
  picked.value = true
  load()
}

const DEFAULT_BASE = '__default'
const baseItems = computed(() => [
  // A select item can't hold '' — the default branch rides as a sentinel.
  { label: 'The default branch', value: DEFAULT_BASE },
  ...(briefing.value?.base?.options ?? []).map((o) => ({
    label: `${o.projectKey} · ${o.branch || 'no integration branch yet'}`,
    value: o.nodeId,
  })),
])

// Automatic first, the slots that can be had, then the held ones with who
// holds them; a reserved one isn't on offer.
const slotItems = computed(() => {
  const s = briefing.value?.slot
  if (!s) return []
  const open = s.slots.filter((x) => !x.block)
  const held = s.slots.filter((x) => x.state === 'held')
  const item = (x: (typeof s.slots)[number]) => ({ label: `${x.name} — ${x.why}`, value: x.value })
  return [{ label: 'Automatic — its run takes a slot when it starts', value: NO_SLOT }, ...open.map(item), ...held.map(item)]
})
function pickSlot(v: string) {
  slotPick.value = v || NO_SLOT
  slotPicked.value = true
}

async function moveOn() {
  if (!briefing.value) return
  entering.value = true
  try {
    const res = await $fetch<{ project: { key: string }; created: boolean; flags: Array<{ message: string; level: string }> }>(
      `/api/graphs/${props.graphKey}/nodes/${props.nodeId}/enter`,
      {
        method: 'POST',
        body: {
          note: note.value,
          ...(briefing.value.base ? { stackOn: stackOn.value || null } : {}),
          ...(briefing.value.slot ? { slot: briefing.value.slotByRun || slotPick.value === NO_SLOT ? '' : slotPick.value } : {}),
        },
      },
    )
    toast.add({
      title: res.created ? `Moved on — ${res.project.key} created` : `Moved on into ${res.project.key}`,
      description: res.flags.map((f) => f.message).join(' ') || undefined,
      color: 'success',
      icon: 'i-lucide-circle-arrow-right',
    })
    emit('entered', res.project.key)
    await load()
  } catch (err: any) {
    toast.add({ title: "Couldn't move on", description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error' })
  } finally {
    entering.value = false
  }
}

// A proposed review node: no Move on (no form, no button), the reason instead.
const noMoveOn = computed(() => (briefing.value ? moveOnRefusal(briefing.value.node) : ''))
const warnings = computed(() => briefing.value?.flags.filter((f) => f.level === 'warning') ?? [])
const infos = computed(() => briefing.value?.flags.filter((f) => f.level === 'info') ?? [])

const CHIP_TONE = { info: 'text-info', success: 'text-success', warning: 'text-warning' } as const
/** An upstream build's final review as a chip — zero or one, so the template reads it once. */
const finalChips = (p: ProjectFacts) => { const c = finalReviewChip(p.finalReview); return c ? [c] : [] }

function rollupText(p: ProjectFacts): string {
  const r = p.rollup
  if (r.state === 'unknown') return r.error ? 'roll-up PR: GitHub couldn’t be asked' : 'roll-up PR: GitHub hasn’t answered yet'
  if (r.state === 'no-branch') return 'no integration branch'
  if (r.state === 'none') return 'no roll-up PR'
  const ci = r.ci === 'unknown' || r.ci === 'none' ? '' : ` · CI ${r.ci}`
  return `roll-up PR #${r.number} ${r.state}${r.base ? ` → ${r.base}` : ''}${ci}`
}
</script>

<template>
  <div class="space-y-4">
    <p v-if="loading" class="py-6 text-center text-sm text-muted">Reading the briefing…</p>
    <UAlert v-else-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="error" />
    <template v-else-if="briefing">
      <!-- Flags first: they're the point -->
      <div v-if="warnings.length || infos.length" class="space-y-1.5">
        <div v-for="(f, i) in warnings" :key="`w${i}`" class="flex items-start gap-2 text-sm text-warning">
          <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0" />
          <span>{{ f.message }}</span>
        </div>
        <div v-for="(f, i) in infos" :key="`i${i}`" class="flex items-start gap-2 text-sm text-muted">
          <UIcon name="i-lucide-info" class="mt-0.5 size-4 shrink-0" />
          <span>{{ f.message }}</span>
        </div>
      </div>
      <p v-else class="flex items-center gap-2 text-sm text-success">
        <UIcon name="i-lucide-circle-check" class="size-4" /> Everything before this is where it should be.
      </p>

      <template v-if="!compact">
        <!-- Upstreams -->
        <div v-if="briefing.upstreams.length" class="space-y-2">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">Before this</h3>
          <div v-for="u in briefing.upstreams" :key="u.nodeId" class="rounded-md border border-default px-3 py-2 text-sm">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs text-muted">{{ u.type }}</span>
              <NuxtLink v-if="u.project" :to="`/projects/${u.project.key}`" class="font-mono text-xs text-muted hover:underline">{{ u.project.key }}</NuxtLink>
              <span class="font-medium">{{ u.title }}</span>
              <UBadge v-if="u.proposed" color="neutral" variant="outline" size="sm">proposed</UBadge>
              <UBadge v-else-if="u.enteredAt" color="info" variant="subtle" size="sm">moved on {{ u.enteredAt.slice(0, 10) }}</UBadge>
            </div>
            <div v-if="u.project" class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
              <span>{{ u.project.tickets.done }}/{{ u.project.tickets.total }} tickets done</span>
              <span v-if="u.project.tickets.inProgress.length" class="text-info">{{ u.project.tickets.inProgress.length }} in progress</span>
              <span v-if="u.project.auto" class="text-info">auto mode on</span>
              <template v-if="u.mode === 'standard'">
                <a v-if="u.project.rollup.url" :href="u.project.rollup.url" target="_blank" class="hover:underline">{{ rollupText(u.project) }}</a>
                <span v-else>{{ rollupText(u.project) }}</span>
                <span v-if="u.project.sharedWith?.length" class="text-warning" :title="sliceDisplay(u.project.slice, u.project.sharedWith).title">{{ sliceDisplay(u.project.slice, u.project.sharedWith).text }}</span>
                <span v-else-if="u.project.slice.state !== 'unknown'">slice: {{ sliceDisplay(u.project.slice).text }}</span>
                <span v-if="u.project.branch.known">{{ u.project.branch.behind }} behind · {{ u.project.branch.unpushed ?? '?' }} unpushed</span>
                <span v-for="chip in finalChips(u.project)" :key="chip.text" :class="CHIP_TONE[chip.tone]" :title="chip.title">{{ chip.text }}</span>
              </template>
              <template v-if="u.project.review">
                <span v-if="verdictBadge(u.project.review.verdict)">verdict: {{ verdictBadge(u.project.review.verdict)!.label }}</span>
                <span>{{ u.project.review.openFindings }} findings open</span>
              </template>
              <template v-if="u.project.plan">
                <span>{{ u.project.plan.drafts }} drafts · {{ u.project.plan.builds }} builds<template v-if="u.project.plan.proposedBuilds"> ({{ u.project.plan.proposedBuilds }} proposed)</template></span>
                <NuxtLink v-if="u.project.plan.specDoc" :to="`/docs/${u.project.plan.specDoc}`" class="hover:underline">spec {{ u.project.plan.specDoc }}</NuxtLink>
                <span v-else class="text-warning">no spec</span>
              </template>
              <NuxtLink v-if="u.project.outcomeDoc" :to="`/docs/${u.project.outcomeDoc}`" class="text-success hover:underline">outcome report</NuxtLink>
            </div>
            <div v-if="u.project && u.project.research" class="mt-2 space-y-1.5 text-xs">
              <p v-if="u.project.research.runOn || u.project.research.outcomeRunning" class="text-info">
                {{ u.project.research.runOn ? 'research run on' : '' }}{{ u.project.research.runOn && u.project.research.outcomeRunning ? ' · ' : '' }}{{ u.project.research.outcomeRunning ? 'outcome session out' : '' }}
              </p>
              <div>
                <span class="text-muted">Outcome instruction: </span>
                <span v-if="u.project.research.instruction" class="whitespace-pre-line">{{ u.project.research.instruction }}</span>
                <span v-else class="text-warning">none written</span>
              </div>
              <div v-if="u.project.research.outcomes.length">
                <span class="text-muted">Outcome{{ u.project.research.outcomes.length > 1 ? 's' : '' }}:</span>
                <div v-for="(o, i) in u.project.research.outcomes" :key="i" class="mt-0.5 pl-2">
                  <span class="text-muted">{{ o.reportedAt.slice(0, 10) }}</span>
                  <span v-if="o.summary"> — {{ o.summary }}</span>
                  <span v-for="p in o.products" :key="p.key" class="ml-2">
                    <a v-if="p.url" :href="p.url" class="text-success hover:underline">{{ p.key }}</a><span v-else>{{ p.key }}</span>
                    <span class="text-muted"> {{ p.title }}</span>
                  </span>
                </div>
              </div>
              <p v-else class="text-warning">No outcome produced yet.</p>
              <div v-if="u.project.research.findings.length">
                <span class="text-muted">Findings: </span>
                <span v-for="f in u.project.research.findings" :key="f.docKey" class="mr-2">
                  <a :href="f.url" class="hover:underline">{{ f.docKey }}</a> <span class="text-muted">{{ f.title }}</span>
                </span>
              </div>
              <div v-if="u.project.research.missing.length" class="text-warning">
                <span>Missing: </span>
                <span v-for="m in u.project.research.missing" :key="m.key" class="mr-2">{{ m.key }} ({{ OUTCOME_MISSING_LABEL[m.why] }})</span>
              </div>
            </div>
          </div>
        </div>

        <!-- A build's base -->
        <UFormField v-if="briefing.base" label="Starts from" :hint="briefing.base.options.length ? 'the default branch, or stack on a build before this one' : ''">
          <USelect :model-value="stackOn || DEFAULT_BASE" :items="baseItems" value-key="value" class="w-full" :disabled="!briefing.base.options.length" @update:model-value="pickBase(String($event ?? ''))" />
        </UFormField>

        <UFormField v-if="!noMoveOn" label="Note" hint="optional — kept with this moment">
          <UTextarea v-model="note" :rows="2" autoresize class="w-full" placeholder="Why now, what you checked…" />
        </UFormField>
      </template>

      <!-- A build's slot: shown compact too, since Move on sets it -->
      <p v-if="briefing.slotByRun && !noMoveOn" class="flex items-start gap-2 text-sm text-muted" data-testid="slot-by-run">
        <UIcon name="i-lucide-server" class="mt-0.5 size-4 shrink-0" />
        <span>No slot to pick: {{ briefing.slotByRun }} <NuxtLink :to="`/graphs/${briefing.graph.key}`" class="text-default hover:underline">Open {{ briefing.graph.key }}</NuxtLink></span>
      </p>
      <UFormField v-else-if="briefing.slot && !noMoveOn" label="Slot" :hint="`a slot picked here is kept for it (${briefing.slot.slotVar})`">
        <USelect :model-value="slotPick" :items="slotItems" value-key="value" class="w-full" @update:model-value="pickSlot(String($event ?? ''))" />
      </UFormField>

      <p v-if="noMoveOn" class="flex items-start gap-2 text-sm text-muted">
        <UIcon name="i-lucide-circle-slash" class="mt-0.5 size-4 shrink-0" />
        <span>{{ noMoveOn }}</span>
      </p>
      <div v-else class="flex items-center gap-2">
        <UButton icon="i-lucide-circle-arrow-right" :loading="entering" @click="moveOn">
          {{ briefing.node.proposed ? `Move on — create the ${briefing.node.type.toLowerCase()} project` : briefing.node.enteredAt ? 'Move on again' : 'Move on' }}
        </UButton>
        <span v-if="briefing.incomplete" class="text-xs text-muted">Some GitHub facts are still loading.</span>
      </div>
    </template>
  </div>
</template>
