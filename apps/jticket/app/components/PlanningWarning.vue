<script setup lang="ts">
// A build whose open tickets are mostly planning — research, decision and
// Figure-out work — says so, and offers to copy them up into a new plan or
// research project (POST /api/projects/:id/planning/copy). It only warns:
// nothing here holds a run, a dispatch or a merge. See ~/utils/planningWork.ts.
import type { Project, Ticket } from '~/composables/useTracker'
import { planningCopyTitle, planningWarning, planningWarningText, type PlanningCopyResult as Result, type PlanningTarget } from '~/utils/planningWork'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()

const toast = useToast()
const router = useRouter()
const { refresh: refreshTracker } = useTracker()

const warning = computed(() => planningWarning(props.tickets))
const alreadyCopied = computed(() => warning.value.planning.length - warning.value.copyable.length)
const byKey = computed(() => new Map(props.tickets.map((t) => [t.key, t])))

const open = ref(false)
const to = ref<PlanningTarget>('plan')
const title = ref('')
const titleEdited = ref(false)
const outcome = ref('')
const skipped = ref(new Set<string>())
const copying = ref(false)

function openCopy() {
  to.value = 'plan'
  titleEdited.value = false
  title.value = planningCopyTitle(props.project, 'plan')
  outcome.value = ''
  skipped.value = new Set()
  open.value = true
}
watch(to, (t) => {
  if (!titleEdited.value) title.value = planningCopyTitle(props.project, t)
})

const picked = computed(() => warning.value.copyable.filter((k) => !skipped.value.has(k)))
const canCopy = computed(() => picked.value.length > 0 && !!title.value.trim())

function toggle(key: string, on: boolean | 'indeterminate') {
  const next = new Set(skipped.value)
  if (on === true) next.delete(key)
  else next.add(key)
  skipped.value = next
}

async function copy() {
  if (!canCopy.value) return
  copying.value = true
  try {
    const res = await $fetch<Result>(`/api/projects/${props.project.key}/planning/copy`, {
      method: 'POST',
      body: { to: to.value, ticketKeys: picked.value, title: title.value.trim(), ...(to.value === 'research' ? { outcome: outcome.value.trim() } : {}) },
    })
    open.value = false
    const made = res.project
    toast.add({
      title: made ? `Copied ${res.sent.length} ticket${res.sent.length === 1 ? '' : 's'} to the new ${made.mode} ${made.key}` : 'Nothing to copy — no project was made',
      description: made ? `${made.title} — the originals stay here until you close them.` : '',
      color: made ? 'success' : 'warning',
      icon: 'i-lucide-copy',
      actions: made ? [{ label: `Open ${made.key}`, onClick: () => { router.push(made.url) } }] : [],
    })
  } catch (err) {
    toast.add({ title: 'Could not copy the tickets', description: herdrErrorText(err), color: 'error', icon: 'i-lucide-triangle-alert' })
  } finally {
    copying.value = false
    await refreshTracker().catch(() => {})
  }
}
</script>

<template>
  <UAlert
    v-if="warning.warn"
    class="mb-4"
    color="warning"
    variant="subtle"
    icon="i-lucide-compass"
    title="This build is mostly planning"
  >
    <template #description>
      <p>
        {{ planningWarningText(warning) }} — work for a plan or research project, not a build.
        <template v-if="alreadyCopied">
          {{ alreadyCopied }} already copied up: close {{ alreadyCopied === 1 ? 'it' : 'them' }} here once {{ alreadyCopied === 1 ? 'it is' : 'they are' }} worked there.
        </template>
        Nothing is held: runs and dispatches go on as usual.
      </p>
      <UButton v-if="warning.copyable.length" class="mt-2" size="xs" color="warning" variant="soft" icon="i-lucide-copy" @click="openCopy">
        Copy {{ warning.copyable.length }} into a plan or research project
      </UButton>
    </template>
  </UAlert>

  <UModal v-model:open="open" :title="`Copy ${project.key}'s planning tickets up`" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div class="flex flex-col gap-4 text-sm">
        <p class="text-xs text-muted">
          This makes a new project in this build's codebase and copies each ticket you pick onto it, with a link back. The
          originals stay on this build, marked as copied, so they are never copied twice — close them here once the new
          project has them. Nothing is started.
        </p>
        <div class="grid grid-cols-2 gap-2">
          <button
            v-for="t in (['plan', 'research'] as const)"
            :key="t"
            type="button"
            class="rounded-md border px-3 py-2 text-left transition-colors"
            :class="to === t ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated/50'"
            :aria-pressed="to === t"
            @click="to = t"
          >
            <span class="block font-medium">{{ t === 'plan' ? 'Plan' : 'Research' }}</span>
            <span class="block text-xs text-muted">
              {{ t === 'plan' ? 'Decisions worked into a ticket plan; tickets keep their type.' : 'One research question per ticket, each worked into findings.' }}
            </span>
          </button>
        </div>
        <UFormField :label="`New ${to} project`">
          <UInput v-model="title" icon="i-lucide-folder-plus" class="w-full" @update:model-value="titleEdited = true" />
        </UFormField>
        <UFormField v-if="to === 'research'" label="Outcome instruction" help="What the research should end in. You can set it later on the project.">
          <UTextarea v-model="outcome" class="w-full" :rows="2" placeholder="e.g. a plan for the build, or a summary of the options" />
        </UFormField>
        <div class="space-y-1">
          <p class="text-xs font-semibold text-muted">{{ picked.length }} of {{ warning.copyable.length }} ticket{{ warning.copyable.length === 1 ? '' : 's' }}</p>
          <ul class="max-h-72 divide-y divide-default overflow-y-auto rounded-lg border border-default">
            <li v-for="key in warning.copyable" :key="key" class="flex items-center gap-2 px-3 py-1.5">
              <UCheckbox :model-value="!skipped.has(key)" :aria-label="`Copy ${key}`" @update:model-value="(on) => toggle(key, on)" />
              <NuxtLink :to="`/tickets/${key}`" class="shrink-0 font-mono text-xs text-muted hover:text-primary">{{ key }}</NuxtLink>
              <span class="min-w-0 flex-1 truncate" :title="byKey.get(key)?.title">{{ byKey.get(key)?.title }}</span>
              <UBadge color="neutral" variant="outline" size="sm">{{ byKey.get(key)?.type }}</UBadge>
            </li>
          </ul>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
        <UButton icon="i-lucide-copy" :disabled="!canCopy" :loading="copying" @click="copy">
          Copy {{ picked.length }} to a new {{ to }} project
        </UButton>
      </div>
    </template>
  </UModal>
</template>
