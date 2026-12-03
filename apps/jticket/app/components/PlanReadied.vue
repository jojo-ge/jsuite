<script setup lang="ts">
// The plan's last step, on its Ticket plan tab: what Approve readied for each
// build (app/utils/planReady.ts) — its integration branch and what it stacks
// on, its slot and worktree connect, the ADRs on each build that starts now
// (each one's commit and push) —
// and, build by build, what didn't get readied and why. Ready again reruns it
// (cuts what has no branch, dispatches the session again); Cancel closes the
// session while it is out.
import { adrsOf, type PlanReady, type ReadyBuild, type ReadyIssue } from '~/utils/planReady'

const props = defineProps<{ project: { id: string; key: string }; ready: PlanReady; issues: ReadyIssue[] }>()
const emit = defineEmits<{ changed: [] }>()

const toast = useToast()
const busy = ref<'' | 'again' | 'cancel'>('')
const fail = (title: string, err: any) => toast.add({ title, description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error', icon: 'i-lucide-triangle-alert' })

const running = computed(() => !!props.ready.session)
const issuesOf = (key: string) => props.issues.filter((i) => i.key === key)
const planIssues = computed(() => props.issues.filter((i) => !i.key || !props.ready.builds.some((b) => b.key === i.key)))

const CUT = {
  cut: { label: 'cut', color: 'success', icon: 'i-lucide-git-branch-plus' },
  adopted: { label: 'adopted', color: 'success', icon: 'i-lucide-git-branch' },
  already: { label: 'had one', color: 'neutral', icon: 'i-lucide-git-branch' },
  failed: { label: 'not cut', color: 'error', icon: 'i-lucide-git-branch' },
  skipped: { label: 'not cut', color: 'warning', icon: 'i-lucide-git-branch' },
} as const

function slotText(b: ReadyBuild): string {
  if (!b.startsNow) return `gets its slot when you move on into it (after ${b.upstream})`
  if (!b.slot) return running.value ? 'slot: asked last, in the session' : 'slot: not asked'
  if (!b.slot.value) return `no slot yet — ${b.slot.why}`
  return `slot ${b.slot.value}`
}
function adrText(b: ReadyBuild): string {
  const a = adrsOf(props.ready, b.key)
  if (!a) return b.upstream && props.ready.adrs.length ? `ADRs come in from ${b.upstream} on Sync` : ''
  const n = `${a.files.length} ADR${a.files.length === 1 ? '' : 's'}`
  if (!a.commit && a.why) return `${n} not committed`
  return [n, a.commit ? a.commit.slice(0, 7) : 'already there', a.pushed ? 'pushed' : 'not pushed'].join(' · ')
}
function connectText(b: ReadyBuild): string {
  if (!b.connect) return ''
  return b.connect.dispatched ? 'worktree connecting' : `not connected — ${b.connect.why}`
}

async function again() {
  if (!window.confirm('Ready the builds again? Builds with no branch are cut, and a session writes the ADRs and asks for the slots again. Branches, ADRs and slots already there stay.')) return
  busy.value = 'again'
  try {
    await $fetch(`/api/projects/${props.project.id}/ticket-plan/ready`, { method: 'POST', body: {} })
    toast.add({ title: 'Readying the builds', description: 'A session is writing the ADRs in herdr — it asks you for the slots last.', icon: 'i-lucide-rocket' })
  } catch (err) {
    fail('Ready the builds', err)
  } finally {
    busy.value = ''
    emit('changed')
  }
}
async function cancel() {
  if (!window.confirm('Cancel the readying session? Its herdr pane is closed; branches, ADRs and slots already done stay.')) return
  busy.value = 'cancel'
  try {
    await $fetch(`/api/projects/${props.project.id}/ticket-plan/ready`, { method: 'DELETE' })
  } catch (err) {
    fail('Ready the builds', err)
  } finally {
    busy.value = ''
    emit('changed')
  }
}
</script>

<template>
  <section class="rounded-lg border px-4 py-3" :class="issues.length ? 'border-warning/50' : 'border-default'">
    <div class="flex flex-wrap items-center gap-2">
      <UIcon name="i-lucide-rocket" class="size-4 text-muted" />
      <span class="font-medium">Readied builds</span>
      <UBadge v-if="running" color="primary" variant="subtle" size="sm" icon="i-lucide-loader-circle" :ui="{ leadingIcon: 'animate-spin' }">Session readying</UBadge>
      <UBadge v-else-if="ready.finishedAt && !issues.length" color="success" variant="subtle" size="sm" icon="i-lucide-circle-check">Ready to start</UBadge>
      <UBadge v-else-if="issues.length" color="warning" variant="subtle" size="sm" icon="i-lucide-triangle-alert">{{ issues.length }} not readied</UBadge>
      <span class="text-xs text-muted">since {{ new Date(ready.startedAt).toLocaleString() }}</span>
      <div class="ml-auto flex items-center gap-2">
        <UButton v-if="running" icon="i-lucide-x" color="neutral" variant="soft" size="xs" :loading="busy === 'cancel'" :disabled="!!busy" @click="cancel">Cancel</UButton>
        <UButton v-else icon="i-lucide-refresh-cw" color="neutral" variant="soft" size="xs" :loading="busy === 'again'" :disabled="!!busy" @click="again">Ready again</UButton>
      </div>
    </div>
    <p class="mt-1 text-xs text-muted">
      Approve cuts each build's integration branch — the first on the default branch, later ones stacked on the build before them — then one session
      writes an ADR per decision doc onto each build that starts now and, last, asks you for a slot for each build that can start now.
    </p>

    <ul class="mt-3 divide-y divide-default">
      <li v-for="b in ready.builds" :key="b.projectId" class="space-y-1 py-2">
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <NuxtLink :to="`/projects/${b.key}`" class="font-mono text-xs hover:underline">{{ b.key }}</NuxtLink>
          <span>{{ b.title }}</span>
          <UBadge :color="CUT[b.cut].color" variant="subtle" size="sm" :icon="CUT[b.cut].icon">{{ CUT[b.cut].label }}</UBadge>
          <span v-if="b.branch" class="font-mono text-xs text-muted">{{ b.branch }}</span>
          <span class="text-xs text-muted">{{ b.upstream ? `stacked on ${b.upstream}` : 'on the default branch' }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <span class="flex items-center gap-1"><UIcon name="i-lucide-server" class="size-3" />{{ slotText(b) }}</span>
          <span v-if="connectText(b)" class="flex items-center gap-1"><UIcon name="i-lucide-folder-git-2" class="size-3" />{{ connectText(b) }}</span>
          <span v-if="adrText(b)" class="flex items-center gap-1"><UIcon name="i-lucide-scale" class="size-3" />{{ adrText(b) }}</span>
        </div>
        <ul v-if="issuesOf(b.key).length" class="space-y-0.5 text-xs text-warning">
          <li v-for="(i, n) in issuesOf(b.key)" :key="n" class="flex items-start gap-1.5"><UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0" />{{ i.message }}</li>
        </ul>
      </li>
    </ul>

    <ul v-if="planIssues.length" class="mt-2 space-y-0.5 text-xs text-warning">
      <li v-for="(i, n) in planIssues" :key="n" class="flex items-start gap-1.5"><UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0" />{{ i.key ? `${i.key}: ` : '' }}{{ i.message }}</li>
    </ul>
    <p v-if="ready.summary" class="mt-2 whitespace-pre-line text-sm">{{ ready.summary }}</p>
  </section>
</template>
