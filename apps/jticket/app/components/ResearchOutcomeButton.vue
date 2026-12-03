<script setup lang="ts">
// A research project's Produce outcome button (~/utils/researchOutcome.ts).
// It never runs by itself: pressing it opens a confirmation that says what is
// about to happen — the outcome instruction verbatim, the findings documents
// the session will read, the tickets still open or never run (what the
// outcome will be missing), the build tickets it amends (the ones its
// questions were copied up from), the model — read from the server, and only
// Confirm dispatches the session. While one is out the button is a badge with
// Cancel.
import type { Project, Ticket } from '~/composables/useTracker'
import { OUTCOME_MISSING_LABEL, outcomeConfirmation } from '~/utils/researchOutcome'
import { shortModel } from '~/utils/analyticsFormat'
import type { OutcomeView } from '~/composables/useResearchOutcome'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const { docs } = useTracker()
const { read, confirm, cancel, isBusy } = useResearchOutcome()

const running = computed(() => props.project.researchOutcomes?.running ?? null)
// The button's own reading, from what the page holds; the modal re-reads the server's.
const local = computed(() => outcomeConfirmation(props.project, props.tickets, docs.value, { model: '', effort: '' }))
const hint = computed(() => local.value.blocker ?? `Read ${local.value.findings.length} findings document${local.value.findings.length === 1 ? '' : 's'} and produce what the outcome instruction asks for — you confirm first`)

const open = ref(false)
const view = ref<OutcomeView | null>(null)
const loadError = ref('')
const loading = ref(false)

async function ask() {
  open.value = true
  view.value = null
  loadError.value = ''
  loading.value = true
  try {
    view.value = await read(props.project)
  } catch (err: any) {
    loadError.value = String(err?.data?.statusMessage ?? err?.message ?? err)
  } finally {
    loading.value = false
  }
}

async function go() {
  if (!view.value || view.value.blocker) return
  if (await confirm(props.project)) open.value = false
}

const MISSING_SHOWN = 12
</script>

<template>
  <div v-if="running" class="flex items-center gap-1">
    <UTooltip :text="`Since ${new Date(running.startedAt).toLocaleString()} — what it makes lands on the Overview tab`">
      <UBadge color="success" variant="subtle" icon="i-lucide-sparkles">Producing outcome</UBadge>
    </UTooltip>
    <UButton
      size="xs"
      color="neutral"
      variant="ghost"
      icon="i-lucide-x"
      :loading="isBusy(project, 'cancel')"
      aria-label="Cancel the outcome session"
      @click="cancel(project)"
    />
  </div>
  <UTooltip v-else :text="hint">
    <UButton icon="i-lucide-sparkles" size="sm" color="neutral" variant="soft" :disabled="!!local.blocker" @click="ask">
      Produce outcome
    </UButton>
  </UTooltip>

  <UModal v-model:open="open" :title="`Produce ${project.key}'s outcome?`" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div v-if="loading" class="py-6 text-center text-sm text-muted">Reading what the session would read…</div>
      <UAlert v-else-if="loadError" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="loadError" />
      <div v-else-if="view" class="flex flex-col gap-5 text-sm">
        <UAlert v-if="view.blocker" color="error" variant="subtle" icon="i-lucide-ban" :title="view.blocker" />

        <section class="space-y-1.5">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">Outcome instruction — followed verbatim</h3>
          <pre class="max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-default bg-elevated/40 px-3 py-2.5 font-sans">{{ view.instruction || '(none)' }}</pre>
        </section>

        <section class="space-y-1.5">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">
            Findings it reads ({{ view.findings.length }}), sources included
          </h3>
          <ul v-if="view.findings.length" class="flex flex-col gap-0.5">
            <li v-for="f in view.findings" :key="f.docKey" class="flex items-baseline gap-2">
              <span class="shrink-0 font-mono text-xs text-muted">{{ f.docKey }}</span>
              <a :href="f.url" target="_blank" class="min-w-0 flex-1 truncate text-primary hover:underline">{{ f.title }}</a>
              <span class="shrink-0 font-mono text-xs text-muted">{{ f.tickets.join(', ') }}</span>
            </li>
          </ul>
          <p v-else class="text-muted">No findings document yet.</p>
        </section>

        <UAlert
          v-if="view.missing.length"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="`The outcome will be missing ${view.missing.length} ticket${view.missing.length === 1 ? '' : 's'}' findings`"
        >
          <template #description>
            <ul class="mt-1 flex flex-col gap-0.5">
              <li v-for="t in view.missing.slice(0, MISSING_SHOWN)" :key="t.key" class="flex items-baseline gap-2">
                <span class="shrink-0 font-mono text-xs">{{ t.key }}</span>
                <span class="min-w-0 flex-1 truncate">{{ t.title }}</span>
                <span class="shrink-0 text-xs opacity-80">{{ OUTCOME_MISSING_LABEL[t.why] }}</span>
              </li>
              <li v-if="view.missing.length > MISSING_SHOWN" class="text-xs opacity-80">and {{ view.missing.length - MISSING_SHOWN }} more</li>
            </ul>
          </template>
        </UAlert>

        <section v-if="view.sources.length" class="space-y-1.5">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">
            Build tickets it amends ({{ view.sources.length }}) — copied up as this research's questions
          </h3>
          <ul class="flex flex-col gap-0.5">
            <li v-for="s in view.sources" :key="s.ticketId" class="flex items-baseline gap-2">
              <a :href="`/tickets/${s.ticketKey}`" target="_blank" class="shrink-0 font-mono text-xs text-primary hover:underline">{{ s.ticketKey }}</a>
              <span class="min-w-0 flex-1 truncate">{{ s.title }}</span>
              <span class="shrink-0 font-mono text-xs text-muted">{{ s.buildKey }} · {{ s.copy.ticketKey }}</span>
              <a v-if="s.doc" :href="s.doc.url || `/docs/${s.doc.docKey}`" target="_blank" class="shrink-0 font-mono text-xs text-primary hover:underline">{{ s.doc.docKey }}</a>
              <span v-else class="shrink-0 text-xs text-muted">no findings</span>
            </li>
          </ul>
          <p class="text-xs text-muted">
            Each gets a comment linking its findings, and its description or criteria rewritten only where the findings change the work —
            never its status, labels or blockers.
          </p>
        </section>

        <p class="text-muted">
          One <span class="font-mono text-xs">{{ shortModel(view.model) }} · {{ view.effort }}</span> session reads the brief, the instruction and
          every findings document above, then makes what the instruction asks for — documents, a plan, a build with tickets. A project it
          creates is created and nothing more: no run, no auto mode, no branch, no ticket started. What it made lands on the Overview tab.
          <template v-if="view.records.length">The {{ view.records.length === 1 ? 'earlier outcome stays' : `${view.records.length} earlier outcomes stay` }} beside it.</template>
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
        <UButton icon="i-lucide-sparkles" :disabled="!view || !!view.blocker" :loading="isBusy(project, 'start')" @click="go">
          Produce outcome
        </UButton>
      </div>
    </template>
  </UModal>
</template>
