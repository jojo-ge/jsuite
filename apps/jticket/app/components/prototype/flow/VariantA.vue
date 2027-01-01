<script setup lang="ts">
// PROTOTYPE. A — One at a time: a single question fills the page, its evidence beside it, one button to go on.
import { FINDINGS, FLOW_STEPS, P, QUESTIONS, RULES, SCENES, WORDS, type Scene, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, open, left, progress, finish, acceptWord } = useFlowProto()
const at = ref(0)
const x = computed(() => FLOW_STEPS.find((f) => f.id === props.step)!)
const items = computed<string[]>(() => ({
  grill: QUESTIONS.map((q) => q.id), design: SCENES.map((c) => c.id), contract: RULES.map((r) => r.id), join: ['links', 'walks'],
  review: ['trace', ...FINDINGS.map((f) => f.id), 'explain'], rewrite: ['words'], lock: ['gaps', 'register'], build: ['build'],
}[props.step]))
const item = computed(() => items.value[Math.min(at.value, items.value.length - 1)]!)
const last = computed(() => at.value >= items.value.length - 1)
watch(() => props.step, () => { at.value = 0 })
watch([() => props.step, item], () => {
  const r = RULES.find((y) => y.id === item.value)
  const f = FINDINGS.find((y) => y.id === item.value)
  if (r) open(P.rules, r.line)
  if (f) open(f.file, f.line)
  if (props.step === 'rewrite') open(P.rules)
  if (item.value === 'trace') open(P.sheet, "emit('pause', days)")
  if (item.value === 'register') open(P.page)
}, { immediate: true })
const settled = computed(() => {
  const i = item.value
  if (props.step === 'grill') return !!s.answers[i]
  if (props.step === 'contract') return !!s.rules[i]
  if (i === 'links') return Object.values(s.links).filter((l) => l === 'real').length === 4
  if (FINDINGS.some((f) => f.id === i)) return !!s.findings[i]
  return true
})
const isScene = computed(() => SCENES.find((c) => c.id === item.value))
function next() {
  if (props.step === 'design') s.scenes[item.value] = true
  if (!last.value) at.value++
  else if (!left(props.step)) emit('go', finish(props.step))
}
const label = computed(() => (props.step === 'design' ? (last.value && Object.keys(s.scenes).length >= 5 ? 'Approve, and go to the rules' : 'Approve this screen') : last.value ? left(props.step) || x.value.verb : 'Next'))
const sceneFor: Record<string, Scene | null> = { see: 'friend', missed: 'ask', all: 'friend' }
const showPhone = computed(() => ['grill', 'design', 'join'].includes(props.step))
</script>

<template>
  <div class="flex flex-col bg-default">
    <header class="flex shrink-0 items-center gap-6 border-b border-default px-6 py-3">
      <b class="shrink-0 font-semibold">Pause a commitment</b>
      <nav class="flex flex-1 gap-1.5" aria-label="Steps">
        <button v-for="f in FLOW_STEPS" :key="f.id" class="group min-w-0 flex-1 text-left text-xs" :aria-current="f.id === step ? 'step' : undefined" @click="emit('go', f.id)">
          <span class="block h-1.5 overflow-hidden rounded-full bg-accented"><span class="block h-full bg-primary transition-[width]" :style="{ width: `${progress(f.id) * 100}%` }" /></span>
          <span class="mt-1 block truncate" :class="f.id === step ? 'font-medium text-highlighted' : 'text-muted group-hover:text-highlighted'">{{ f.label }}</span>
        </button>
      </nav>
    </header>

    <main class="grid min-h-0 flex-1 lg:grid-cols-2">
      <section class="flex min-h-0 flex-col">
        <div class="min-h-0 flex-1 overflow-y-auto px-8 py-10 lg:px-14">
          <div class="mx-auto max-w-2xl">
            <p class="mb-5 text-sm text-muted">{{ x.part }}. {{ x.ask }}</p>
            <PrototypeFlowQuestion v-if="step === 'grill'" :id="item" :key="item" large />
            <template v-else-if="isScene">
              <h2 class="text-3xl font-semibold leading-tight">{{ isScene.label }}</h2>
              <p class="mt-3 text-lg text-muted">{{ isScene.who }}'s phone. {{ isScene.note }}</p>
              <p class="mt-8 mb-3 font-medium">Want it different?</p>
              <PrototypeFlowTalk step="design" />
            </template>
            <PrototypeFlowRule v-else-if="step === 'contract'" :id="(item as any)" :key="item" large />
            <PrototypeFlowJoin v-else-if="step === 'join'" :part="(item as any)" />
            <template v-else-if="item === 'trace'">
              <h2 class="mb-5 text-3xl font-semibold leading-tight">Maya taps Pause. Follow it down.</h2>
              <PrototypeFlowTrace />
            </template>
            <PrototypeFlowExplain v-else-if="item === 'explain'" large />
            <PrototypeFlowFinding v-else-if="step === 'review'" :id="item" :key="item" large />
            <template v-else-if="step === 'rewrite'">
              <div class="mb-5 flex items-center justify-between gap-4"><h2 class="text-3xl font-semibold leading-tight">Seven planning comments go</h2><UButton color="neutral" variant="outline" label="Accept all" @click="WORDS.forEach((w) => acceptWord(w.id))" /></div>
              <div class="space-y-6"><PrototypeFlowWord v-for="w in WORDS" :id="w.id" :key="w.id" /></div>
            </template>
            <template v-else-if="item === 'gaps'"><h2 class="mb-4 text-3xl font-semibold leading-tight">What should agents finish?</h2><PrototypeFlowGaps /></template>
            <template v-else-if="item === 'register'"><h2 class="mb-4 text-3xl font-semibold leading-tight">These contracts are fixed from here</h2><PrototypeFlowRegister /><p class="mt-4 text-sm text-muted">Agents can't change them, or the screens. They can only propose a change to you.</p></template>
            <template v-else><h2 class="mb-5 text-3xl font-semibold leading-tight">{{ s.phase === 'shipped' ? 'It is ready' : s.phase === 'asking' ? 'One question for you' : 'You can step away' }}</h2><PrototypeFlowBuilding /></template>
          </div>
        </div>
        <footer v-if="step !== 'build'" class="flex shrink-0 items-center gap-4 border-t border-default px-8 py-4 lg:px-14">
          <UButton color="neutral" variant="ghost" icon="i-lucide-arrow-left" label="Back" :disabled="!at" @click="at--" />
          <span class="text-sm text-muted">{{ Math.min(at + 1, items.length) }} of {{ items.length }}</span>
          <UButton class="ml-auto" size="xl" :label="label" :disabled="!settled || (last && step !== 'design' && !!left(step))" trailing-icon="i-lucide-arrow-right" @click="next" />
        </footer>
      </section>
      <section class="flex min-h-0 border-l border-default bg-elevated/40">
        <div v-if="showPhone" class="m-auto max-h-full overflow-auto p-6"><PrototypeFlowPhone :scene="step === 'grill' ? sceneFor[item] : isScene ? isScene.id : null" /></div>
        <div v-else-if="step === 'build' || item === 'gaps'" class="w-full overflow-y-auto p-10"><h3 class="mb-2 font-semibold">{{ step === 'build' ? 'The gaps you picked' : 'The MVP as it is' }}</h3><PrototypeFlowGaps v-if="step === 'build'" /><PrototypeFlowPhone v-else /></div>
        <PrototypeFlowTrace v-else-if="item === 'explain'" class="w-full overflow-y-auto p-10" />
        <PrototypeFlowCode v-else class="flex-1" :file="s.open" :reveal="s.reveal" />
      </section>
    </main>
  </div>
</template>
