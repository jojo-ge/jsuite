<script setup lang="ts">
// A plan project's one button: Grill Figure-outs. It takes the plan's open
// Figure-out tickets and grills them one at a time, in key order, each in its
// own herdr session (~/utils/figureOutRun.ts). Named apart from a build's run
// plan. While a queue is on it is a badge — the strip below the header has Stop.
import type { Project, Ticket } from '~/composables/useTracker'
import { FIGURE_OUT_RUN_LABEL, figureOutRunBlocker, figureOutRunConfirm } from '~/utils/figureOutRun'
import { projectTypeNoun } from '~/utils/projectType'

const props = defineProps<{ project: Project; tickets: Ticket[]; size?: 'xs' | 'sm' }>()
const { start, isBusy } = useFigureOutRun()
const { herdrUp } = useHerdrDispatch()

const on = computed(() => !!props.project.auto?.enabled)
const picked = computed(() => figureOutPickOf(props.project, props.tickets))
const blocker = computed(() => figureOutRunBlocker(props.project, projectTypeNoun(props.project.mode), picked.value.length))
const hint = computed(() =>
  blocker.value
    ?? (!herdrUp.value
      ? 'herdr isn\'t running — the queue starts, then pauses on its first grilling until it is'
      : `Grill ${picked.value.length} open Figure-out${picked.value.length === 1 ? '' : 's'} one at a time, in key order — each asks you in its herdr pane`),
)

async function run() {
  if (!window.confirm(figureOutRunConfirm(props.project.key, picked.value))) return
  await start(props.project).catch(() => {})
}
</script>

<template>
  <UBadge v-if="on" color="success" variant="subtle" icon="i-lucide-messages-square">Grilling Figure-outs</UBadge>
  <UTooltip v-else :text="hint">
    <UButton
      icon="i-lucide-messages-square"
      :size="size ?? 'sm'"
      :loading="isBusy(project, 'start')"
      :disabled="!!blocker"
      @click="run"
    >
      {{ FIGURE_OUT_RUN_LABEL }}<template v-if="picked.length"> ({{ picked.length }})</template>
    </UButton>
  </UTooltip>
</template>
