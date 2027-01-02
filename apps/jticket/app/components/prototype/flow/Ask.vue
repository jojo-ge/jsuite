<script setup lang="ts">
// PROTOTYPE. The one thing to settle now. Pointing at an answer tries it: the app and the code change, and change back.
// `phones` puts each answer's own screen on its card.
import { FINDINGS, QUESTIONS, SCENES, WALKS, shotOf, type Item, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ item: Item; step: StepId; phones?: boolean; zoom?: number }>()
const { s, answer, settleFinding, tryOption, endTry, seenWith, writes } = useFlowProto()
const q = computed(() => {
  const a = props.item.kind === 'question' && QUESTIONS.find((x) => x.id === props.item.id)
  if (a) return { title: a.q, story: a.story, options: a.options.map((o) => ({ id: o.id, label: o.label, then: o.ending, rec: 'rec' in o && !!o.rec })) }
  const f = props.item.kind === 'finding' && FINDINGS.find((x) => x.id === props.item.id)
  return !!f && { title: f.title, story: f.why, options: f.options.map((o) => ({ id: o.id, label: o.label, then: o.note, rec: 'rec' in o && !!o.rec })) }
})
const chosen = computed(() => s.trying?.id === props.item.id ? was.value : picked.value)
const picked = computed(() => s.answers[props.item.id] ?? s.findings[props.item.id])
// While an answer is only pointed at, the one that was really chosen keeps its mark.
const was = ref<string>()
function point(o: string, label: string) { if (!s.trying) was.value = picked.value; if (!props.phones) tryOption(props.item.id, o, label) }
function pick(o: string) { was.value = o; if (props.item.kind === 'question') answer(props.item.id, o); else settleFinding(props.item.id, o) }
const other = (o: string) => (q.value ? q.value.options.find((x) => x.id !== o)!.id : o)
const code = (o: string) => {
  const d = writes(props.item.id, o, other(o), props.item.file)
  const gone = writes(props.item.id, other(o), o, props.item.file)
  return d.plus.length ? { sign: '+', line: d.plus[0]!.trim() } : { sign: '−', line: gone.plus[0]?.trim() ?? '' }
}
const scene = computed(() => SCENES.find((x) => x.id === props.item.id))
const beside = computed(() => props.phones && ['scene', 'rule', 'walk', 'path'].includes(props.item.kind))
onBeforeUnmount(endTry)
watch(() => props.item.id, () => { endTry(); was.value = undefined })
</script>

<template>
  <div class="@container">
    <div :class="beside && 'flex items-start gap-10'">
      <PrototypeFlowPhone v-if="beside" v-bind="shotOf(item)" :zoom="zoom" linked :mark="item.src" />
      <div class="min-w-0 flex-1">
        <!-- a question, or a weak spot of the review -->
        <template v-if="q">
          <h2 class="max-w-3xl text-2xl font-semibold leading-tight text-highlighted @xl:text-3xl">{{ q.title }}</h2>
          <p class="mt-3 max-w-prose text-base text-muted">{{ q.story }}</p>
          <div class="mt-6 grid gap-3 @2xl:grid-cols-2">
            <div
              v-for="o in q.options"
              :key="o.id"
              role="button"
              tabindex="0"
              :aria-pressed="chosen === o.id"
              class="flex min-w-0 cursor-pointer gap-5 rounded-lg border p-4 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
              :class="chosen === o.id ? 'border-primary bg-elevated' : 'border-accented hover:border-primary hover:bg-elevated/50'"
              @mouseenter="point(o.id, o.label)"
              @mouseleave="endTry()"
              @focus="point(o.id, o.label)"
              @blur="endTry()"
              @click="pick(o.id)"
              @keydown.enter="pick(o.id)"
            >
              <PrototypeFlowPhone v-if="phones" v-bind="shotOf(item, o.id)" :as="seenWith(item.id, o.id)" still linked :mark="item.src" :zoom="zoom" />
              <div class="min-w-0 flex-1">
                <p class="flex items-start gap-2 text-lg font-medium leading-snug"><UIcon :name="chosen === o.id ? 'i-lucide-circle-check-big' : 'i-lucide-circle'" class="mt-1 size-4 shrink-0" />{{ o.label }}</p>
                <p class="mt-2 text-base text-muted">{{ o.then }}</p>
                <p class="mt-3 flex gap-2 font-mono text-xs leading-5" :class="code(o.id).sign === '+' ? 'text-success' : 'text-error'"><span>{{ code(o.id).sign }}</span><span class="min-w-0 break-words">{{ code(o.id).line }}</span></p>
                <p v-if="o.rec" class="mt-3 text-sm text-muted">Recommended</p>
              </div>
            </div>
          </div>
        </template>

        <!-- a screen -->
        <template v-else-if="scene">
          <h2 class="text-2xl font-semibold leading-tight text-highlighted @xl:text-3xl">{{ scene.label }}</h2>
          <p class="mt-3 text-base text-muted">{{ scene.who }}'s phone. {{ scene.note }}</p>
          <UButton class="mt-6" size="lg" :variant="s.scenes[scene.id] ? 'soft' : 'solid'" :icon="s.scenes[scene.id] ? 'i-lucide-check' : undefined" :label="s.scenes[scene.id] ? 'Approved' : 'Approve this screen'" @click="s.scenes[scene.id] = !s.scenes[scene.id]" />
        </template>

        <PrototypeFlowRule v-else-if="item.kind === 'rule'" :id="(item.id as any)" large />
        <template v-else-if="item.kind === 'connect'"><h2 class="mb-4 text-2xl font-semibold">Swap the fake data for the real database</h2><PrototypeFlowJoin part="links" /></template>
        <template v-else-if="item.kind === 'walk'"><h2 class="mb-4 text-2xl font-semibold">Use it for real, {{ WALKS.length }} times</h2><PrototypeFlowJoin part="walks" /></template>
        <template v-else-if="item.kind === 'path'"><h2 class="mb-4 text-2xl font-semibold">Maya taps Pause. Follow it down.</h2><PrototypeFlowTrace :across="phones" /></template>
        <PrototypeFlowExplain v-else-if="item.kind === 'explain'" large class="max-w-3xl" />
        <template v-else-if="item.kind === 'word'"><h2 class="mb-4 text-2xl font-semibold">A comment from planning</h2><PrototypeFlowWord :id="item.id" class="max-w-3xl" /></template>
        <template v-else-if="item.kind === 'gaps'"><h2 class="mb-2 text-2xl font-semibold">What should agents finish?</h2><PrototypeFlowGaps class="max-w-3xl" /></template>
        <template v-else-if="item.kind === 'contracts'"><h2 class="mb-2 text-2xl font-semibold">These contracts get fixed</h2><PrototypeFlowRegister class="max-w-3xl" /></template>
        <div v-else class="max-w-3xl"><h2 class="mb-4 text-2xl font-semibold">You can step away</h2><PrototypeFlowBuilding /><PrototypeFlowGaps class="mt-6" /></div>

        <PrototypeFlowTalk v-if="item.kind !== 'word'" :step="step" class="mt-8 max-w-xl" />
      </div>
    </div>
  </div>
</template>
