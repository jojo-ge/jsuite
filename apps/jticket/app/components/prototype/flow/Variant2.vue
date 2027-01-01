<script setup lang="ts">
// PROTOTYPE. 2 — In the file: the code is the page, and the question opens between its lines, where the answer will be
// written, with a phone for every answer. The file list is also the list of questions.
import type { StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, open, locked } = useFlowProto()
const { i, item, goTo } = useFlowDesk(() => props.step, true)
// Following a tap moves through the files, so there the block goes along.
const travels = computed(() => item.value.kind === 'path')
const here = computed(() => travels.value || s.open === item.value.file)
const lines = computed(() => s.files[s.open]!.split('\n'))
const last = ref(0)
const cut = computed(() => {
  const at = lines.value.findIndex((l) => l.includes(travels.value ? s.reveal : item.value.line))
  return at < 0 ? Math.min(last.value, lines.value.length) : at + 1
})
watch(cut, (x) => { last.value = x }, { immediate: true })
const page = ref<HTMLElement | null>(null)
const block = ref<HTMLElement | null>(null)
const box = useFlowBox(page)
const zoom = computed(() => (box.w > 1500 ? 0.95 : box.w > 1150 ? 0.7 : 0.55))
// Six lines of code stay above the block, so it reads as a place in the file.
watch([() => item.value.id, () => s.open, () => s.reveal], async () => {
  await nextTick()
  if (page.value) page.value.scrollTop = here.value && block.value ? Math.max(0, block.value.offsetTop - 6 * 21) : 0
}, { immediate: true, flush: 'post' })
</script>

<template>
  <div class="flex flex-col bg-default text-sm">
    <PrototypeFlowRail :step="step" @go="emit('go', $event)" />
    <div class="grid min-h-0 flex-1 grid-cols-[230px_minmax(0,1fr)] 2xl:grid-cols-[300px_minmax(0,1fr)]">
      <PrototypeFlowFiles :step="step" nested class="min-h-0 overflow-y-auto border-r border-default" />
      <section class="flex min-h-0 min-w-0 flex-col">
        <div class="flex h-9 shrink-0 items-center gap-2 border-b border-default px-3 text-xs">
          <span class="truncate font-mono text-muted">{{ s.open }}</span>
          <UButton v-if="!here" class="ml-auto" size="xs" icon="i-lucide-corner-up-left" :label="`Back to: ${item.label}`" @click="goTo(i)" />
          <span v-else class="ml-auto flex items-center gap-1 text-muted"><UIcon :name="locked(s.open) ? 'i-lucide-lock' : 'i-lucide-pencil'" class="size-3.5" />{{ locked(s.open) ? 'Locked' : 'Editable' }}</span>
        </div>
        <PrototypeFlowCode v-if="!here" :key="s.open" class="flex-1" :file="s.open" :reveal="s.reveal" :head="false" />
        <div v-else ref="page" class="relative min-h-0 flex-1 overflow-y-auto py-2">
          <PrototypeFlowCode :key="`${s.open}-a`" :file="s.open" :to="cut" :reveal="s.reveal" :head="false" flow />
          <div ref="block" class="my-2 border-y-2 border-primary bg-default py-6 pl-14 pr-8 shadow-lg 2xl:py-8">
            <PrototypeFlowAsk :key="item.id" :item="item" :step="step" phones :zoom="zoom" />
            <PrototypeFlowPager class="mt-6" :step="step" @go="emit('go', $event)" />
          </div>
          <PrototypeFlowCode :key="`${s.open}-b`" :file="s.open" :from="cut" :head="false" flow />
        </div>
        <PrototypeFlowChecks />
      </section>
    </div>
  </div>
</template>
