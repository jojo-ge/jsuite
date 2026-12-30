<script setup lang="ts">
// The project page's Retro tab: the retro Mark done launches, and what it
// reported. One session on the global /retro skill reads the sessions jTicket
// ran for the project and posts findings back — changes to the agents'
// environment (pointers, checks, standards, steering files, tooling), most
// severe first. They are kept on project.retro; a rerun replaces them when
// its report lands.
import type { Project } from '~/composables/useTracker'
import { RETRO_CATEGORY_META, RETRO_SEVERITIES, retroBlocker, type RetroFinding, type RetroSeverity } from '~/utils/projectDone'
import type { RetroFindingView } from '~/utils/retroBacklog'

const props = defineProps<{ project: Project }>()
const { busy, runRetro, cancelRetro } = useProjectDone()
const toast = useToast()

const retro = computed(() => props.project.retro ?? null)
const findings = computed<RetroFinding[]>(() => retro.value?.findings ?? [])

// Each finding as the retro backlog keeps it (~/utils/retroBacklog.ts): the
// codebase that must fix it when that isn't this project's, how many projects'
// retros raised it, its ticket, File as ticket / Dismiss.
const { revision } = useLiveStatus()
/** The entries this report links — all the tab reads of the backlog. */
const linked = computed(() => (props.project.repoPath ? findings.value.flatMap((f) => f.backlog?.id ?? []) : []))
const backlog = useRetroBacklog(() => (linked.value.length ? { findings: linked.value } : null))
onMounted(backlog.refresh)
watch([revision, () => linked.value.join()], backlog.refresh)
const entryOf = (f: RetroFinding): RetroFindingView | null => (f.backlog ? backlog.byId(f.backlog.id) : null)
const seenElsewhere = computed(() => findings.value.filter((f) => f.backlog?.seenBefore).length)
const filing = ref<RetroFindingView[]>([])
const fileOpen = ref(false)
function openFile(entry: RetroFindingView) {
  filing.value = [entry]
  fileOpen.value = true
}
async function submitFile(body: { project: string; agency: 'afk' | 'hitl' }) {
  if (await backlog.fileTicket(filing.value, body)) fileOpen.value = false
}

const running = computed(() => retro.value?.running ?? null)
const blocker = computed(() => retroBlocker(props.project))

const SEVERITY: Record<RetroSeverity, { label: string; color: 'error' | 'warning' | 'neutral' }> = {
  high: { label: 'High', color: 'error' },
  medium: { label: 'Medium', color: 'warning' },
  low: { label: 'Low', color: 'neutral' },
}
const counts = computed(() =>
  RETRO_SEVERITIES.map((s) => ({ severity: s, n: findings.value.filter((f) => f.severity === s).length })).filter((c) => c.n),
)
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

async function rerun() {
  if (retro.value?.reportedAt && !window.confirm('Run the retro again? The findings here stay until the new report lands, then it replaces them.')) return
  await runRetro(props.project)
}
async function cancel() {
  if (!window.confirm('Cancel the retro? Its herdr pane is closed; findings from an earlier retro stay.')) return
  await cancelRetro(props.project)
}

// The findings as markdown — for pasting into a ticket, a doc or a session.
function asMarkdown(): string {
  const lines = [`# ${props.project.key} retro — ${props.project.title}`, '']
  if (retro.value?.summary) lines.push(retro.value.summary, '')
  for (const f of findings.value) {
    lines.push(`## [${f.severity}] ${f.title}`, `_${RETRO_CATEGORY_META[f.category].label}_`, '')
    if (f.detail) lines.push(f.detail, '')
    if (f.evidence) lines.push(`**Evidence:** ${f.evidence}`, '')
    if (f.suggestion) lines.push(`**Suggestion:** ${f.suggestion}`, '')
    const owner = entryOf(f)?.owner
    if (owner && owner !== props.project.repoPath) lines.push(`**For ${owner} to fix**`, '')
  }
  return lines.join('\n').trimEnd() + '\n'
}
async function copy() {
  try {
    await navigator.clipboard.writeText(asMarkdown())
    toast.add({ title: 'Retro copied as markdown', icon: 'i-lucide-clipboard-check' })
  } catch {
    toast.add({ title: 'Could not copy', color: 'error' })
  }
}
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-start gap-3">
      <div class="min-w-0 flex-1">
        <h2 class="text-lg font-semibold">Retro</h2>
        <p class="text-sm text-muted">
          What {{ project.key }}'s sessions say should change in the agents' environment — pointers, checks, standards, steering files, tooling.
          Launched when the project is marked done; nothing here is applied for you.
          Every finding is kept once in the <NuxtLink to="/retros" class="underline hover:text-highlighted">retro backlog</NuxtLink> of the codebase that must fix it, with the projects whose retros raised it.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <template v-if="running">
          <UBadge color="primary" variant="subtle" size="sm" icon="i-lucide-loader-circle" :ui="{ leadingIcon: 'animate-spin' }">Reading sessions</UBadge>
          <span class="text-xs text-muted">since {{ new Date(running.startedAt).toLocaleTimeString() }} · pane {{ running.agent }}</span>
          <UButton icon="i-lucide-x" color="neutral" variant="soft" size="sm" :loading="busy === 'cancel'" @click="cancel">Cancel</UButton>
        </template>
        <template v-else>
          <UButton v-if="findings.length" icon="i-lucide-clipboard" color="neutral" variant="ghost" size="sm" @click="copy">Copy</UButton>
          <UTooltip :text="blocker || 'One Opus 5.6 session on /retro reads the sessions jTicket ran for this project and reports its findings here. It changes no files.'">
            <UButton icon="i-lucide-history" color="primary" variant="soft" size="sm" :loading="busy === 'retro'" :disabled="!!blocker || !!busy" @click="rerun">
              {{ retro?.reportedAt ? 'Rerun retro' : 'Run retro' }}
            </UButton>
          </UTooltip>
        </template>
      </div>
    </div>

    <!-- Nothing reported yet -->
    <div v-if="!retro?.reportedAt" class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">
      <template v-if="running">The retro is reading {{ project.key }}'s sessions in herdr. Its findings appear here when it reports back.</template>
      <template v-else-if="blocker">{{ blocker }}.</template>
      <template v-else>No retro yet. Marking the project done launches one — or run it now.</template>
    </div>

    <template v-else>
      <div class="space-y-2">
        <div class="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Reported {{ when(retro.reportedAt) }}</span>
          <span v-if="!findings.length">· nothing worth changing</span>
          <UBadge v-for="c in counts" :key="c.severity" :color="SEVERITY[c.severity].color" variant="subtle" size="sm">
            {{ c.n }} {{ SEVERITY[c.severity].label.toLowerCase() }}
          </UBadge>
          <span v-if="seenElsewhere">· {{ seenElsewhere }} seen in an earlier retro too</span>
          <span v-if="running">· a new retro is running; these are the last one's</span>
        </div>
        <p v-if="retro.summary" class="max-w-3xl whitespace-pre-wrap text-sm">{{ retro.summary }}</p>
      </div>

      <ul v-if="findings.length" class="space-y-3">
        <li v-for="f in findings" :key="f.id" class="rounded-lg border border-default bg-elevated/30 p-4">
          <div class="flex flex-wrap items-center gap-2">
            <UBadge :color="SEVERITY[f.severity].color" variant="subtle" size="sm">{{ SEVERITY[f.severity].label }}</UBadge>
            <UTooltip :text="RETRO_CATEGORY_META[f.category].hint">
              <UBadge color="neutral" variant="outline" size="sm" :icon="RETRO_CATEGORY_META[f.category].icon">{{ RETRO_CATEGORY_META[f.category].label }}</UBadge>
            </UTooltip>
          </div>
          <h3 class="mt-2 font-medium text-balance">{{ f.title }}</h3>
          <p v-if="f.detail" class="mt-1 whitespace-pre-wrap text-sm">{{ f.detail }}</p>
          <div v-if="f.suggestion" class="mt-3 flex items-start gap-2 rounded-md bg-primary/5 px-3 py-2 text-sm">
            <UIcon name="i-lucide-lightbulb" class="mt-0.5 size-4 shrink-0 text-primary" />
            <p class="whitespace-pre-wrap">{{ f.suggestion }}</p>
          </div>
          <p v-if="f.evidence" class="mt-3 whitespace-pre-wrap break-words text-xs text-muted">
            <span class="font-medium">Evidence</span> — {{ f.evidence }}
          </p>
          <div v-if="entryOf(f)" class="mt-3 border-t border-default pt-3">
            <RetroBacklogStrip
              :finding="entryOf(f)!"
              :busy="backlog.busy.value"
              :current-project="project.key"
              :codebase="project.repoPath"
              @file="openFile(entryOf(f)!)"
              @dismiss="(d) => backlog.setDismissed(entryOf(f)!, d)"
            />
          </div>
        </li>
      </ul>
    </template>

    <RetroFileModal v-model:open="fileOpen" :findings="filing" :busy="backlog.busy.value.startsWith('file:')" @file="submitFile" />
  </div>
</template>
