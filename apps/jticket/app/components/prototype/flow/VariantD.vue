<script setup lang="ts">
// PROTOTYPE. D — Map: the feature as a diagram of its parts. Each step lights up the parts that need you, and the
// work is done on the part itself. Built for knowing where things live.
import { FINDINGS, FLOW_STEPS, GAPS, LINKS, P, QUESTIONS, RULES, SCENES, TRACE, WORDS, type Scene, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, open, connect } = useFlowProto()
type N = { id: string; label: string; sub: string; x: number; y: number; file?: string; scenes?: Scene[]; qs?: string[]; rules?: boolean; link?: string; findings?: string[]; gaps?: string[]; trace?: string }
const NODES: N[] = [
  { id: 'idea', label: 'Pause a commitment', sub: 'The feature', x: 12, y: 12, qs: ['all'] },
  { id: 'sheet', label: 'Pause sheet', sub: 'Screen, Maya', x: 12, y: 44, file: P.sheet, scenes: ['ask', 'loading', 'refused', 'failed'], findings: ['limit'], trace: 't1', gaps: ['g6'] },
  { id: 'card', label: 'Commitment card', sub: 'Screen, Maya', x: 12, y: 76, file: P.sheet, scenes: ['paused'], gaps: ['g1'] },
  { id: 'use', label: 'usePauseCommitment', sub: 'Composable', x: 37, y: 44, file: P.use, link: 'feed', trace: 't2', gaps: ['g3'] },
  { id: 'feed', label: 'Group feed', sub: 'Screen, Tom', x: 37, y: 80, scenes: ['friend'], qs: ['see'] },
  { id: 'route', label: 'POST …/pause', sub: 'Route', x: 61, y: 44, file: P.route, link: 'route', trace: 't3' },
  { id: 'rules', label: 'The contract', sub: 'Every rule', x: 61, y: 12, file: P.rules, qs: ['missed'], rules: true, trace: 't5' },
  { id: 'service', label: 'PauseService', sub: 'Service', x: 86, y: 30, file: P.service, link: 'service', findings: ['two-facts'], trace: 't4', gaps: ['g2'] },
  { id: 'table', label: 'commitment_pause', sub: 'Storage', x: 86, y: 70, file: P.schema, link: 'table', trace: 't6', gaps: ['g4', 'g5'] },
]
const EDGES: [string, string][] = [['idea', 'sheet'], ['sheet', 'use'], ['use', 'route'], ['route', 'service'], ['service', 'rules'], ['service', 'table'], ['use', 'feed'], ['sheet', 'card']]
const by = (id: string) => NODES.find((n) => n.id === id)!
const picked = ref('idea')
const node = computed(() => by(picked.value))
const words = (n: N) => (n.id === 'card' ? [] : WORDS.filter((w) => w.file === n.file))
/** [done, all] of what this step asks on a part. */
function work(n: N): [number, number] {
  const c = (ids: string[] | undefined, o: Record<string, unknown>): [number, number] => [(ids ?? []).filter((i) => o[i]).length, ids?.length ?? 0]
  switch (props.step) {
    case 'grill': return c(n.qs, s.answers)
    case 'design': return c(n.scenes, s.scenes)
    case 'contract': return n.rules ? c(RULES.map((r) => r.id), s.rules) : [0, 0]
    case 'join': return n.link ? [s.links[n.link] === 'real' ? 1 : 0, 1] : n.id === 'idea' ? [Object.values(s.walks).filter(Boolean).length, 3] : [0, 0]
    case 'review': { const f = c(n.findings, s.findings); return n.id === 'idea' ? [s.explainedOk ? 1 : 0, 1] : [f[0] + (n.trace && s.traced[n.trace] ? 1 : 0), f[1] + (n.trace ? 1 : 0)] }
    case 'rewrite': return c(words(n).map((w) => w.id), s.words)
    case 'build': { const g = (n.gaps ?? []).filter((i) => s.gaps[i]); return [g.filter((i) => s.built[i] === 'done').length, g.length] }
    default: return [0, n.gaps?.length ?? 0]
  }
}
const todo = (n: N) => { const [d, a] = work(n); return a > d }
function pick(id: string) {
  picked.value = id
  const n = by(id)
  const t = TRACE.find((x) => x.id === n.trace)
  if (props.step === 'review' && t) s.traced[t.id] = true
  if (n.file) open(n.file, props.step === 'review' ? t?.line : '')
  scene.value = n.scenes?.[0] ?? null
}
const scene = ref<Scene | null>(null)
watch(() => props.step, () => pick((NODES.find((n) => todo(n)) ?? NODES[0]!).id), { immediate: true })
const nextPart = computed(() => NODES.find((n) => n.id !== picked.value && todo(n)))
const showCode = computed(() => !!node.value.file && !['grill', 'design'].includes(props.step))
const trace = computed(() => TRACE.find((t) => t.id === node.value.trace))
</script>

<template>
  <div class="grid grid-rows-[auto_minmax(0,1fr)] bg-default text-sm">
    <header class="flex items-center gap-1 overflow-x-auto border-b border-default px-4 py-2">
      <button v-for="(f, i) in FLOW_STEPS" :key="f.id" class="flex shrink-0 items-center gap-2 rounded-full py-1 pl-1 pr-3" :class="f.id === step ? 'bg-elevated font-medium text-highlighted' : 'text-muted hover:text-highlighted'" @click="emit('go', f.id)"><span class="grid size-6 place-items-center rounded-full text-xs" :class="s.done[f.id] ? 'bg-primary text-inverted' : 'border border-accented'"><UIcon v-if="s.done[f.id]" name="i-lucide-check" class="size-3.5" /><template v-else>{{ i + 1 }}</template></span>{{ f.label }}</button>
      <span class="ml-auto pr-4 text-muted">{{ FLOW_STEPS.find((f) => f.id === step)!.ask }}</span>
      <PrototypeFlowFinish class="shrink-0" :step="step" @go="emit('go', $event)" />
    </header>
    <div class="grid min-h-0 grid-cols-[minmax(0,1fr)_minmax(420px,40%)]">
      <div class="relative min-h-0 overflow-hidden bg-elevated/40">
        <svg class="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line v-for="e in EDGES" :key="e.join()" :x1="by(e[0]).x" :y1="by(e[0]).y" :x2="by(e[1]).x" :y2="by(e[1]).y" vector-effect="non-scaling-stroke" :stroke-width="step === 'review' ? 2 : 1.5" class="stroke-[var(--ui-border-accented)]" :class="picked && (e[0] === picked || e[1] === picked) && 'stroke-[var(--ui-text-highlighted)]'" :stroke-dasharray="step === 'join' && !Object.values(s.links).includes('real') ? '4 4' : undefined" />
        </svg>
        <button
          v-for="n in NODES"
          :key="n.id"
          class="absolute w-40 2xl:w-56 -translate-x-1/2 -translate-y-1/2 rounded-md border bg-default px-2.5 py-3 text-left transition-shadow"
          :class="[picked === n.id ? 'border-primary shadow-lg' : 'border-accented hover:shadow', !todo(n) && picked !== n.id && 'text-muted']"
          :style="{ left: `${n.x}%`, top: `${n.y}%` }"
          @click="pick(n.id)"
        >
          <span class="flex items-center gap-1.5 text-xs text-muted">{{ n.sub }}<UIcon v-if="s.done.lock && (n.id === 'rules' || n.scenes)" name="i-lucide-lock" class="size-3" /></span>
          <span class="block truncate font-medium">{{ n.label }}</span>
          <span v-if="work(n)[1]" class="mt-1.5 flex items-center gap-1.5 text-xs" :class="todo(n) ? 'font-medium text-highlighted' : 'text-success'"><UIcon :name="todo(n) ? 'i-lucide-circle-dot' : 'i-lucide-circle-check'" class="size-3.5" />{{ step === 'lock' ? `${work(n)[1]} ${work(n)[1] === 1 ? 'gap' : 'gaps'}` : todo(n) ? `${work(n)[1] - work(n)[0]} to do` : 'Settled' }}</span>
          <span v-if="n.link && (step === 'join' || step === 'design')" class="mt-1 block text-xs text-muted">{{ s.links[n.link] === 'real' ? 'Real' : 'Fake' }}</span>
        </button>
      </div>

      <aside class="flex min-h-0 flex-col border-l border-default">
        <div class="flex shrink-0 items-center gap-3 border-b border-default px-5 py-3"><div class="min-w-0 flex-1"><h2 class="truncate text-lg font-semibold">{{ node.label }}</h2><p v-if="trace" class="text-muted">Owns: {{ trace.own }}</p></div><UButton v-if="nextPart" size="sm" color="neutral" variant="outline" trailing-icon="i-lucide-arrow-right" :label="nextPart.label" @click="pick(nextPart.id)" /></div>
        <div class="space-y-5 overflow-y-auto p-5" :class="showCode ? 'max-h-[55%] shrink-0' : 'min-h-0 flex-1'">
          <template v-if="step === 'grill'"><PrototypeFlowQuestion v-for="q in node.qs ?? []" :id="q" :key="q" /><p v-if="!node.qs" class="text-muted">Nothing to settle on this part.</p></template>
          <template v-else-if="step === 'design' && node.scenes">
            <div class="flex flex-wrap gap-1.5"><UButton v-for="c in node.scenes" :key="c" size="sm" color="neutral" :variant="scene === c ? 'soft' : 'outline'" :icon="s.scenes[c] ? 'i-lucide-check' : undefined" :label="SCENES.find((x) => x.id === c)!.label" @click="scene = c" /></div>
            <div class="flex flex-wrap items-start gap-5"><PrototypeFlowPhone :scene="scene" :zoom="0.85" /><div class="min-w-52 flex-1 space-y-4"><UButton v-if="scene" block :variant="s.scenes[scene] ? 'soft' : 'solid'" :label="s.scenes[scene] ? 'Approved' : 'Approve this screen'" @click="s.scenes[scene] = true" /><PrototypeFlowTalk step="design" /></div></div>
          </template>
          <PrototypeFlowRule v-for="r in step === 'contract' && node.rules ? RULES : []" :id="r.id" :key="r.id" />
          <template v-if="step === 'join'">
            <PrototypeFlowJoin v-if="node.id === 'idea'" part="walks" />
            <div v-if="node.link"><p>{{ s.links[node.link] === 'real' ? `Real: ${LINKS.find((l) => l.id === node.link)!.to}` : `Fake: ${LINKS.find((l) => l.id === node.link)!.from}` }}</p><UButton v-if="s.links[node.link] !== 'real'" class="mt-3" :loading="s.links[node.link] === 'busy'" label="Connect the real one" @click="connect(node.link)" /></div>
            <PrototypeFlowPhone v-if="node.id === 'idea' || node.scenes" :zoom="0.85" />
          </template>
          <template v-if="step === 'review'"><p v-if="trace">{{ trace.does }}</p><PrototypeFlowFinding v-for="f in node.findings ?? []" :id="f" :key="f" /><PrototypeFlowExplain v-if="node.id === 'idea'" /></template>
          <PrototypeFlowWord v-for="w in step === 'rewrite' ? words(node) : []" :id="w.id" :key="w.id" />
          <template v-if="step === 'lock'">
            <label v-for="g in GAPS.filter((x) => node.gaps?.includes(x.id))" :key="g.id" class="flex items-start gap-3"><UCheckbox v-model="s.gaps[g.id]" class="mt-0.5" /><span><span class="block font-medium">{{ g.title }}</span><span class="block text-muted">{{ g.why }}</span></span></label>
            <PrototypeFlowRegister v-if="node.id === 'rules' || node.id === 'idea'" />
          </template>
          <template v-if="step === 'build'"><PrototypeFlowBuilding /><PrototypeFlowGaps /></template>
          <p v-if="step !== 'grill' && !work(node)[1] && step !== 'build' && !(step === 'lock' && ['rules', 'idea'].includes(node.id))" class="text-muted">This step needs nothing on this part.</p>
        </div>
        <PrototypeFlowCode v-if="showCode" class="flex-1 border-t border-default" :file="s.open" :reveal="s.reveal" />
      </aside>
    </div>
  </div>
</template>
