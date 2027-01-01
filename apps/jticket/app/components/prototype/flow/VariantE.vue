<script setup lang="ts">
// PROTOTYPE. E — Contract book: one document you write together, top to bottom. Screens and code live in the text, and
// what you end with is the contract itself. Settled sections read as prose.
import { FINDINGS, FLOW_STEPS, GAPS, LINKS, P, QUESTIONS, RULES, SCENES, WORDS, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId }>()
const emit = defineEmits<{ go: [step: StepId] }>()
const { s, ruleText, ruleValue, passes, picked } = useFlowProto()
const TITLES: Record<StepId, string> = { grill: 'What it does', design: 'What people see', contract: 'The rules', join: 'Where it is kept', review: 'How it is put together', rewrite: 'The words in the code', lock: 'What is left for the agents', build: 'The build' }
const idx = computed(() => FLOW_STEPS.findIndex((f) => f.id === props.step))
const open = ref<Partial<Record<StepId, boolean>>>({})
const editing = (id: StepId) => id === props.step || !!open.value[id]
const ans = (q: string) => s.answers[q]
const file = ref<string>(P.service)
const jump = (id: StepId) => document.getElementById(`book-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
watch(() => props.step, (x) => { open.value = {}; nextTick(() => jump(x)) })
onMounted(() => { if (idx.value) jump(props.step) })
watch(() => s.open, (f) => { file.value = f })
</script>

<template>
  <div class="grid bg-default xl:grid-cols-[200px_minmax(0,1fr)_280px] 2xl:grid-cols-[220px_minmax(0,1fr)_320px]">
    <nav class="hidden overflow-y-auto border-r border-default px-4 py-8 text-sm xl:block" aria-label="Contents">
      <p class="mb-3 font-mono text-xs text-muted">C-014</p>
      <button v-for="(f, i) in FLOW_STEPS" :key="f.id" class="flex w-full items-center gap-2 py-1.5 text-left" :class="f.id === step ? 'font-medium text-highlighted' : 'text-muted hover:text-highlighted'" @click="i <= idx ? jump(f.id) : emit('go', f.id)"><UIcon :name="s.done[f.id] ? 'i-lucide-check' : f.id === step ? 'i-lucide-pen-line' : 'i-lucide-minus'" class="size-4" />{{ TITLES[f.id] }}</button>
    </nav>

    <main class="overflow-y-auto">
      <article class="mx-auto max-w-4xl px-8 py-10">
        <h1 class="text-4xl font-semibold tracking-tight">Pause a commitment</h1>
        <p class="mt-2 text-muted">{{ s.done.lock ? 'Locked. Agents may only propose a change.' : 'Being written with you.' }}</p>

        <section v-for="(f, i) in FLOW_STEPS" :id="`book-${f.id}`" :key="f.id" class="scroll-mt-6 border-t border-default py-8 first-of-type:mt-8" :class="i > idx && 'opacity-45'">
          <div class="mb-3 flex items-baseline justify-between gap-4"><h2 class="text-2xl font-semibold">{{ TITLES[f.id] }}</h2><UButton v-if="i < idx && !['lock', 'rewrite'].includes(f.id) && !s.done.lock" size="xs" color="neutral" variant="ghost" :label="open[f.id] ? 'Close' : 'Change'" @click="open[f.id] = !open[f.id]" /></div>
          <p v-if="i > idx" class="text-muted">Not written yet.</p>
          <template v-else>
            <!-- What it does -->
            <template v-if="f.id === 'grill'">
              <p class="max-w-prose text-lg leading-relaxed">A member who is ill or away can pause their commitment, and owes nothing on those days.<template v-if="ans('see')"> {{ ans('see') === 'group' ? 'The whole group sees that they are paused, without a reason.' : 'Only they can see that they are paused.' }}</template><template v-if="ans('missed')"> {{ ans('missed') === 'no' ? 'A day that was already missed stays missed.' : 'It may also cover days already missed.' }}</template></p>
              <p v-if="ans('all')" class="mt-3 max-w-prose text-muted">{{ ans('all') === 'out' ? 'Out of scope: pausing the whole group at once.' : 'The organiser can pause the whole group at once.' }}</p>
              <div v-if="editing('grill')" class="mt-6 space-y-8"><PrototypeFlowQuestion v-for="q in QUESTIONS" :id="q.id" :key="q.id" /></div>
            </template>
            <!-- What people see -->
            <template v-else-if="f.id === 'design'">
              <p class="mb-5 max-w-prose text-muted">Every state a member can meet.</p>
              <div class="grid gap-6 sm:grid-cols-2 2xl:grid-cols-3"><figure v-for="c in SCENES" :key="c.id"><PrototypeFlowPhone :scene="c.id" :zoom="0.78" /><figcaption class="mt-3 text-sm"><b class="font-medium">{{ c.label }}.</b> <span class="text-muted">{{ c.note }}</span><UButton v-if="editing('design')" class="mt-2 flex w-fit" size="xs" color="neutral" :variant="s.scenes[c.id] ? 'soft' : 'outline'" :icon="s.scenes[c.id] ? 'i-lucide-check' : undefined" :label="s.scenes[c.id] ? 'Approved' : 'Approve'" @click="s.scenes[c.id] = !s.scenes[c.id]" /></figcaption></figure></div>
            </template>
            <!-- The rules -->
            <template v-else-if="f.id === 'contract'">
              <div v-if="editing('contract')" class="grid gap-8 md:grid-cols-2"><PrototypeFlowRule v-for="r in RULES" :id="r.id" :key="r.id" /></div>
              <ol v-else class="max-w-prose space-y-3 text-lg"><li v-for="r in RULES" :key="r.id"><b class="font-medium">{{ ruleText(r.id) }}</b><span class="block text-base text-muted">{{ r.example }} {{ r.expect }}</span></li></ol>
              <div class="mt-6 h-96 overflow-hidden rounded-md border border-default"><PrototypeFlowCode class="h-full" :file="P.rules" :reveal="s.open === P.rules ? s.reveal : ''" /></div>
              <p v-if="RULES.some((r) => !passes(r.id))" class="mt-2 text-sm text-error">{{ RULES.filter((r) => !passes(r.id)).map((r) => `${r.constant} is ${ruleValue(r.id)}, and its example expects something else.`).join(' ') }}</p>
            </template>
            <!-- Where it is kept -->
            <template v-else-if="f.id === 'join'">
              <div class="flex flex-wrap gap-10"><PrototypeFlowJoin v-if="editing('join')" class="min-w-72 flex-1" /><ul v-else class="max-w-prose flex-1 space-y-2"><li v-for="l in LINKS" :key="l.id"><b class="font-medium">{{ l.label }}:</b> {{ l.to }}</li></ul><PrototypeFlowPhone v-if="editing('join')" :zoom="0.9" /></div>
            </template>
            <!-- How it is put together -->
            <template v-else-if="f.id === 'review'">
              <p class="mb-4 max-w-prose text-muted">What happens when Maya taps Pause. Select a part to read its code.</p>
              <PrototypeFlowTrace across />
              <div class="mt-3 h-80 overflow-hidden rounded-md border border-default"><PrototypeFlowCode class="h-full" :file="file" :reveal="s.reveal" /></div>
              <div v-if="editing('review')" class="mt-8 grid gap-8 md:grid-cols-2"><PrototypeFlowFinding v-for="x in FINDINGS" :id="x.id" :key="x.id" /><PrototypeFlowExplain class="md:col-span-2" /></div>
              <ul v-else class="mt-5 max-w-prose space-y-2"><li v-for="x in FINDINGS" :key="x.id"><b class="font-medium">{{ x.title }}:</b> {{ x.options.find((o) => o.id === s.findings[x.id])?.label }}.</li></ul>
            </template>
            <!-- The words -->
            <template v-else-if="f.id === 'rewrite'"><div v-if="editing('rewrite')" class="grid gap-8 md:grid-cols-2"><PrototypeFlowWord v-for="w in WORDS" :id="w.id" :key="w.id" /></div><p v-else class="text-muted">Seven planning comments were removed or rewritten. No code changed.</p></template>
            <template v-else-if="f.id === 'lock'"><div class="grid gap-10 md:grid-cols-2"><div><h3 class="font-semibold">Gaps</h3><PrototypeFlowGaps /></div><div><h3 class="font-semibold">Contracts this one touches</h3><PrototypeFlowRegister /></div></div></template>
            <template v-else><PrototypeFlowBuilding /><p class="mt-4 text-sm text-muted">{{ picked.filter((g) => s.built[g.id] === 'done').length }} of {{ picked.length }} gaps filled, {{ GAPS.length - picked.length }} left out.</p></template>
            <div v-if="f.id === step && step !== 'build'" class="mt-8 flex justify-end"><PrototypeFlowFinish size="lg" :step="step" @go="emit('go', $event)" /></div>
          </template>
        </section>
      </article>
    </main>

    <aside class="hidden flex-col justify-end border-l border-default p-5 xl:flex"><p class="mb-auto text-sm text-muted">{{ FLOW_STEPS[idx]!.ask }}</p><PrototypeFlowTalk :step="step" /></aside>
  </div>
</template>
