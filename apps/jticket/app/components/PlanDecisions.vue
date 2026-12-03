<script setup lang="ts">
// A plan's decisions on its Overview: one row per Figure-out ticket, the
// ticket beside the decision doc its grilling ended in — or "no decision doc
// yet" while it is open (planDecisionRows, ~/utils/decisionDocs.ts). The doc
// opens in the project's Docs tab, the ticket in its modal.
import type { Doc, Project, Ticket } from '~/composables/useTracker'
import { planDecisionRows } from '~/utils/decisionDocs'

const props = defineProps<{ project: Project; tickets: Ticket[]; docs: Doc[] }>()
const emit = defineEmits<{ 'open-ticket': [ticket: Ticket] }>()

const rows = computed(() => planDecisionRows(props.project, props.tickets, props.docs, (s) => isFinished(s as Ticket['status'])))
const made = computed(() => rows.value.filter((r) => r.doc).length)

function openTicket(id: string) {
  const t = props.tickets.find((x) => x.id === id)
  if (t) emit('open-ticket', t)
}
</script>

<template>
  <section class="max-w-3xl space-y-2">
    <div class="flex items-center gap-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Decisions</h2>
      <span class="text-xs text-muted">{{ made }} of {{ rows.length }} Figure-out {{ rows.length === 1 ? 'ticket' : 'tickets' }} decided</span>
    </div>
    <p v-if="!rows.length" class="text-sm text-muted">
      No Figure-out tickets yet — each one is a feature's decisions, grilled in one sitting into a decision doc here.
    </p>
    <ul v-else class="divide-y divide-default/60 overflow-hidden rounded-lg border border-default">
      <li v-for="r in rows" :key="r.ticketId" class="flex items-center gap-3 px-3 py-2 text-sm">
        <button type="button" class="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline" @click="openTicket(r.ticketId)">
          <UIcon :name="r.finished ? 'i-lucide-circle-check' : 'i-lucide-circle-dashed'" class="size-4 shrink-0" :class="r.finished ? 'text-success' : 'text-muted'" />
          <span class="w-16 shrink-0 font-mono text-xs text-muted">{{ r.ticketKey }}</span>
          <span class="truncate">{{ r.ticketTitle }}</span>
        </button>
        <NuxtLink
          v-if="r.doc"
          :to="`/projects/${project.key}?tab=docs&doc=${r.doc.docKey}`"
          class="flex min-w-0 max-w-[50%] shrink-0 items-center gap-1.5 text-primary hover:underline"
        >
          <UIcon name="i-lucide-file-check" class="size-4 shrink-0" />
          <span class="font-mono text-xs">{{ r.doc.docKey }}</span>
          <span class="truncate">{{ r.doc.title }}</span>
        </NuxtLink>
        <span v-else class="shrink-0 text-xs text-muted">no decision doc yet</span>
      </li>
    </ul>
  </section>
</template>
