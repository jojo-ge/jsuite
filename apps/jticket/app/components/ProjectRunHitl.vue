<script setup lang="ts">
// The tickets a run is waiting on the human for, inside its <ProjectRunCard>:
// each with its way on — Launch into a herdr tab of its own, go to that tab,
// or unpause (useHitlLauncher, the same launcher the project's strip uses).
// Its own component so only a card that has such tickets watches herdr.
import type { Project, Ticket } from '~/composables/useTracker'

const props = defineProps<{ project: Project; tickets: Ticket[] }>()
const { rows, unlaunched, herdrUp, herdrDown, launching, launch, focusTab, unpause } = useHitlLauncher(() => props.project, () => props.tickets)
const { openEditTicket } = useTrackerModals()
</script>

<template>
  <div v-if="rows.length">
    <ul class="flex flex-col gap-1">
      <li v-for="r in rows" :key="r.ticket.key" class="flex items-center gap-2 text-xs">
        <button type="button" class="shrink-0 font-mono text-muted hover:text-primary" @click="openEditTicket(r.ticket)">{{ r.ticket.key }}</button>
        <span class="min-w-0 flex-1 truncate" :title="r.ticket.title">{{ r.ticket.title }}</span>
        <HitlLaunchButton :row="r" :herdr-up="herdrUp" :launching="launching" @launch="launch([r.ticket.key])" @focus="focusTab(r.tab!)" @unpause="unpause(r.ticket)" />
      </li>
    </ul>
    <div v-if="unlaunched.length > 1 || herdrDown" class="mt-2 flex items-center gap-2">
      <UButton
        v-if="unlaunched.length > 1"
        size="xs"
        color="warning"
        variant="soft"
        icon="i-lucide-terminal"
        :loading="launching === 'all'"
        :disabled="!herdrUp || !!launching"
        @click="launch()"
      >
        Launch all {{ unlaunched.length }}
      </UButton>
      <span v-if="herdrDown" class="text-xs text-muted">herdr isn't running — start it to launch.</span>
    </div>
  </div>
</template>
