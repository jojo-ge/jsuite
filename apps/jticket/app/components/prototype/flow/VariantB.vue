<script setup lang="ts">
// PROTOTYPE. B — Workshop: the code is the page. Files left, editor in the middle, the running app and the step's list right.
import { FINDINGS, FLOW_STEPS, P, QUESTIONS, RULES, SCENES, WORDS, type Scene, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, open, passes, ruleText, locked } = useFlowProto()
const tabs = ref<string[]>([P.rules, P.sheet])
const scene = ref<Scene | null>(null)
const dock = ref<'examples' | 'agent' | 'path'>('examples')
const split = ref(false)
const groups = [{ name: 'Contract', files: [P.page, P.rules, P.tests] }, { name: 'Screen', files: [P.sheet, P.use] }, { name: 'Server', files: [P.route, P.service, P.schema] }]
watch(() => s.open, (f) => { if (!tabs.value.includes(f)) tabs.value.push(f) }, { immediate: true })
watch(() => props.step, (x) => {
  if (x === 'design') open(P.sheet, '<template>')
  if (x === 'contract') open(P.rules, 'MAX_PAUSE_DAYS =')
  if (x === 'join') open(P.service)
  if (x === 'review') { open(P.service, 'checkPause(now, ask)'); dock.value = 'path' }
  if (x === 'rewrite') open(P.rules)
  if (x === 'lock') open(P.page)
  scene.value = null
}, { immediate: true })
const base = (f: string) => f.split('/').pop()!
function close(f: string) {
  tabs.value = tabs.value.filter((t) => t !== f)
  if (s.open === f) open(tabs.value.at(-1) ?? P.rules)
}
const noted = (f: string) => props.step === 'rewrite' && WORDS.filter((w) => w.file === f && !s.words[w.id]).length
</script>

<template>
  <div class="flex flex-col bg-default text-sm">
    <header class="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-default px-2 py-1.5">
      <b class="mr-3 shrink-0 px-2 font-semibold">Pause a commitment</b>
      <button v-for="f in FLOW_STEPS" :key="f.id" class="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5" :class="f.id === step ? 'bg-primary text-inverted' : 'text-muted hover:bg-elevated'" @click="emit('go', f.id)"><UIcon :name="s.done[f.id] ? 'i-lucide-check' : f.icon" class="size-4" />{{ f.label }}</button>
      <PrototypeFlowFinish class="ml-auto shrink-0" size="sm" :step="step" @go="emit('go', $event)" />
    </header>
    <div class="grid min-h-0 flex-1 grid-cols-[210px_minmax(0,1fr)_340px] 2xl:grid-cols-[240px_minmax(0,1fr)_360px_420px]">
      <aside class="overflow-y-auto border-r border-default py-2">
        <div v-for="g in groups" :key="g.name" class="mb-3">
          <p class="px-3 py-1 text-xs text-muted">{{ g.name }}</p>
          <button v-for="f in g.files" :key="f" class="flex w-full items-center gap-2 px-3 py-1 text-left font-mono text-[13px]" :class="s.open === f ? 'bg-elevated text-highlighted' : 'text-muted hover:bg-elevated/50'" :title="f" @click="open(f)">
            <UIcon :name="locked(f) ? 'i-lucide-lock' : 'i-lucide-file-code'" class="size-3.5 shrink-0" /><span class="truncate">{{ base(f) }}</span><span v-if="noted(f)" class="ml-auto font-sans text-xs text-warning">{{ noted(f) }}</span>
          </button>
        </div>
      </aside>

      <section class="flex min-h-0 min-w-0 flex-col">
        <div class="flex shrink-0 items-center overflow-x-auto border-b border-default">
          <div v-for="t in tabs" :key="t" class="flex shrink-0 items-center border-r border-default" :class="s.open === t ? 'bg-elevated' : 'text-muted'"><button class="py-1.5 pl-3 font-mono text-[13px]" @click="open(t)">{{ base(t) }}</button><button class="px-2 text-dimmed hover:text-highlighted" :aria-label="`Close ${base(t)}`" @click="close(t)"><UIcon name="i-lucide-x" class="size-3.5" /></button></div>
          <UButton class="ml-auto mr-1" size="xs" color="neutral" :variant="split ? 'soft' : 'ghost'" icon="i-lucide-columns-2" aria-label="Show the contract beside it" @click="split = !split" />
        </div>
        <div class="flex min-h-0 flex-1">
          <PrototypeFlowCode class="flex-1" :file="s.open" :reveal="s.reveal" />
          <PrototypeFlowCode v-if="split" class="flex-1 border-l border-default" :file="s.open === P.rules ? P.tests : P.rules" />
        </div>
        <div class="flex h-56 shrink-0 flex-col border-t border-default">
          <div class="flex shrink-0 gap-1 px-2 pt-1.5"><UButton v-for="d in ([['examples', 'Examples'], ['path', 'Path'], ['agent', 'Agent']] as const)" :key="d[0]" size="xs" color="neutral" :variant="dock === d[0] ? 'soft' : 'ghost'" :label="d[1]" @click="dock = d[0]" /></div>
          <div class="min-h-0 flex-1 overflow-auto p-3">
            <ul v-if="dock === 'examples'" class="grid gap-x-8 gap-y-1.5 xl:grid-cols-2">
              <li v-for="r in RULES" :key="r.id"><button class="flex w-full items-start gap-2 text-left" @click="open(P.rules, r.line)"><UIcon :name="passes(r.id) ? 'i-lucide-circle-check' : 'i-lucide-circle-x'" class="mt-0.5 size-4 shrink-0" :class="passes(r.id) ? 'text-success' : 'text-error'" /><span><span class="block font-medium">{{ r.test }}</span><span class="block text-muted">{{ passes(r.id) ? ruleText(r.id) : `Expected: ${r.expect}` }}</span></span></button></li>
            </ul>
            <PrototypeFlowTrace v-else-if="dock === 'path'" across />
            <PrototypeFlowTalk v-else :step="step" class="max-w-2xl" />
          </div>
        </div>
      </section>

      <section class="hidden min-h-0 flex-col items-center gap-3 overflow-y-auto border-l border-default bg-elevated/40 p-4 2xl:flex">
        <USelect v-model="(scene as any)" class="w-full" placeholder="Running app, click through it" :items="SCENES.map((c) => ({ label: c.label, value: c.id }))" />
        <PrototypeFlowPhone :scene="scene" />
        <UButton v-if="scene" size="xs" color="neutral" variant="ghost" label="Back to the running app" @click="scene = null" />
      </section>

      <aside class="min-h-0 space-y-6 overflow-y-auto border-l border-default p-4">
        <p class="text-muted">{{ FLOW_STEPS.find((f) => f.id === step)!.ask }}</p>
        <PrototypeFlowQuestion v-for="q in step === 'grill' ? QUESTIONS : []" :id="q.id" :key="q.id" />
        <ul v-if="step === 'design'" class="divide-y divide-default">
          <li v-for="c in SCENES" :key="c.id" class="flex items-center gap-3 py-2"><UCheckbox v-model="s.scenes[c.id]" :aria-label="c.label" /><button class="min-w-0 flex-1 text-left" @click="scene = c.id"><span class="block font-medium">{{ c.label }}</span><span class="block text-muted">{{ c.note }}</span></button><UIcon v-if="scene === c.id" name="i-lucide-eye" class="size-4" /></li>
        </ul>
        <div v-if="['design', 'join', 'grill'].includes(step)" class="flex justify-center 2xl:hidden"><PrototypeFlowPhone :scene="scene" :zoom="0.85" /></div>
        <PrototypeFlowRule v-for="r in step === 'contract' ? RULES : []" :id="r.id" :key="r.id" />
        <PrototypeFlowJoin v-if="step === 'join'" />
        <template v-if="step === 'review'"><PrototypeFlowFinding v-for="f in FINDINGS" :id="f.id" :key="f.id" /><PrototypeFlowExplain /></template>
        <PrototypeFlowWord v-for="w in step === 'rewrite' ? WORDS : []" :id="w.id" :key="w.id" />
        <template v-if="step === 'lock'"><div><h3 class="font-semibold">Gaps for the agents</h3><PrototypeFlowGaps /></div><div><h3 class="font-semibold">Contracts touched</h3><PrototypeFlowRegister /></div></template>
        <template v-if="step === 'build'"><PrototypeFlowBuilding /><PrototypeFlowGaps /></template>
      </aside>
    </div>
  </div>
</template>
