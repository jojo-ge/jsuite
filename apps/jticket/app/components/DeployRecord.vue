<script setup lang="ts">
// One deploy record as the Deploys page shows it: its window, what the audit
// said, the answer, the post-deploy tickets due for it, its inspection and its
// release notes. A pending one carries the two answer buttons; one that went
// out carries the buttons that re-run its sessions. See ~/utils/deploys.ts.
import type { DeployView, InspectionStatus, TicketLine } from '~/utils/deploys'

const props = defineProps<{
  deploy: DeployView
  /** The codebase's newest record — the only one whose answer can be changed. */
  newest?: boolean
  busy?: string
  /** Start open: the pending deploy, and the last one that went out. */
  expanded?: boolean
}>()
const emit = defineEmits<{
  answer: [deployed: boolean]
  inspect: []
  'cancel-inspect': []
  notes: []
  'cancel-notes': []
  remove: []
}>()

const open = ref(!!props.expanded)

const STATUS: Record<DeployView['status'], { label: string; color: 'warning' | 'success' | 'neutral'; icon: string }> = {
  pending: { label: 'Waiting for your answer', color: 'warning', icon: 'i-lucide-circle-help' },
  deployed: { label: 'Went out', color: 'success', icon: 'i-lucide-rocket' },
  'not-shipped': { label: 'Did not ship', color: 'neutral', icon: 'i-lucide-circle-slash' },
}
const INSPECTION: Record<InspectionStatus, { label: string; color: 'success' | 'warning' | 'error' }> = {
  ok: { label: 'Inspection: all held', color: 'success' },
  warn: { label: 'Inspection: look at it', color: 'warning' },
  alert: { label: 'Inspection: something is wrong', color: 'error' },
  error: { label: 'Inspection could not run', color: 'error' },
}
const CHECK_ICON = { held: 'i-lucide-check', failed: 'i-lucide-x', skipped: 'i-lucide-minus' } as const
const CHECK_CLASS = { held: 'text-success', failed: 'text-error', skipped: 'text-muted' } as const

const isOpen = (t: TicketLine) => t.status !== 'done' && t.status !== 'merged'
const inspection = computed(() => props.deploy.inspection)
const notes = computed(() => props.deploy.notes)
const window_ = computed(() => `${props.deploy.base.slice(0, 7)}..${props.deploy.head.slice(0, 7)}`)
const spinning = (action: string) => props.busy === `${action}:${props.deploy.key}`
</script>

<template>
  <article class="rounded-lg border bg-elevated/30" :class="deploy.status === 'pending' ? 'border-warning/50' : 'border-default'" :aria-label="`${deploy.key} ${window_}`">
    <header class="flex flex-wrap items-center gap-x-3 gap-y-2 p-4">
      <button
        type="button"
        class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left"
        :aria-expanded="open"
        @click="open = !open"
      >
        <UIcon :name="open ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-4 shrink-0 text-muted" />
        <span class="font-mono font-semibold">{{ deploy.key }}</span>
        <span class="font-mono text-sm text-muted">{{ window_ }}</span>
        <UBadge :color="STATUS[deploy.status].color" variant="subtle" size="sm" :icon="STATUS[deploy.status].icon">{{ STATUS[deploy.status].label }}</UBadge>
        <UBadge v-if="deploy.verdict" :color="deploy.verdict === 'ship' ? 'success' : 'error'" variant="outline" size="sm">
          Audit: {{ deploy.verdict === 'ship' ? 'ship' : 'do not ship' }}
        </UBadge>
        <UBadge v-if="inspection?.running" color="info" variant="subtle" size="sm" icon="i-lucide-loader">Inspecting</UBadge>
        <UBadge v-else-if="inspection?.status" :color="INSPECTION[inspection.status].color" variant="subtle" size="sm">{{ INSPECTION[inspection.status].label }}</UBadge>
        <UBadge v-if="deploy.counts.dueOpen" color="warning" variant="outline" size="sm">{{ deploy.counts.dueOpen }} of {{ deploy.counts.due }} due open</UBadge>
        <span class="text-xs text-dimmed">{{ localStamp(deploy.answeredAt ?? deploy.createdAt) }}</span>
      </button>
      <div v-if="deploy.status === 'pending'" class="flex shrink-0 gap-2">
        <UButton size="sm" icon="i-lucide-rocket" :loading="spinning('mark')" @click="emit('answer', true)">It went out</UButton>
        <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-circle-slash" :disabled="spinning('mark')" @click="emit('answer', false)">It didn't ship</UButton>
      </div>
    </header>

    <div v-if="open" class="space-y-4 border-t border-default p-4 text-sm">
      <p v-if="deploy.summary" class="whitespace-pre-wrap">{{ deploy.summary }}</p>
      <p v-else-if="deploy.status === 'pending'" class="text-muted">The audit has not written its verdict onto this deploy yet.</p>
      <p v-if="deploy.note" class="whitespace-pre-wrap text-muted"><span class="font-medium text-default">Note:</span> {{ deploy.note }}</p>

      <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <NuxtLink v-if="deploy.reportDoc" :to="`/docs/${deploy.reportDoc}`" class="text-primary hover:underline">Audit report · {{ deploy.reportDoc }}</NuxtLink>
        <a v-if="deploy.gateUrl" :href="deploy.gateUrl" target="_blank" rel="noopener" class="text-primary hover:underline">Gate</a>
        <NuxtLink v-if="notes?.docKey" :to="`/docs/${notes.docKey}`" class="text-primary hover:underline">Release notes · {{ notes.docKey }}</NuxtLink>
      </div>

      <section v-if="deploy.filed.length" aria-label="Pre-deploy tickets this audit filed">
        <h4 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
          Filed by its audit · {{ deploy.counts.filedOpen }} of {{ deploy.counts.filed }} open
        </h4>
        <ul class="space-y-0.5">
          <li v-for="t in deploy.filed" :key="t.id" class="flex items-baseline gap-2">
            <UIcon :name="isOpen(t) ? 'i-lucide-circle' : 'i-lucide-circle-check'" class="size-3.5 shrink-0 translate-y-0.5" :class="isOpen(t) ? 'text-warning' : 'text-success'" />
            <NuxtLink :to="`/tickets/${t.key}`" class="shrink-0 whitespace-nowrap font-mono text-xs text-primary hover:underline">{{ t.key }}</NuxtLink>
            <span class="min-w-0 truncate" :class="isOpen(t) ? '' : 'text-muted'">{{ t.title }}</span>
          </li>
        </ul>
      </section>

      <section v-if="deploy.status === 'deployed'" aria-label="Post-deploy tickets due for this deploy">
        <h4 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
          Due after it went out · {{ deploy.counts.dueOpen }} of {{ deploy.counts.due }} open
        </h4>
        <p v-if="!deploy.dueTickets.length" class="text-muted">Nothing was waiting in Post-deploy when it went out.</p>
        <ul v-else class="space-y-0.5">
          <li v-for="t in deploy.dueTickets" :key="t.id" class="flex items-baseline gap-2">
            <UIcon :name="isOpen(t) ? 'i-lucide-circle' : 'i-lucide-circle-check'" class="size-3.5 shrink-0 translate-y-0.5" :class="isOpen(t) ? 'text-warning' : 'text-success'" />
            <NuxtLink :to="`/tickets/${t.key}`" class="shrink-0 whitespace-nowrap font-mono text-xs text-primary hover:underline">{{ t.key }}</NuxtLink>
            <span class="min-w-0 truncate" :class="isOpen(t) ? '' : 'text-muted'">{{ t.title }}</span>
            <UBadge v-if="t.type === 'verification'" color="neutral" variant="outline" size="xs">check</UBadge>
          </li>
        </ul>
      </section>

      <section v-if="deploy.status === 'deployed'" aria-label="Inspection">
        <h4 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Inspection</h4>
        <p v-if="inspection?.running" class="text-muted">A session is inspecting it (since {{ localStamp(inspection.running.startedAt) }}).</p>
        <template v-if="inspection?.reportedAt">
          <p class="whitespace-pre-wrap">{{ inspection.summary || 'No summary.' }}</p>
          <p v-if="inspection.live" class="mt-1 text-xs text-muted">
            Production was found running <span class="font-mono">{{ inspection.live.slice(0, 7) }}</span>
            <template v-if="!sameCommit(inspection.live, deploy.head)"> — not the commit marked here</template>.
          </p>
          <ul v-if="inspection.checks.length" class="mt-2 space-y-0.5">
            <li v-for="c in inspection.checks" :key="c.ticket" class="flex items-baseline gap-2">
              <UIcon :name="CHECK_ICON[c.result]" class="size-3.5 shrink-0 translate-y-0.5" :class="CHECK_CLASS[c.result]" />
              <NuxtLink :to="`/tickets/${c.ticket}`" class="shrink-0 whitespace-nowrap font-mono text-xs text-primary hover:underline">{{ c.ticket }}</NuxtLink>
              <span class="text-xs text-muted">{{ c.result }}</span>
              <span class="min-w-0">{{ c.note }}</span>
            </li>
          </ul>
        </template>
        <p v-else-if="!inspection?.running" class="text-muted">Not inspected yet.</p>
      </section>

      <section v-if="deploy.status === 'deployed'" aria-label="Release notes">
        <h4 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Release notes</h4>
        <p v-if="notes?.running" class="text-muted">A session is writing them (since {{ localStamp(notes.running.startedAt) }}).</p>
        <p v-if="notes?.reportedAt" class="whitespace-pre-wrap">{{ notes.summary || 'Written.' }}</p>
        <p v-else-if="!notes?.running" class="text-muted">Not written yet.</p>
      </section>

      <div class="flex flex-wrap gap-2 border-t border-default pt-3">
        <template v-if="deploy.status === 'deployed'">
          <UButton v-if="inspection?.running" size="xs" color="neutral" variant="outline" icon="i-lucide-square" :loading="spinning('inspect')" @click="emit('cancel-inspect')">Cancel inspection</UButton>
          <UButton v-else size="xs" color="neutral" variant="outline" icon="i-lucide-search-check" :loading="spinning('inspect')" @click="emit('inspect')">
            {{ inspection?.reportedAt ? 'Inspect again' : 'Inspect' }}
          </UButton>
          <UButton v-if="notes?.running" size="xs" color="neutral" variant="outline" icon="i-lucide-square" :loading="spinning('notes')" @click="emit('cancel-notes')">Cancel release notes</UButton>
          <UButton v-else size="xs" color="neutral" variant="outline" icon="i-lucide-scroll-text" :loading="spinning('notes')" @click="emit('notes')">
            {{ notes?.reportedAt ? 'Rewrite release notes' : 'Write release notes' }}
          </UButton>
        </template>
        <template v-if="newest && deploy.status !== 'pending'">
          <UButton v-if="deploy.status === 'not-shipped'" size="xs" color="neutral" variant="ghost" icon="i-lucide-rocket" @click="emit('answer', true)">It went out after all</UButton>
          <UButton v-else size="xs" color="neutral" variant="ghost" icon="i-lucide-circle-slash" @click="emit('answer', false)">It didn't ship after all</UButton>
        </template>
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-trash-2" class="ml-auto" :loading="spinning('delete')" @click="emit('remove')">Delete record</UButton>
      </div>
    </div>
  </article>
</template>
