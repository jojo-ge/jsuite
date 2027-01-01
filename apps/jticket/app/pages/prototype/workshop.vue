<script setup lang="ts">
// PROTOTYPE — throwaway (branch prototype/contract-flow). Workshop, side by side, connected: a real Claude session in herdr
// asks, changes the code and answers; the middle is the real app. The canned layouts stay at /prototype/flow.
import { WORKSHOP_STEPS } from '~/utils/workshopTypes'
import Wiring from '~/components/prototype/workshop/Wiring.vue'
import Around from '~/components/prototype/workshop/Around.vue'
import Copy from '~/components/prototype/workshop/Copy.vue'
import Glossary from '~/components/prototype/workshop/Glossary.vue'
const { view, ui, step, progress } = useWorkshop()
useHead({ title: 'Workshop' })
const planned = computed(() => view.value?.step === 'plan' && !!view.value.board.plan)
const BOARDS = [
  { id: 'glossary', label: 'Glossary', icon: 'i-lucide-book-a', is: Glossary },
  { id: 'copy', label: 'Copy', icon: 'i-lucide-text-cursor-input', is: Copy },
  { id: 'wiring', label: 'Wiring', icon: 'i-lucide-waypoints', is: Wiring },
  { id: 'around', label: 'Around it', icon: 'i-lucide-network', is: Around },
] as const
type Board = (typeof BOARDS)[number]['id']
const boards = computed(() => {
  const v = view.value
  if (!v || (v.step === 'grill' && !v.done.length)) return []
  const has: Record<Board, boolean> = { glossary: !!v.board.terms?.length, copy: !!v.words, wiring: true, around: !!v.board.map }
  return BOARDS.filter((b) => has[b.id])
})
const waiting = computed(() => (view.value?.messages.filter((m) => m.state === 'queued' && m.from === 'you').length ?? 0) + ui.notes.length)
function close() { ui.board = ''; ui.ready = '' }
const toggle = (id: Board) => { if (ui.board === id) close(); else ui.board = id }
const reached = (id: string) => WORKSHOP_STEPS.findIndex((s) => s.id === id) <= Math.max(WORKSHOP_STEPS.findIndex((s) => s.id === view.value?.step), view.value?.done.length ?? 0)
</script>

<template>
  <ClientOnly>
    <div v-if="view" class="flex h-screen flex-col overflow-hidden bg-default text-sm">
      <header class="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-default px-2 py-1.5">
        <b class="mr-3 shrink-0 px-2 font-semibold first-letter:uppercase">{{ view.item.title }}</b>
        <button v-for="s in WORKSHOP_STEPS" :key="s.id" class="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 disabled:opacity-50" :class="s.id === view.step ? 'bg-primary text-inverted' : 'text-muted enabled:hover:bg-elevated'" :disabled="s.id === view.step || !reached(s.id) || !view.session || ui.busy" @click="step(s.id)"><UIcon :name="view.done.includes(s.id) ? 'i-lucide-check' : s.icon" class="size-4" />{{ s.label }}</button>
        <span class="ml-auto flex shrink-0 gap-1"><UButton v-for="b in boards" :key="b.id" size="sm" color="neutral" :variant="ui.board === b.id ? 'solid' : 'ghost'" :icon="b.icon" :label="b.label" :aria-pressed="ui.board === b.id" @click="toggle(b.id)" /></span>
        <UButton class="shrink-0" size="sm" color="neutral" :variant="ui.queue ? 'solid' : waiting ? 'outline' : 'ghost'" icon="i-lucide-list" :label="waiting ? `Queue (${waiting})` : 'Queue'" :aria-pressed="ui.queue" @click="ui.queue = !ui.queue || !!ui.editing" />
        <span class="shrink-0 px-2 text-xs text-muted">Trial on a copy of the code</span>
      </header>
      <component :is="BOARDS.find((b) => b.id === ui.board)!.is" v-if="ui.board" class="min-h-0 flex-1">
        <span v-if="ui.waiting || progress" class="flex items-center gap-2 px-2 text-muted"><UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />{{ progress || 'Claude is working' }}</span>
        <UButton color="neutral" variant="outline" icon="i-lucide-x" label="Close" @click="close" />
      </component>
      <div v-if="ui.board && ui.ready" class="fixed bottom-24 left-1/2 z-50 flex max-w-[90vw] -translate-x-1/2 items-center gap-4 rounded-xl border border-primary bg-default py-3 pl-5 pr-3 shadow-xl" role="status">
        <span class="size-2.5 shrink-0 rounded-full bg-success" />
        <span class="min-w-0"><b class="block text-base font-medium">Ready for you</b><span class="block truncate text-muted">{{ ui.ready }}</span></span>
        <UButton size="lg" label="Back to the workshop" trailing-icon="i-lucide-arrow-right" @click="close" />
        <UButton color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Hide this" @click="ui.ready = ''" />
      </div>
      <PrototypeWorkshopQueue v-if="ui.queue" class="fixed bottom-0 right-0 top-[45px] z-40 w-[440px] max-w-full 2xl:w-[600px]" />
      <div v-show="!ui.board" class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_370px_minmax(0,1.1fr)] 2xl:grid-cols-[minmax(0,1fr)_600px_minmax(0,1.35fr)]">
        <PrototypeWorkshopAsk />
        <PrototypeWorkshopPlan v-if="planned" />
        <PrototypeWorkshopStage v-else />
        <section class="flex min-h-0 min-w-0 border-l border-default">
          <PrototypeWorkshopFiles class="w-44 shrink-0 border-r border-default 2xl:w-60" />
          <PrototypeWorkshopCode />
        </section>
      </div>
    </div>
    <div v-else class="grid h-screen place-items-center text-muted">{{ ui.lost ? 'The connected workshop is not running here.' : 'Opening the workshop' }}</div>
    <template #fallback><div class="grid h-screen place-items-center text-muted">Opening the workshop</div></template>
  </ClientOnly>
</template>

<style>
/* PROTOTYPE: the dev tools pill sits on the page. */
#nuxt-devtools-container { display: none; }
</style>
