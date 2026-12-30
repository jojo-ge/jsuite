<script setup lang="ts">
// One ticket a run is waiting on the human for, and its way on (a row of
// useHitlLauncher): Launch it into a herdr tab of its own, go to that tab once
// it has one — loudly when its session has stopped to ask — or unpause a
// ticket that is only paused. Presentational: the parent owns the launcher.
import type { HitlWaitRow } from '~/composables/useHitlLauncher'

const props = defineProps<{ row: HitlWaitRow; herdrUp: boolean; launching: string }>()
const emit = defineEmits<{ launch: []; focus: []; unpause: [] }>()

const key = computed(() => props.row.ticket.key)
const busy = computed(() => props.launching === key.value || (props.launching === 'all' && !props.row.tab))
// herdr's 'blocked' = the session has stopped and is waiting for an answer.
const asking = computed(() => props.row.tab?.agentStatus === 'blocked')
</script>

<template>
  <UTooltip v-if="row.pausedOnly" :text="`${key} is paused, not HITL — unpause it and the run dispatches it itself`">
    <UButton size="xs" color="warning" variant="soft" icon="i-lucide-play" @click.stop="emit('unpause')">Unpause</UButton>
  </UTooltip>
  <UButton v-else-if="isDecisionsTicket(row.ticket)" size="xs" color="warning" icon="i-lucide-file-signature" to="?tab=contract" @click.stop>Open the contract</UButton>
  <UTooltip v-else-if="row.tab" :text="asking ? `${key}'s session has stopped to ask you something — answer it in its herdr tab` : `Go to ${key}'s herdr tab`">
    <UButton size="xs" :color="asking ? 'warning' : 'neutral'" :variant="asking ? 'solid' : 'soft'" :icon="asking ? 'i-lucide-message-circle-question' : 'i-lucide-app-window'" @click.stop="emit('focus')">
      {{ asking ? 'Asking you — go to tab' : 'Go to tab' }}
    </UButton>
  </UTooltip>
  <UTooltip
    v-else
    :text="herdrUp ? `Start ${key} in a herdr tab of its own, on the run's hand-off — it stops and asks you there` : `herdr isn't running — start it to launch ${key}`"
  >
    <UButton size="xs" color="warning" icon="i-lucide-terminal" :loading="busy" :disabled="!herdrUp || (!!launching && !busy)" @click.stop="emit('launch')">
      {{ row.ticket.pickedUpAt ? 'Launch again' : 'Launch' }}
    </UButton>
  </UTooltip>
</template>
