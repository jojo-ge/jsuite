<script setup lang="ts">
// PROTOTYPE. 3 — Every screen: the whole feature runs across the top, live. Selecting any part of any screen opens the
// code that draws it, below, next to the question.
import { SCENES, itemDone, shotOf, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s } = useFlowProto()
const { items, item, goTo } = useFlowDesk(() => props.step, true)
const use = ref(false)
watch(() => item.value.id, () => { use.value = item.value.kind === 'walk' }, { immediate: true })
const board = ref<HTMLElement | null>(null)
const box = useFlowBox(board)
const zoom = computed(() => Math.max(0.3, Math.min(1.1, (box.h - 52) / 640, (box.w / 6 - 24) / 320)))
const shot = (id: string) => { const x = shotOf(item.value); return x.scene === id ? x : { scene: id as never } }
// What is asked about a screen, on the screen.
const on = (id: string) => items.value.map((x, k) => ({ x, k })).filter(({ x }) => x.scene === id && !['scene', 'path', 'explain'].includes(x.kind))
</script>

<template>
  <div class="flex flex-col bg-default text-sm">
    <PrototypeFlowRail :step="step" @go="emit('go', $event)">
      <div class="ml-auto flex shrink-0 gap-1">
        <UButton size="xs" color="neutral" :variant="use ? 'ghost' : 'soft'" icon="i-lucide-square-mouse-pointer" label="Find in code" :aria-pressed="!use" @click="use = false" />
        <UButton size="xs" color="neutral" :variant="use ? 'soft' : 'ghost'" icon="i-lucide-play" label="Use the app" :aria-pressed="use" @click="use = true" />
      </div>
    </PrototypeFlowRail>
    <div class="grid min-h-0 flex-1" :class="['grill', 'design', 'join'].includes(step) ? 'grid-rows-[minmax(0,52fr)_minmax(0,48fr)]' : 'grid-rows-[minmax(0,42fr)_minmax(0,58fr)]'">
      <div ref="board" class="grid min-h-0 grid-cols-6 overflow-hidden bg-elevated/40">
        <figure v-for="x in SCENES" :key="x.id" class="flex min-h-0 min-w-0 flex-col items-center gap-2 border-r border-default px-2 py-2.5 last:border-0" :class="item.scene === x.id && 'bg-accented/60'">
          <figcaption class="flex h-5 w-full shrink-0 items-center justify-center gap-1.5">
            <button class="flex min-w-0 items-center gap-1 text-[13px]" :class="item.scene === x.id ? 'font-semibold text-highlighted' : 'text-muted'" @click="step === 'design' ? goTo(items.findIndex((y) => y.id === x.id)) : undefined"><UIcon v-if="s.scenes[x.id]" name="i-lucide-check" class="size-3.5 shrink-0" /><span class="truncate">{{ x.label }}</span></button>
            <button v-for="{ x: y, k } in on(x.id)" :key="y.id" class="grid size-5 shrink-0 place-items-center rounded-full text-xs" :class="item.id === y.id ? 'bg-primary text-inverted' : itemDone(y) ? 'bg-accented text-muted' : 'bg-warning/25 text-warning'" :title="y.label" :aria-label="y.label" @click="goTo(k)">{{ k + 1 }}</button>
          </figcaption>
          <PrototypeFlowPhone v-bind="shot(x.id)" :zoom="zoom" linked :pick="!use" :mark="item.scene === x.id ? item.src : undefined" />
        </figure>
      </div>
      <div class="grid min-h-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] border-t border-default">
        <section class="flex min-h-0 min-w-0 flex-col">
          <div class="min-h-0 flex-1 overflow-y-auto p-5 2xl:px-10 2xl:py-8"><PrototypeFlowAsk :item="item" :step="step" /></div>
          <PrototypeFlowPager class="shrink-0 border-t border-default px-5 py-2.5 2xl:px-10" :step="step" @go="emit('go', $event)" />
        </section>
        <section class="flex min-h-0 min-w-0 flex-col border-l border-default">
          <PrototypeFlowFiles :step="step" row class="shrink-0 border-b border-default 2xl:hidden" />
          <div class="flex min-h-0 flex-1">
            <PrototypeFlowFiles :step="step" class="hidden w-60 shrink-0 overflow-y-auto border-r border-default 2xl:block" />
            <PrototypeFlowCode class="flex-1" :file="s.open" :reveal="s.reveal" />
          </div>
          <PrototypeFlowChecks />
        </section>
      </div>
    </div>
  </div>
</template>
