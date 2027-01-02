<script setup lang="ts">
// PROTOTYPE. C — Conversation: the whole flow is one thread. The agent puts things on the table; you answer in place.
import { FINDINGS, FLOW_STEPS, P, QUESTIONS, RULES, SCENES, WORDS, type Scene, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, open, left, ruleText } = useFlowProto()
const table = ref<'phone' | 'code' | 'path' | 'contract'>('phone')
const scene = ref<Scene | null>(null)
const idx = computed(() => FLOW_STEPS.findIndex((f) => f.id === props.step))
const past = computed(() => FLOW_STEPS.slice(0, idx.value))
const opened = ref<StepId | ''>('')
const LINES: Record<StepId, string> = {
  grill: 'You want members to be able to pause. I read how commitments work today, and three things are open. I will take them one at a time.',
  design: 'I built six screens on fake data. They are on the right. Go through them, and tell me what is off.',
  contract: 'Now the rules. I wrote each one as a line of code with an example. Change the number or the code, whichever is easier.',
  join: 'The screens and the rules are settled, so I can take the fake data out. Then it is your turn to try it.',
  review: 'It works. Before I hand it over, let me show you how it is put together, and two things that I am not happy with.',
  rewrite: 'An agent that never saw this conversation has gone through what we wrote. Seven comments only made sense to us.',
  lock: 'This is what the MVP does not do yet. Take out what you do not want built. After this, the contract is fixed.',
  build: 'I am on it. I will only write here if the contract has no answer.',
}
const summary = (x: StepId) => ({
  grill: QUESTIONS.map((q) => q.options.find((o) => o.id === s.answers[q.id])?.label).filter(Boolean).join('. '),
  design: `${SCENES.length} screens approved`, contract: RULES.map((r) => ruleText(r.id)).join(' '), join: 'Real data, and you walked through it',
  review: FINDINGS.map((f) => f.options.find((o) => o.id === s.findings[f.id])?.label).filter(Boolean).join('. '), rewrite: 'Seven planning comments replaced', lock: 'Contract fixed', build: '',
}[x])
// The next unanswered thing only: the thread grows as you answer.
const upTo = <T extends { id: string }>(list: T[], done: Record<string, unknown>) => list.slice(0, (list.findIndex((x) => !done[x.id]) + 1) || list.length)
const end = ref<HTMLElement | null>(null)
const down = () => nextTick(() => end.value?.scrollIntoView({ behavior: 'smooth', block: 'end' }))
watch(() => props.step, (x) => {
  table.value = ({ grill: 'phone', design: 'phone', contract: 'code', join: 'phone', review: 'path', rewrite: 'code', lock: 'contract', build: 'contract' } as const)[x]
  scene.value = x === 'design' ? 'ask' : x === 'grill' ? 'friend' : null
  if (x === 'contract') open(P.rules, 'MAX_PAUSE_DAYS =')
  down()
}, { immediate: true })
watch([() => s.chat.length, () => Object.keys(s.answers).length, () => Object.keys(s.findings).length, () => s.phase], down)
watch(() => s.reveal + s.open, () => { if (['contract', 'review', 'rewrite', 'join'].includes(props.step) && s.reveal) table.value = 'code' })
const chat = computed(() => s.chat.filter((c) => c.step === props.step))
</script>

<template>
  <div class="grid bg-default lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
    <section class="flex min-h-0 flex-col">
      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto max-w-2xl px-6 py-8">
          <h1 class="mb-6 text-2xl font-semibold">Pause a commitment</h1>
          <div v-for="p in past" :key="p.id" class="mb-2 border-b border-default pb-2 text-sm">
            <button class="flex w-full items-start gap-3 text-left" :aria-expanded="opened === p.id" @click="opened = opened === p.id ? '' : p.id"><UIcon name="i-lucide-check" class="mt-0.5 size-4 shrink-0" /><span class="w-24 shrink-0 font-medium">{{ p.label }}</span><span class="flex-1 text-muted">{{ summary(p.id) }}</span></button>
            <div v-if="opened === p.id" class="py-3 pl-7"><p class="text-muted">{{ LINES[p.id] }}</p><UButton class="mt-2" size="xs" color="neutral" variant="outline" label="Go back to this" @click="emit('go', p.id)" /></div>
          </div>

          <div class="mt-8 space-y-6">
            <p class="text-base">{{ LINES[step] }}</p>
            <template v-if="step === 'grill'"><div v-for="q in upTo(QUESTIONS, s.answers)" :key="q.id"><PrototypeFlowQuestion :id="q.id" @answered="scene = q.id === 'missed' ? 'ask' : 'friend'" /></div></template>
            <div v-if="step === 'design'" class="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div v-for="c in SCENES" :key="c.id" class="rounded-md border p-2 text-sm" :class="scene === c.id ? 'border-primary' : 'border-default'">
                <button class="block h-[290px] w-full overflow-hidden rounded-sm bg-elevated" :aria-label="`Show ${c.label}`" @click="scene = c.id; table = 'phone'"><PrototypeFlowPhone class="mx-auto mt-2" :scene="c.id" :zoom="0.42" still /></button>
                <span class="mt-2 block font-medium">{{ c.label }}</span>
                <UButton class="mt-1.5" size="xs" block :variant="s.scenes[c.id] ? 'soft' : 'outline'" color="neutral" :icon="s.scenes[c.id] ? 'i-lucide-check' : undefined" :label="s.scenes[c.id] ? 'Approved' : 'Approve'" @click="s.scenes[c.id] = !s.scenes[c.id]" />
              </div>
            </div>
            <PrototypeFlowRule v-for="r in step === 'contract' ? upTo(RULES, s.rules) : []" :id="r.id" :key="r.id" class="rounded-md border border-default p-4" />
            <PrototypeFlowJoin v-if="step === 'join'" class="rounded-md border border-default p-4" />
            <template v-if="step === 'review'"><UButton color="neutral" variant="outline" icon="i-lucide-waypoints" label="Show me the path" @click="table = 'path'" /><PrototypeFlowFinding v-for="f in upTo(FINDINGS, s.findings)" :id="f.id" :key="f.id" /><PrototypeFlowExplain v-if="FINDINGS.every((f) => s.findings[f.id])" /></template>
            <PrototypeFlowWord v-for="w in step === 'rewrite' ? WORDS : []" :id="w.id" :key="w.id" class="rounded-md border border-default p-4" />
            <PrototypeFlowGaps v-if="step === 'lock' || step === 'build'" />
            <PrototypeFlowBuilding v-if="step === 'build'" />
            <div v-for="c in chat" :key="c.id" :class="c.who === 'you' ? 'ml-16 rounded-md bg-elevated px-4 py-2.5' : ''">{{ c.text }}</div>
            <PrototypeFlowFinish v-if="step !== 'build' && !left(step)" size="lg" :step="step" @go="emit('go', $event)" />
          </div>
          <div ref="end" class="h-6" />
        </div>
      </div>
      <div class="shrink-0 border-t border-default px-6 py-3"><div class="mx-auto max-w-2xl"><PrototypeFlowTalk :step="step" :thread="false" /></div></div>
    </section>

    <section class="flex min-h-0 flex-col border-l border-default bg-elevated/40">
      <div class="flex shrink-0 items-center gap-1 border-b border-default px-3 py-2"><UButton v-for="t in ([['phone', 'App'], ['code', 'Code'], ['path', 'Path'], ['contract', 'Contracts']] as const)" :key="t[0]" size="sm" color="neutral" :variant="table === t[0] ? 'soft' : 'ghost'" :label="t[1]" @click="table = t[0]" /><UButton v-if="table === 'phone' && scene" class="ml-auto" size="xs" color="neutral" variant="ghost" label="Click through it" @click="scene = null" /></div>
      <div v-if="table === 'phone'" class="m-auto max-h-full overflow-auto p-6"><PrototypeFlowPhone :scene="scene" /></div>
      <template v-else-if="table === 'code'">
        <div class="flex shrink-0 flex-wrap gap-1 border-b border-default px-3 py-1.5"><button v-for="f in Object.values(P)" :key="f" class="rounded px-2 py-0.5 font-mono text-xs" :class="s.open === f ? 'bg-accented' : 'text-muted hover:bg-elevated'" @click="open(f)">{{ f.split('/').pop() }}</button></div>
        <PrototypeFlowCode class="flex-1" :file="s.open" :reveal="s.reveal" />
      </template>
      <div v-else-if="table === 'path'" class="overflow-y-auto p-6"><PrototypeFlowTrace class="mx-auto max-w-lg" /></div>
      <div v-else class="overflow-y-auto p-6"><PrototypeFlowRegister class="mx-auto max-w-lg" /></div>
    </section>
  </div>
</template>
