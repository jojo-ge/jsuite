<script setup lang="ts">
// File as ticket — one gate issue becomes a `bug` on a project the operator
// picks, in the issue's codebase, labelled `gate:issue`. The ticket carries
// the test, its file, the gate and the latest errors; finishing it is what
// marks the issue fixed. Pressed by hand only; starts nothing. See
// ~/utils/gateIssues.ts.
import { gateIssueTitle, gateTicketTargetBlocker, type GateIssueView } from '~/utils/gateIssues'
import { projectTypeLabel } from '~/utils/projectType'

const props = defineProps<{ issue: GateIssueView | null; busy?: boolean }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ file: [body: { project: string; agency: 'afk' | 'hitl' }] }>()

const { projects } = useTracker()

// Where it can go: the codebase's projects whose tickets get worked and finish as plain bugs — the server's own rule.
const targets = computed(() =>
  projects.value
    .filter((p) => p.repoPath === props.issue?.repo && !gateTicketTargetBlocker(p))
    .sort((a, b) => Number(a.hidden) - Number(b.hidden) || b.updatedAt.localeCompare(a.updatedAt)),
)
const items = computed(() => targets.value.map((p) => ({ label: `${p.key} · ${p.title} (${p.mode === 'todo' ? 'TODO list' : projectTypeLabel(p.mode)})`, value: p.key })))

const project = ref<string | undefined>()
const afk = ref(true)

watch(open, (isOpen) => {
  if (!isOpen) return
  afk.value = true
  // The project of its latest sighting, when it is still a target; else the first.
  const seen = [...(props.issue?.sightings ?? [])].reverse().map((s) => s.projectKey)
  project.value = seen.find((k) => targets.value.some((p) => p.key === k)) ?? targets.value[0]?.key
})

function submit() {
  if (!project.value) return
  emit('file', { project: project.value, agency: afk.value ? 'afk' : 'hitl' })
}
</script>

<template>
  <UModal v-model:open="open" :title="issue ? `File ${issue.key} as a ticket` : 'File as ticket'" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div v-if="issue" class="space-y-4">
        <div class="rounded-md border border-default bg-elevated/30 px-3 py-2">
          <p class="font-medium">{{ gateIssueTitle(issue) }}</p>
          <p class="mt-1 text-xs text-muted">
            <template v-if="issue.derived">{{ issue.derived.detail }} — the line is {{ issue.derived.threshold }}.</template>
            <template v-else>Seen {{ issue.seen }} time{{ issue.seen === 1 ? '' : 's' }}, {{ issue.reruns }} rerun{{ issue.reruns === 1 ? '' : 's' }} in all.</template>
          </p>
        </div>
        <UFormField label="Project" help="A bug is filed there with the test, its file, the gate and the latest errors.">
          <USelect v-model="project" :items="items" value-key="value" class="w-full" placeholder="A project in this codebase" :disabled="!items.length" />
        </UFormField>
        <p v-if="!items.length" class="text-sm text-muted">No open project in this codebase to file it on.</p>
        <USwitch v-model="afk" :label="afk ? 'AFK — agents pick it up' : 'HITL — a human looks first'" />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
        <UButton icon="i-lucide-ticket-plus" :loading="busy" :disabled="!project" @click="submit">File as ticket</UButton>
      </div>
    </template>
  </UModal>
</template>
