<script setup lang="ts">
// PROTOTYPE — throwaway (branch prototype/contract-flow). Workshop, side by side, connected: a real Claude session in herdr
// asks, changes the code and answers; the middle is the real app. The canned layouts stay at /prototype/flow.
import { WORKSHOP_STEPS } from '~/utils/workshopTypes'
const { view, ui, step } = useWorkshop()
useHead({ title: 'Workshop' })
const planned = computed(() => view.value?.step === 'plan' && !!view.value.board.plan)
const reached = (id: string) => WORKSHOP_STEPS.findIndex((s) => s.id === id) <= Math.max(WORKSHOP_STEPS.findIndex((s) => s.id === view.value?.step), view.value?.done.length ?? 0)
</script>

<template>
  <ClientOnly>
    <div v-if="view" class="flex h-screen flex-col overflow-hidden bg-default text-sm">
      <header class="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-default px-2 py-1.5">
        <b class="mr-3 shrink-0 px-2 font-semibold first-letter:uppercase">{{ view.item.title }}</b>
        <button v-for="s in WORKSHOP_STEPS" :key="s.id" class="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 disabled:opacity-50" :class="s.id === view.step ? 'bg-primary text-inverted' : 'text-muted enabled:hover:bg-elevated'" :disabled="s.id === view.step || !reached(s.id) || !view.session || ui.busy" @click="step(s.id)"><UIcon :name="view.done.includes(s.id) ? 'i-lucide-check' : s.icon" class="size-4" />{{ s.label }}</button>
        <span class="ml-auto shrink-0 px-2 text-xs text-muted">Trial on a copy of the code</span>
      </header>
      <div class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_370px_minmax(0,1.1fr)] 2xl:grid-cols-[minmax(0,1fr)_600px_minmax(0,1.35fr)]">
        <PrototypeWorkshopAsk />
        <PrototypeWorkshopPlan v-if="planned" />
        <PrototypeWorkshopStage v-else />
        <section class="flex min-h-0 min-w-0 border-l border-default">
          <PrototypeWorkshopFiles class="hidden w-60 shrink-0 border-r border-default xl:flex" />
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
