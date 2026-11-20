<script setup lang="ts">
// The project header's Mark done button — the explicit Done mark, instead of
// "finished" only ever being inferred from tickets. Pressing it goes through
// a confirmation (it starts a session): the project is marked done whatever
// its tickets say, and its retro is launched — one session on the global
// /retro skill that reads the project's sessions and reports findings to the
// Retro tab. Once done the button is a badge; Reopen lives in the ⋯ menu.
import type { Project, Ticket } from '~/composables/useTracker'
import { doneBlocker, retroBlocker } from '~/utils/projectDone'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const { busy, markDone } = useProjectDone()
const route = useRoute()
const router = useRouter()

const open = computed(() => props.tickets.filter((t) => !isFinished(t.status)))
const allFinished = computed(() => props.tickets.length > 0 && !open.value.length)
const blocker = computed(() => doneBlocker(props.project))
const noRetro = computed(() => retroBlocker(props.project))
const retroOut = computed(() => !!props.project.retro?.running)

const confirmOpen = ref(false)
const withRetro = ref(true)
function ask() {
  withRetro.value = !noRetro.value && !retroOut.value
  confirmOpen.value = true
}
async function confirm() {
  const res = await markDone(props.project, { retro: withRetro.value })
  if (!res) return
  confirmOpen.value = false
  // Where the findings will land — or where the reason it didn't start is shown.
  if (withRetro.value) router.replace({ query: { ...route.query, tab: 'retro' } })
}

const doneOn = computed(() =>
  props.project.doneAt ? new Date(props.project.doneAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '',
)
</script>

<template>
  <UTooltip v-if="project.doneAt" :text="`Marked done ${doneOn} — Reopen is in the ⋯ menu`">
    <UBadge color="success" variant="subtle" icon="i-lucide-circle-check-big">Done</UBadge>
  </UTooltip>
  <UTooltip
    v-else
    :text="blocker || (allFinished ? 'Every ticket is finished — mark the project done and run its retro' : 'Mark the project done, whatever its tickets say, and run its retro')"
  >
    <UButton
      icon="i-lucide-circle-check-big"
      size="sm"
      :color="allFinished ? 'success' : 'neutral'"
      :variant="allFinished ? 'soft' : 'ghost'"
      :disabled="!!blocker || !!busy"
      @click="ask"
    >
      Mark done
    </UButton>
  </UTooltip>

  <UModal v-model:open="confirmOpen" :title="`Mark ${project.key} done?`" :ui="{ content: 'sm:max-w-lg' }">
    <template #body>
      <div class="flex flex-col gap-4 text-sm">
        <p>
          <span class="font-medium">{{ project.title }}</span> moves to the projects board's Done section and stays there until you reopen it.
          Nothing is deleted, closed or merged.
        </p>
        <UAlert
          v-if="open.length"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="`${open.length} ticket${open.length === 1 ? ' is' : 's are'} still open`"
          :description="`${open.slice(0, 6).map((t) => t.key).join(', ')}${open.length > 6 ? ` and ${open.length - 6} more` : ''} — left as ${open.length === 1 ? 'it is' : 'they are'}; the project counts as done anyway.`"
        />
        <div class="rounded-md border border-default bg-elevated/40 px-3 py-2.5">
          <UCheckbox v-model="withRetro" :disabled="!!noRetro || retroOut" label="Run the retro" />
          <p class="mt-1.5 text-muted">
            <template v-if="noRetro">{{ noRetro }}.</template>
            <template v-else-if="retroOut">A retro of this project is already running — its findings land on the Retro tab.</template>
            <template v-else>
              One <span class="font-mono text-xs">Opus 5.5</span> session on <span class="font-mono text-xs">/retro</span> reads the sessions jTicket ran for
              this project — what failed, what was nudged, what was read over and over — and reports what to change in the agents' environment.
              Its findings land on the Retro tab; it changes no files.
            </template>
          </p>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="confirmOpen = false">Cancel</UButton>
        <UButton icon="i-lucide-circle-check-big" color="success" :loading="busy === 'done'" @click="confirm">
          {{ withRetro ? 'Mark done & run retro' : 'Mark done' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
