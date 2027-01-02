<script setup lang="ts">
// PROTOTYPE — throwaway (branch prototype/contract-flow). The contract- and design-driven flow, grill to
// build, in nine layouts: 1 to 3 rework B (Workshop), A to F are the first round. Switch with ?variant=. They share one in-memory state (useFlowProto), so switching
// layout keeps your place. No agent, repo or store is touched.
import { FLOW_STEPS, type StepId } from '~/composables/useFlowProto'
import W1 from '~/components/prototype/flow/Variant1.vue'
import W2 from '~/components/prototype/flow/Variant2.vue'
import W3 from '~/components/prototype/flow/Variant3.vue'
import A from '~/components/prototype/flow/VariantA.vue'
import B from '~/components/prototype/flow/VariantB.vue'
import C from '~/components/prototype/flow/VariantC.vue'
import D from '~/components/prototype/flow/VariantD.vue'
import E from '~/components/prototype/flow/VariantE.vue'
import F from '~/components/prototype/flow/VariantF.vue'

useHead({ title: 'Flow prototype' })
const VARIANTS = { 1: { name: 'Side by side', is: W1 }, 2: { name: 'In the file', is: W2 }, 3: { name: 'Every screen', is: W3 }, A: { name: 'One at a time', is: A }, B: { name: 'Workshop', is: B }, C: { name: 'Conversation', is: C }, D: { name: 'Map', is: D }, E: { name: 'Contract book', is: E }, F: { name: 'Storyboard', is: F } } as const
type V = `${keyof typeof VARIANTS}`
const route = useRoute()
const router = useRouter()
const { arrive, fill, reset } = useFlowProto()
const variant = computed<V>(() => (String(route.query.variant ?? '') in VARIANTS ? (route.query.variant as V) : '1'))
const step = computed<StepId>(() => FLOW_STEPS.find((x) => x.id === route.query.step)?.id ?? 'grill')
if (import.meta.client) watch(step, (x) => arrive(x), { immediate: true })
const go = (q: { variant?: V; step?: StepId }) => router.replace({ query: { variant: variant.value, step: step.value, ...q } })
function flip(by: number) {
  const keys = Object.keys(VARIANTS) as V[]
  go({ variant: keys[(keys.indexOf(variant.value) + by + keys.length) % keys.length] })
}
function onKey(e: KeyboardEvent) {
  const el = document.activeElement as HTMLElement | null
  if (e.metaKey || e.altKey || e.ctrlKey || (el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable))) return
  if (e.key === 'ArrowLeft') flip(-1)
  if (e.key === 'ArrowRight') flip(1)
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
function startOver() { reset(); go({ step: 'grill' }) }
</script>

<template>
  <div class="flex h-screen flex-col overflow-hidden">
    <ClientOnly>
      <component :is="VARIANTS[variant].is" :key="variant" class="min-h-0 flex-1" :step="step" @go="(x: StepId) => go({ step: x })" />
      <template #fallback><div class="grid flex-1 place-items-center text-muted">Loading the prototype</div></template>
    </ClientOnly>
    <div class="flex h-11 shrink-0 items-center gap-1 overflow-x-auto bg-neutral-900 px-3 text-sm text-white">
      <span class="mr-2 shrink-0 text-amber-400">Prototype</span>
      <button v-for="(v, k) in VARIANTS" :key="k" :title="v.name" class="shrink-0 rounded-md px-2.5 py-1" :class="[String(k) === variant ? 'bg-amber-400 font-medium text-neutral-950' : 'text-neutral-300 hover:bg-white/10', String(k) === 'A' && 'ml-4']" @click="go({ variant: String(k) as V })">{{ Number(k) || String(k) === variant || String(k) === 'B' ? `${k} ${v.name}` : k }}</button>
      <span class="ml-auto shrink-0 pl-4 text-neutral-400">Example feature, canned agent</span>
      <button class="ml-3 shrink-0 rounded-md px-2.5 py-1 text-neutral-300 hover:bg-white/10" @click="fill(step)">Do this step for me</button>
      <button class="shrink-0 rounded-md px-2.5 py-1 text-neutral-300 hover:bg-white/10" @click="startOver">Start over</button>
    </div>
  </div>
</template>

<style>
/* PROTOTYPE: the dev tools pill sits on the layout buttons. */
#nuxt-devtools-container { display: none; }
</style>
