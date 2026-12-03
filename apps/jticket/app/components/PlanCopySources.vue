<script setup lang="ts">
// A plan's sources, on its Ticket plan tab: the build tickets still open that
// its tickets were copied up from (Copy up, ~/utils/planningWork.ts), each
// with its copy here and the decision doc that covers it. The plan's last
// step — the readying session (~/utils/planReady.ts) — amends each with that
// decision; this shows which it has. A plan with no builds of its own to
// ready gets the step from here (Amend now), and so does a source copied in
// after the last readying started — it was not on that readying's list.
import type { PlanCopySource } from '~/utils/planningWork'
import type { PlanReady } from '~/utils/planReady'

const props = defineProps<{ project: { id: string; key: string }; sources: PlanCopySource[]; ready: PlanReady | null }>()
const emit = defineEmits<{ changed: [] }>()

const toast = useToast()
const busy = ref(false)
const amendedAt = computed(() => new Map((props.ready?.amended ?? []).map((a) => [a.ticketId, a])))
const running = computed(() => !!props.ready?.session)
// Offered while no session is out and some source here was never amended.
const canAmend = computed(() => !running.value && props.sources.some((s) => !amendedAt.value.has(s.ticketId)))

async function amendNow() {
  if (!window.confirm('Run the plan\'s last step now? One session amends each build ticket listed here with the decision that covers it — and readies any approved build of this plan too.')) return
  busy.value = true
  try {
    await $fetch(`/api/projects/${props.project.id}/ticket-plan/ready`, { method: 'POST', body: {} })
    toast.add({ title: 'Amending the build tickets', description: 'A session in herdr reads each decision and amends its build ticket.', icon: 'i-lucide-copy' })
  } catch (err) {
    toast.add({ title: 'Could not start the last step', description: herdrErrorText(err), color: 'error', icon: 'i-lucide-triangle-alert' })
  } finally {
    busy.value = false
    emit('changed')
  }
}
</script>

<template>
  <section class="rounded-lg border border-default px-4 py-3">
    <div class="flex flex-wrap items-center gap-2">
      <UIcon name="i-lucide-copy" class="size-4 text-muted" />
      <span class="font-medium">Copied up from builds</span>
      <span class="text-xs text-muted">{{ sources.length }} build ticket{{ sources.length === 1 ? '' : 's' }} still open</span>
      <UButton v-if="canAmend" class="ml-auto" icon="i-lucide-pen-line" color="neutral" variant="soft" size="xs" :loading="busy" :disabled="busy" @click="amendNow">Amend now</UButton>
    </div>
    <p class="mt-1 text-xs text-muted">
      The plan's last step amends each with the decision that covers it — a comment linking the decision doc, the description rewritten where the decision
      changes the work. Their status, labels and blockers stay as they are.
    </p>
    <ul class="mt-2 divide-y divide-default">
      <li v-for="s in sources" :key="s.ticketId" class="flex flex-wrap items-center gap-2 py-1.5 text-sm">
        <NuxtLink :to="`/tickets/${s.ticketKey}`" class="font-mono text-xs hover:underline">{{ s.ticketKey }}</NuxtLink>
        <span class="min-w-0 truncate">{{ s.title }}</span>
        <span class="text-xs text-muted">on {{ s.buildKey }} · copied as</span>
        <NuxtLink :to="`/tickets/${s.copy.ticketKey}`" class="font-mono text-xs text-muted hover:underline">{{ s.copy.ticketKey }}</NuxtLink>
        <UBadge v-if="s.doc" color="neutral" variant="outline" size="sm" :to="`/docs/${s.doc.docKey}`" icon="i-lucide-scale">{{ s.doc.docKey }}</UBadge>
        <span v-else class="text-xs text-muted">no decision yet</span>
        <UBadge v-if="amendedAt.get(s.ticketId)" class="ml-auto" color="success" variant="subtle" size="sm" icon="i-lucide-circle-check">
          amended{{ amendedAt.get(s.ticketId)!.described ? ' · rewritten' : '' }}
        </UBadge>
        <UBadge v-else-if="running" class="ml-auto" color="primary" variant="subtle" size="sm">being amended</UBadge>
      </li>
    </ul>
  </section>
</template>
