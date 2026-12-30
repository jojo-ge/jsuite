<script setup lang="ts">
// File as ticket — one retro backlog finding becomes a task on a project the
// operator picks, in the codebase that owns the finding. The ticket carries the
// finding's detail, its proposed change and every project's evidence; finishing
// it is what marks the finding fixed. Starts nothing. See ~/utils/retroBacklog.ts.
import { retroTicketTargetBlocker, type RetroFindingView } from '~/utils/retroBacklog'
import { projectTypeLabel } from '~/utils/projectType'

const props = defineProps<{ finding: RetroFindingView | null; busy?: boolean }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ file: [body: { project: string; agency: 'afk' | 'hitl' }] }>()

const { projects } = useTracker()

// Where it can go: the codebase's projects whose tickets get worked and
// finish as plain tasks — the server's own rule (retroTicketTargetBlocker).
const targets = computed(() =>
  projects.value
    .filter((p) => p.repoPath === props.finding?.owner && !retroTicketTargetBlocker(p))
    .sort((a, b) => Number(a.hidden) - Number(b.hidden) || b.updatedAt.localeCompare(a.updatedAt)),
)
const items = computed(() => targets.value.map((p) => ({ label: `${p.key} · ${p.title} (${p.mode === 'todo' ? 'TODO list' : projectTypeLabel(p.mode)})`, value: p.key })))

const project = ref<string | undefined>()
const afk = ref(true)

watch(open, (isOpen) => {
  if (!isOpen) return
  afk.value = true
  // The last project one of its sightings came from, when it is still a target; else the first.
  const seen = [...(props.finding?.sightings ?? [])].reverse().map((s) => s.projectKey)
  project.value = seen.find((k) => targets.value.some((p) => p.key === k)) ?? targets.value[0]?.key
})

function submit() {
  if (!project.value) return
  emit('file', { project: project.value, agency: afk.value ? 'afk' : 'hitl' })
}
</script>

<template>
  <UModal v-model:open="open" :title="finding ? `File ${finding.key} as a ticket` : 'File as ticket'" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div v-if="finding" class="space-y-4">
        <div class="rounded-md border border-default bg-elevated/30 px-3 py-2">
          <p class="font-medium">{{ finding.title }}</p>
          <p class="mt-1 text-xs text-muted">
            Seen in {{ finding.projects }} project{{ finding.projects === 1 ? '' : 's' }}: {{ finding.sightings.map((s) => s.projectKey).join(', ') }}
          </p>
        </div>
        <UFormField label="Project" help="A task is filed there with the finding's detail, its change and each project's evidence.">
          <USelect v-model="project" :items="items" value-key="value" class="w-full" placeholder="A project in the codebase that must fix it" :disabled="!items.length" />
        </UFormField>
        <p v-if="!items.length" class="text-sm text-muted">No open project in {{ finding.owner }} to file it on.</p>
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
