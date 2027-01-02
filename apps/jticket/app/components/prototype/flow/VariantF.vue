<script setup lang="ts">
// PROTOTYPE. F — Storyboard: the example is the spine. Each column is a moment in Maya's story, each row a layer of the
// product under it, and each step fills in one row.
import { FINDINGS, FLOW_STEPS, GAPS, LINKS, P, QUESTIONS, RULES, SCENES, TRACE, WORDS, type RuleId, type Scene, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, open, ruleText, passes } = useFlowProto()
type M = { id: string; when: string; what: string; scene: Scene; q?: string; rule?: RuleId; link?: string; trace: string; finding?: string; words: string[]; gaps: string[] }
const MOMENTS: M[] = [
  { id: 'm1', when: 'Tuesday', what: 'Maya has the flu and asks for a pause.', scene: 'ask', q: 'missed', rule: 'missed', link: 'route', trace: 't1', finding: 'limit', words: ['c5', 'c4'], gaps: ['g6'] },
  { id: 'm2', when: 'A second later', what: 'Her phone is slow. She taps again.', scene: 'loading', link: 'service', trace: 't4', words: ['c3'], gaps: ['g2', 'g3'] },
  { id: 'm3', when: 'Tuesday to Friday', what: 'She is paused, and owes no swim.', scene: 'paused', rule: 'post', link: 'table', trace: 't6', finding: 'two-facts', words: ['c7'], gaps: ['g1', 'g4'] },
  { id: 'm4', when: 'Wednesday', what: 'Tom opens the group.', scene: 'friend', q: 'see', link: 'feed', trace: 't2', words: ['c6'], gaps: [] },
  { id: 'm5', when: 'The next week', what: 'Tom asks for more days than he can have.', scene: 'refused', q: 'all', rule: 'length', trace: 't5', words: ['c1', 'c2'], gaps: [] },
  { id: 'm6', when: 'February', what: 'Maya asks again, on a train.', scene: 'failed', rule: 'once', trace: 't3', words: [], gaps: ['g5'] },
]
const ROWS: { id: string; label: string; steps: StepId[] }[] = [
  { id: 'story', label: 'Story', steps: ['grill'] }, { id: 'screen', label: 'Screen', steps: ['design'] }, { id: 'rule', label: 'Rule', steps: ['contract'] },
  { id: 'real', label: 'Data', steps: ['join'] }, { id: 'code', label: 'Code', steps: ['review'] }, { id: 'words', label: 'Comments', steps: ['rewrite'] }, { id: 'gaps', label: 'Left to do', steps: ['lock', 'build'] },
]
const row = computed(() => ROWS.find((r) => r.steps.includes(props.step))!.id)
const col = ref('m1')
const m = computed(() => MOMENTS.find((x) => x.id === col.value)!)
const tr = (id: string) => TRACE.find((t) => t.id === id)!
function state(x: M, r: string): 'none' | 'todo' | 'done' {
  const of = (ids: string[], o: Record<string, unknown>) => (!ids.length ? 'none' : ids.every((i) => o[i]) ? 'done' : 'todo')
  if (r === 'story') return of(x.q ? [x.q] : [], s.answers)
  if (r === 'screen') return of([x.scene], s.scenes)
  if (r === 'rule') return of(x.rule ? [x.rule] : [], s.rules)
  if (r === 'real') return x.link ? (s.links[x.link] === 'real' ? 'done' : 'todo') : 'none'
  if (r === 'code') return s.traced[x.trace] && (!x.finding || s.findings[x.finding]) ? 'done' : 'todo'
  if (r === 'words') return of(x.words, s.words)
  const g = x.gaps.filter((i) => s.gaps[i])
  return !g.length ? 'none' : g.every((i) => s.built[i] === 'done') ? 'done' : 'todo'
}
function pick(id: string, r = row.value) {
  const target = ROWS.find((y) => y.id === r)!
  if (r !== row.value) emit('go', target.steps[0]!)
  col.value = id
  show()
}
function show() {
  const x = m.value
  if (row.value === 'rule' && x.rule) open(P.rules, RULES.find((r) => r.id === x.rule)!.line)
  if (row.value === 'real' && x.link) open(LINKS.find((l) => l.id === x.link)!.file)
  if (row.value === 'code') { s.traced[x.trace] = true; open(tr(x.trace).file, tr(x.trace).line) }
  if (row.value === 'words') { const w = WORDS.find((y) => y.id === x.words[0]); if (w) open(w.file, s.words[w.id] ? '' : w.before.trim()) }
}
const nextOne = computed(() => MOMENTS.find((x) => x.id !== col.value && state(x, row.value) === 'todo'))
watch(row, () => { col.value = (MOMENTS.find((x) => state(x, row.value) === 'todo') ?? MOMENTS[0]!).id; show() }, { immediate: true })
// A row stays empty until its step is reached: the board fills in from the top.
const reached = (r: (typeof ROWS)[number]) => r.id === row.value || s.done[r.steps[0]!]
const codeBeside = computed(() => ['rule', 'real', 'code', 'words'].includes(row.value))
</script>

<template>
  <div class="grid grid-rows-[auto_fit-content(56%)_minmax(0,1fr)] bg-default text-sm">
    <header class="flex items-center gap-4 border-b border-default px-5 py-2.5"><b class="text-base font-semibold">Pause a commitment</b><span class="text-muted">{{ FLOW_STEPS.find((f) => f.id === step)!.ask }}</span><PrototypeFlowFinish class="ml-auto" :step="step" @go="emit('go', $event)" /></header>

    <div class="overflow-auto">
      <table class="w-full min-w-[1000px] table-fixed border-collapse">
        <colgroup><col class="w-28"><col v-for="x in MOMENTS" :key="x.id"></colgroup>
        <tbody>
          <tr v-for="r in ROWS" :key="r.id" class="border-b border-default" :class="r.id === row ? 'bg-elevated/60' : ''">
            <th scope="row" class="px-4 py-2 text-left align-top"><button class="font-medium" :class="r.id === row ? 'text-highlighted' : 'text-muted hover:text-highlighted'" @click="r.id !== row && emit('go', r.steps[0]!)">{{ r.label }}</button></th>
            <td v-for="x in MOMENTS" :key="x.id" class="border-l border-default p-0 align-top" :class="col === x.id && 'bg-elevated/60'">
              <button class="flex h-full w-full items-start gap-1.5 px-3 py-2 text-left" :class="col === x.id && r.id === row && 'outline-2 -outline-offset-2 outline-primary'" @click="pick(x.id, r.id)">
                <span v-if="reached(r)" class="min-w-0 flex-1">
                  <template v-if="r.id === 'story'"><span class="block text-xs text-muted">{{ x.when }}</span><span class="block font-medium">{{ x.what }}</span><span v-if="x.q && s.answers[x.q]" class="mt-1 block text-muted">{{ QUESTIONS.find((q) => q.id === x.q)!.options.find((o) => o.id === s.answers[x.q!])!.label }}</span><span v-else-if="x.q" class="mt-1 block">{{ QUESTIONS.find((q) => q.id === x.q)!.q }}</span></template>
                  <span v-else-if="r.id === 'screen'" class="flex overflow-hidden rounded-sm" :class="[row === 'screen' ? 'h-[272px]' : 'h-28', ['paused', 'friend'].includes(x.scene) ? 'items-start' : 'items-end']"><PrototypeFlowPhone :scene="x.scene" :zoom="0.42" still /></span>
                  <template v-else-if="r.id === 'rule'"><span v-if="x.rule" :class="!passes(x.rule) && 'text-error'">{{ ruleText(x.rule) }}</span></template>
                  <template v-else-if="r.id === 'real'"><span v-if="x.link">{{ s.links[x.link] === 'real' ? 'Real' : 'Fake' }}: {{ LINKS.find((l) => l.id === x.link)![s.links[x.link] === 'real' ? 'to' : 'from'] }}</span></template>
                  <template v-else-if="r.id === 'code'"><span class="block truncate font-mono text-[13px]">{{ tr(x.trace).label }}</span><span v-if="x.finding" class="block" :class="s.findings[x.finding] ? 'text-muted' : ''">{{ FINDINGS.find((f) => f.id === x.finding)!.title }}</span></template>
                  <template v-else-if="r.id === 'words'"><span v-if="x.words.length">{{ x.words.filter((w) => !s.words[w]).length || 'None' }} left</span></template>
                  <template v-else><span v-for="g in x.gaps" :key="g" class="block" :class="!s.gaps[g] && 'text-dimmed line-through'">{{ GAPS.find((y) => y.id === g)!.title }}</span></template>
                </span>
                <UIcon v-if="reached(r) && state(x, r.id) !== 'none' && !(r.id === 'gaps' && step !== 'build')" :name="state(x, r.id) === 'done' ? 'i-lucide-check' : 'i-lucide-circle-dashed'" class="mt-0.5 size-4 shrink-0" :class="state(x, r.id) === 'done' ? 'text-success' : 'text-dimmed'" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="grid min-h-0 border-t-2 border-accented" :class="codeBeside ? 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : 'grid-cols-[minmax(0,1fr)_auto]'">
      <div class="min-h-0 overflow-y-auto p-5">
        <div class="mb-4 flex items-start justify-between gap-4"><p class="text-muted">{{ m.when }}. {{ m.what }}</p><UButton v-if="nextOne" size="sm" color="neutral" variant="outline" trailing-icon="i-lucide-arrow-right" :label="nextOne.when" @click="pick(nextOne.id)" /></div>
        <div class="max-w-2xl space-y-5">
          <template v-if="row === 'story'"><PrototypeFlowQuestion v-if="m.q" :id="m.q" :key="m.q" /><p v-else>Nothing to settle in this moment.</p></template>
          <template v-else-if="row === 'screen'"><h3 class="text-xl font-semibold">{{ SCENES.find((c) => c.id === m.scene)!.label }}</h3><p>{{ SCENES.find((c) => c.id === m.scene)!.note }}</p><UButton :variant="s.scenes[m.scene] ? 'soft' : 'solid'" :label="s.scenes[m.scene] ? 'Approved' : 'Approve this screen'" @click="s.scenes[m.scene] = true" /><PrototypeFlowTalk step="design" /></template>
          <template v-else-if="row === 'rule'"><PrototypeFlowRule v-if="m.rule" :id="m.rule" :key="m.rule" /><p v-else>No rule of its own in this moment.</p></template>
          <PrototypeFlowJoin v-else-if="row === 'real'" />
          <template v-else-if="row === 'code'"><p>{{ tr(m.trace).does }} <b class="font-medium">Owns:</b> {{ tr(m.trace).own }}</p><PrototypeFlowFinding v-if="m.finding" :id="m.finding" :key="m.finding" /><PrototypeFlowExplain v-if="FINDINGS.every((f) => s.findings[f.id])" /></template>
          <template v-else-if="row === 'words'"><PrototypeFlowWord v-for="w in m.words" :id="w" :key="w" /><p v-if="!m.words.length">No planning comments here.</p></template>
          <template v-else-if="step === 'lock'"><PrototypeFlowGaps /><PrototypeFlowRegister /></template>
          <template v-else><PrototypeFlowBuilding /><PrototypeFlowGaps /></template>
        </div>
      </div>
      <PrototypeFlowCode v-if="codeBeside" class="border-l border-default" :file="s.open" :reveal="s.reveal" />
      <div v-else class="overflow-y-auto border-l border-default bg-elevated/40 p-5"><PrototypeFlowPhone :scene="row === 'gaps' ? null : m.scene" :zoom="0.9" /></div>
    </div>
  </div>
</template>
