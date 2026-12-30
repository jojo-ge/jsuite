<script setup lang="ts">
// File as ticket — retro backlog findings, one or several of one owner, become
// one task on a project the operator picks, in the codebase that owns them. The
// ticket carries each finding's detail, its proposed change and every project's
// evidence; finishing it is what marks them fixed. Starts nothing. See ~/utils/retroBacklog.ts.
import { keyList, retroTicketTargetBlocker, type RetroFindingView } from '~/utils/retroBacklog'
import { projectTypeLabel } from '~/utils/projectType'

const props = defineProps<{ findings: RetroFindingView[]; busy?: boolean }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ file: [body: { project: string; agency: 'afk' | 'hitl' }] }>()

const { projects } = useTracker()

/** The codebase that must fix them — the same one for all (the page offers no others together). */
const owner = computed(() => props.findings[0]?.owner)

// Where it can go: the codebase's projects whose tickets get worked and
// finish as plain tasks — the server's own rule (retroTicketTargetBlocker).
const targets = computed(() =>
  projects.value
    .filter((p) => p.repoPath === owner.value && !retroTicketTargetBlocker(p))
    .sort((a, b) => Number(a.hidden) - Number(b.hidden) || b.updatedAt.localeCompare(a.updatedAt)),
)
const items = computed(() => targets.value.map((p) => ({ label: `${p.key} · ${p.title} (${p.mode === 'todo' ? 'TODO list' : projectTypeLabel(p.mode)})`, value: p.key })))

const project = ref<string | undefined>()
const afk = ref(true)

watch(open, (isOpen) => {
  if (!isOpen) return
  afk.value = true
  // The last project one of their sightings came from, when it is still a target; else the first.
  const seen = props.findings.flatMap((f) => f.sightings).reverse().map((s) => s.projectKey)
  project.value = seen.find((k) => targets.value.some((p) => p.key === k)) ?? targets.value[0]?.key
})

function submit() {
  if (!project.value) return
  emit('file', { project: project.value, agency: afk.value ? 'afk' : 'hitl' })
}
</script>

<template>
  <UModal v-model:open="open" :title="`File ${keyList(findings.map((f) => f.key))} as ${findings.length > 1 ? 'one' : 'a'} ticket`" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div class="space-y-4">
        <div v-for="finding in findings" :key="finding.id" class="rounded-md border border-default bg-elevated/30 px-3 py-2">
          <p class="font-medium">{{ finding.title }}</p>
          <p class="mt-1 text-xs text-muted">
            <span class="font-mono">{{ finding.key }}</span> · seen in {{ finding.projects }} project{{ finding.projects === 1 ? '' : 's' }}: {{ finding.sightings.map((s) => s.projectKey).join(', ') }}
          </p>
        </div>
        <UFormField label="Project" :help="`One task is filed there with ${findings.length > 1 ? 'each' : 'the'} finding's detail, its change and each project's evidence.`">
          <USelect v-model="project" :items="items" value-key="value" class="w-full" :placeholder="`A project in the codebase that must fix ${findings.length > 1 ? 'them' : 'it'}`" :disabled="!items.length" />
        </UFormField>
        <p v-if="!items.length" class="text-sm text-muted">No open project in {{ owner }} to file {{ findings.length > 1 ? 'them' : 'it' }} on.</p>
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
