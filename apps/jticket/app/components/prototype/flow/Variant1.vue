<script setup lang="ts">
// PROTOTYPE. 1 — Side by side: question, app and code in one row, none of them tucked away. Pointing at an
// answer shows it in the other two.
import { SCENES, shotOf, type Scene, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s } = useFlowProto()
const { items, item, goTo } = useFlowDesk(() => props.step, true)
const look = ref<Scene | 'free' | null>(null)
watch(() => item.value.id, () => { look.value = null })
const shot = computed(() => (look.value === 'free' ? { scene: null } : look.value && !s.trying ? { scene: look.value } : shotOf(item.value)))
function see(x: Scene) {
  const k = items.value.findIndex((i) => i.id === x)
  if (k >= 0) goTo(k)
  else look.value = x
}
const pick = ref(false)
const room = ref<HTMLElement | null>(null)
const box = useFlowBox(room)
const zoom = computed(() => Math.max(0.4, Math.min(1.5, (box.h - 8) / 640, (box.w - 8) / 320)))
</script>

<template>
  <div class="flex flex-col bg-default text-sm">
    <PrototypeFlowRail :step="step" @go="emit('go', $event)" />
    <div class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_350px_minmax(0,1.15fr)] 2xl:grid-cols-[minmax(0,1fr)_580px_minmax(0,1.3fr)]">
      <section class="flex min-h-0 min-w-0 flex-col">
        <div class="min-h-0 flex-1 overflow-y-auto p-6 2xl:p-10"><PrototypeFlowAsk :item="item" :step="step" /></div>
        <PrototypeFlowPager class="shrink-0 border-t border-default px-6 py-3 2xl:px-10" :step="step" @go="emit('go', $event)" />
      </section>

      <section class="flex min-h-0 min-w-0 flex-col border-l border-default bg-elevated/40">
        <div class="flex h-9 shrink-0 items-center gap-2 border-b border-default px-3 text-xs">
          <span v-if="s.trying" class="truncate text-info">If you pick "{{ s.trying.label }}"</span>
          <span v-else class="truncate text-muted">{{ shot.scene ? SCENES.find((x) => x.id === shot.scene)!.label : 'The running app' }}</span>
          <span class="ml-auto flex shrink-0 gap-1">
            <UButton size="xs" color="neutral" :variant="pick ? 'soft' : 'ghost'" icon="i-lucide-square-mouse-pointer" label="Find in code" :aria-pressed="pick" @click="pick = !pick" />
          </span>
        </div>
        <div ref="room" class="flex min-h-0 flex-1 items-center justify-center p-4"><PrototypeFlowPhone v-bind="shot" :zoom="zoom" linked :pick="pick" :mark="item.src" /></div>
        <div class="flex shrink-0 gap-1 border-t border-default p-2">
          <button v-for="x in SCENES" :key="x.id" class="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md p-1" :class="shot.scene === x.id ? 'bg-accented' : 'hover:bg-elevated'" :title="x.label" @click="see(x.id)">
            <PrototypeFlowPhone :scene="x.id" still :zoom="box.w > 450 ? 0.19 : 0.11" />
            <span class="flex w-full items-center justify-center gap-0.5 text-[11px] text-muted"><UIcon v-if="s.scenes[x.id]" name="i-lucide-check" class="size-3 shrink-0" /><span class="truncate">{{ x.label }}</span></span>
          </button>
          <button class="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md p-1 text-[11px] text-muted" :class="!shot.scene ? 'bg-accented' : 'hover:bg-elevated'" @click="look = 'free'"><UIcon name="i-lucide-play" class="size-5" />Use it</button>
        </div>
      </section>

      <section class="flex min-h-0 min-w-0 flex-col border-l border-default">
        <div class="flex shrink-0 items-start border-b border-default 2xl:hidden"><PrototypeFlowFiles :step="step" row class="flex-1" /></div>
        <div class="flex min-h-0 flex-1">
          <PrototypeFlowFiles :step="step" class="hidden w-56 shrink-0 overflow-y-auto border-r border-default 2xl:block" />
          <PrototypeFlowCode class="flex-1" :file="s.open" :reveal="s.reveal" />
        </div>
        <div class="flex items-end"><PrototypeFlowChecks class="flex-1" /></div>
      </section>
    </div>
  </div>
</template>
