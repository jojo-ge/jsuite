<script setup lang="ts">
// A research project's one button: Run research. It takes every ticket open
// right now and works through them, a few sessions at once (~/utils/researchRun.ts).
// While a run is on it is a badge — the strip below the header has Stop.
import type { Project, Ticket } from '~/composables/useTracker'
import { RESEARCH_SESSIONS_MAX, researchRunBlocker, researchRunConfirm, researchRunPick } from '~/utils/researchRun'
import { projectTypeNoun } from '~/utils/projectType'

const props = defineProps<{ project: Project; tickets: Ticket[]; size?: 'xs' | 'sm' }>()
const { start, isBusy } = useResearchRun()
const { herdrUp } = useHerdrDispatch()

const on = computed(() => !!props.project.auto?.enabled)
const open = computed(() => props.tickets.filter((t) => !isFinished(t.status)))
// The set a press would start over — the server's own pick (it re-reads the store when asked).
const picked = computed(() =>
  researchRunPick(open.value.map((t) => ({ key: t.key, status: t.status, ours: !peerNameOf(t, props.project) && !t.transfer }))),
)
const blocker = computed(() => researchRunBlocker(props.project, projectTypeNoun(props.project.mode), open.value.length, picked.value.length))
const hint = computed(() =>
  blocker.value
    ?? (!herdrUp.value
      ? 'herdr isn\'t running — the run starts, then pauses on its first dispatch until it is'
      : `Research ${picked.value.length} open ticket${picked.value.length === 1 ? '' : 's'}, ${RESEARCH_SESSIONS_MAX} sessions at once`),
)

async function run() {
  if (!window.confirm(researchRunConfirm(props.project.key, picked.value.length))) return
  await start(props.project).catch(() => {})
}
</script>

<template>
  <UBadge v-if="on" color="success" variant="subtle" icon="i-lucide-telescope">Research running</UBadge>
  <UTooltip v-else :text="hint">
    <UButton
      icon="i-lucide-telescope"
      :size="size ?? 'sm'"
      :loading="isBusy(project, 'start')"
      :disabled="!!blocker"
      @click="run"
    >
      Run research<template v-if="picked.length"> ({{ picked.length }})</template>
    </UButton>
  </UTooltip>
</template>
