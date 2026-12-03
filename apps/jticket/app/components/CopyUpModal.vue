<script setup lang="ts">
// Copy up: picked build tickets copied into a new or existing plan (as
// Figure-out tickets) or research project (as research questions) —
// POST /api/projects/:id/planning/copy. Opened from the build's planning
// warning (PlanningWarning.vue) and from the board's ticked cards
// (TicketBoard.vue). Nothing on the build changes: the copies record where
// they came from, and the plan's last step amends each original still open
// with the decision that covers it. See ~/utils/planningWork.ts.
import type { Project, Ticket } from '~/composables/useTracker'
import { copyTargetProblem, isPlanningTarget, planningCopyTitle, type PlanningCopyResult as Result, type PlanningTarget } from '~/utils/planningWork'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ copied: [result: Result] }>()

const toast = useToast()
const router = useRouter()
const { projects, refresh: refreshTracker } = useTracker()

// Where to: a new plan, a new research project, or an existing one of either.
type Dest = PlanningTarget | 'existing'
const dest = ref<Dest>('plan')
const targetKey = ref('')
const title = ref('')
const titleEdited = ref(false)
const outcome = ref('')
const skipped = ref(new Set<string>())
const copying = ref(false)

// Plan and research projects in the build's codebase that can take copies.
const targets = computed(() =>
  projects.value
    .filter((p) => !copyTargetProblem(p, props.project))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
)
const targetItems = computed(() => targets.value.map((p) => ({ label: `${p.key} · ${p.title}`, value: p.key, icon: p.mode === 'plan' ? 'i-lucide-map' : 'i-lucide-telescope' })))
const target = computed(() => targets.value.find((p) => p.key === targetKey.value) ?? null)
const to = computed<PlanningTarget | null>(() => {
  if (dest.value !== 'existing') return dest.value
  const mode = target.value?.mode
  return isPlanningTarget(mode) ? mode : null
})

watch(open, (o) => {
  if (!o) return
  dest.value = 'plan'
  targetKey.value = targets.value[0]?.key ?? ''
  titleEdited.value = false
  title.value = planningCopyTitle(props.project, 'plan')
  outcome.value = ''
  skipped.value = new Set()
})
watch(dest, (d) => {
  if (d !== 'existing' && !titleEdited.value) title.value = planningCopyTitle(props.project, d)
})

const picked = computed(() => props.tickets.filter((t) => !skipped.value.has(t.key)).map((t) => t.key))
const canCopy = computed(() => picked.value.length > 0 && (dest.value === 'existing' ? !!target.value : !!title.value.trim()))

function toggle(key: string, on: boolean | 'indeterminate') {
  const next = new Set(skipped.value)
  if (on === true) next.delete(key)
  else next.add(key)
  skipped.value = next
}

const DESTS: Array<{ value: Dest; label: string; hint: string }> = [
  { value: 'plan', label: 'New plan', hint: 'Each ticket a Figure-out, grilled into a decision doc.' },
  { value: 'research', label: 'New research', hint: 'Each ticket one research question, worked into findings.' },
  { value: 'existing', label: 'Existing project', hint: 'A plan or research project in this codebase.' },
]

async function copy() {
  if (!canCopy.value) return
  copying.value = true
  try {
    const body =
      dest.value === 'existing'
        ? { project: target.value!.key, ticketKeys: picked.value }
        : { to: dest.value, ticketKeys: picked.value, title: title.value.trim(), ...(dest.value === 'research' ? { outcome: outcome.value.trim() } : {}) }
    const res = await $fetch<Result>(`/api/projects/${props.project.key}/planning/copy`, { method: 'POST', body })
    open.value = false
    emit('copied', res)
    const made = res.project
    const skippedNote = [res.already.length ? `${res.already.length} copied up already` : '', res.refused.length ? `${res.refused.length} refused (${res.refused.map((r) => `${r.key}: ${r.why}`).join('; ')})` : '']
      .filter(Boolean)
      .join(' · ')
    toast.add({
      title: made
        ? `Copied ${res.sent.length} ticket${res.sent.length === 1 ? '' : 's'} to ${made.created ? `the new ${made.mode}` : made.mode} ${made.key}`
        : 'Nothing to copy — no project was made',
      description: [made ? `${made.title} — the originals stay here, unchanged.` : '', skippedNote].filter(Boolean).join(' '),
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
  <UModal v-model:open="open" :title="`Copy ${project.key}'s tickets up`" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div class="flex flex-col gap-4 text-sm">
        <p class="text-xs text-muted">
          Each ticket you pick is copied, with a link back, into a plan (as a Figure-out) or a research project (as a research
          question). Nothing on this build changes — no status, blocker or label — and a run in progress carries on. When the
          plan's last step runs, it amends each original still open with the decision that covers it.
        </p>
        <div class="grid grid-cols-3 gap-2">
          <button
            v-for="d in DESTS"
            :key="d.value"
            type="button"
            class="rounded-md border px-3 py-2 text-left transition-colors disabled:opacity-50"
            :class="dest === d.value ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated/50'"
            :aria-pressed="dest === d.value"
            :disabled="d.value === 'existing' && !targets.length"
            @click="dest = d.value"
          >
            <span class="block font-medium">{{ d.label }}</span>
            <span class="block text-xs text-muted">{{ d.value === 'existing' && !targets.length ? 'None in this codebase yet.' : d.hint }}</span>
          </button>
        </div>
        <UFormField v-if="dest === 'existing'" label="Copy into">
          <USelect v-model="targetKey" :items="targetItems" value-key="value" class="w-full" placeholder="A plan or research project" />
        </UFormField>
        <template v-else>
          <UFormField :label="`New ${dest} project`">
            <UInput v-model="title" icon="i-lucide-folder-plus" class="w-full" @update:model-value="titleEdited = true" />
          </UFormField>
          <UFormField v-if="dest === 'research'" label="Outcome instruction" help="What the research should end in. You can set it later on the project.">
            <UTextarea v-model="outcome" class="w-full" :rows="2" placeholder="e.g. a plan for the build, or a summary of the options" />
          </UFormField>
        </template>
        <div class="space-y-1">
          <p class="text-xs font-semibold text-muted">
            {{ picked.length }} of {{ tickets.length }} ticket{{ tickets.length === 1 ? '' : 's' }}<template v-if="to"> — each becomes {{ to === 'plan' ? 'a Figure-out' : 'a research question' }}</template>
          </p>
          <ul class="max-h-72 divide-y divide-default overflow-y-auto rounded-lg border border-default">
            <li v-for="t in tickets" :key="t.key" class="flex items-center gap-2 px-3 py-1.5">
              <UCheckbox :model-value="!skipped.has(t.key)" :aria-label="`Copy ${t.key}`" @update:model-value="(on) => toggle(t.key, on)" />
              <NuxtLink :to="`/tickets/${t.key}`" class="shrink-0 font-mono text-xs text-muted hover:text-primary">{{ t.key }}</NuxtLink>
              <span class="min-w-0 flex-1 truncate" :title="t.title">{{ t.title }}</span>
              <UBadge color="neutral" variant="outline" size="sm">{{ t.type }}</UBadge>
            </li>
          </ul>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
        <UButton icon="i-lucide-copy" :disabled="!canCopy" :loading="copying" @click="copy">
          Copy {{ picked.length }} to {{ dest === 'existing' ? (target?.key ?? 'a project') : `a new ${dest} project` }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
