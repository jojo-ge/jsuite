<script setup lang="ts">
// The strip on a codebase's standing Pre-deploy or Post-deploy project: what
// the list is for, where its deploys are, and — on Post-deploy — which open
// tickets are due for a deploy that already went out (they hold the next
// audit) and which wait for the next one. See ~/utils/deploys.ts.
import type { Project, Ticket } from '~/composables/useTracker'
import { STANDING_META, dueFor, type DeploysSnapshot } from '~/utils/deploys'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()

const { revision } = useLiveStatus()
const snapshot = ref<DeploysSnapshot | null>(null)
async function load() {
  const repo = props.project.repoPath || props.project.repo
  if (!repo) return void (snapshot.value = null)
  try {
    snapshot.value = await $fetch<DeploysSnapshot>('/api/deploys', { query: { repo } })
  } catch {
    /* the strip keeps what it had */
  }
}
onMounted(load)
watch(revision, load)

const which = computed(() => props.project.standing!)
const meta = computed(() => STANDING_META[which.value])
const open = computed(() => props.tickets.filter((t) => t.status !== 'done' && t.status !== 'merged'))
const deploys = computed(() => snapshot.value?.deploys ?? [])
// Post-deploy: each open ticket with the deploy it is due for ('' = it waits for the next one).
const due = computed(() => (which.value === 'postdeploy' ? open.value.map((t) => ({ key: t.key, deploy: dueFor(t, deploys.value) })).filter((t) => t.deploy) : []))
// The first few by key; Deploys lists them all under their deploy.
const dueShown = computed(() => due.value.slice(0, 8))
const waiting = computed(() => (which.value === 'postdeploy' ? open.value.length - due.value.length : 0))
const reproduce = computed(() => open.value.filter((t) => isReproduction(t)).length)
const pending = computed(() => snapshot.value?.pending ?? '')
</script>

<template>
  <div class="mb-4 flex flex-wrap items-start gap-3 rounded-lg border border-default bg-elevated/30 px-4 py-3 text-sm" role="status">
    <UIcon :name="meta.icon" class="mt-0.5 size-5 shrink-0 text-primary" />
    <div class="min-w-0 flex-1 space-y-1">
      <p>
        <span class="font-medium">{{ meta.title }} — a standing project.</span>
        <span class="text-muted"> {{ meta.blurb }} Tickets come and go; it is never marked done.</span>
      </p>
      <p v-if="which === 'predeploy'" class="text-muted">
        <template v-if="reproduce">{{ reproduce }} open ticket{{ reproduce === 1 ? ' is' : 's are' }} labelled <code>reproduce</code>: dispatch {{ reproduce === 1 ? 'it' : 'them' }} from the board, and a run never takes {{ reproduce === 1 ? 'it' : 'them' }}. </template>
        <template v-if="pending">{{ pending }} is audited and waiting for your answer.</template>
      </p>
      <p v-else class="text-muted">
        <template v-if="due.length">
          <span class="font-medium text-warning">{{ due.length }} due</span> — open since a deploy that went out, so the next audit waits on {{ due.length === 1 ? 'it' : 'them' }}:
          <template v-for="(t, i) in dueShown" :key="t.key">
            <NuxtLink :to="`/tickets/${t.key}`" class="font-mono text-primary hover:underline">{{ t.key }}</NuxtLink>
            <span class="text-dimmed"> ({{ t.deploy }})</span><template v-if="i < dueShown.length - 1">, </template>
          </template><template v-if="due.length > dueShown.length"> and {{ due.length - dueShown.length }} more</template>.
        </template>
        <template v-if="waiting"> {{ waiting }} wait{{ waiting === 1 ? 's' : '' }} for the next deploy and hold{{ waiting === 1 ? 's' : '' }} nothing until it is marked.</template>
        <template v-if="!due.length && !waiting">Nothing is open here.</template>
      </p>
    </div>
    <UButton to="/deploys" size="xs" color="neutral" variant="outline" icon="i-lucide-rocket">Deploys</UButton>
  </div>
</template>
