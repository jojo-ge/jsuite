<script setup lang="ts">
// PROTOTYPE. The app being designed, as a member sees it. Its words come from the sheet's file and its limits
// from the contract's, so an edit to either shows here at once. Without a scene it is free to click through.
import { SRC, readLimits, readWords, type Scene } from '~/composables/useFlowProto'
const props = withDefaults(defineProps<{
  scene?: Scene | null; zoom?: number; still?: boolean
  /** Why it is refused, and the days on the stepper. */
  because?: 'long' | 'used'; n?: number
  /** Show this state instead of the shared one: one answer's phone beside another's. */
  as?: { files: Record<string, string>; answers: Record<string, string>; findings: Record<string, string> }
  /** Outline the part that the pointer, here or in the code, is on. */
  linked?: boolean
  /** Selecting a part opens its code instead of using the app. */
  pick?: boolean
  /** The part the current question is about. */
  mark?: string
}>(), { scene: null, zoom: 1, still: false, because: undefined, n: undefined, as: undefined, mark: undefined })
const { s, open } = useFlowProto()
const seen = computed(() => props.as ?? s)
const limits = computed(() => readLimits(seen.value.files))
const words = computed(() => readWords(seen.value.files))
const at = ref<'home' | Scene>('home')
const days = ref(4)
const used = ref(0)
const why = ref<'' | 'long' | 'used'>('')
watch([() => props.scene, () => props.because, () => props.n, () => seen.value.findings.limit, () => limits.value.days], ([x], old) => {
  if (!x && old?.length && old[0] === x) return
  at.value = x ?? 'home'
  if (x === 'refused') { why.value = props.because ?? (seen.value.findings.limit === 'pass' ? 'used' : 'long'); days.value = why.value === 'long' ? limits.value.days + 3 : 2 }
  else if (x) days.value = props.n ? Math.min(props.n, seen.value.findings.limit === 'pass' ? limits.value.days : 30) : Math.min(4, limits.value.days || 1)
}, { immediate: true })
const max = computed(() => (seen.value.findings.limit === 'pass' ? limits.value.days : 30))
watch([max, () => limits.value.days], () => { if (!props.scene && days.value > max.value) days.value = max.value })
const end = computed(() => {
  const d = new Date(2027, 0, 12 + days.value - 1)
  return days.value <= 6 ? d.toLocaleDateString('en-AU', { weekday: 'long' }) : d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })
})
const shared = computed(() => seen.value.answers.see !== 'self')
const real = computed(() => Object.values(s.links).filter((x) => x === 'real').length === 4)
function pause() {
  at.value = 'loading'
  setTimeout(() => {
    why.value = days.value > limits.value.days ? 'long' : used.value >= limits.value.pauses ? 'used' : ''
    if (!why.value) used.value++
    at.value = why.value ? 'refused' : 'paused'
  }, 700)
}
function post() { if (limits.value.post) at.value = 'home' }
const root = ref<HTMLElement | null>(null)
const part = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>('[data-src]')?.dataset.src ?? ''
function paint() {
  if (!props.linked) return
  root.value?.querySelectorAll<HTMLElement>('[data-src]').forEach((e) => {
    e.toggleAttribute('data-on', e.dataset.src === s.point)
    e.toggleAttribute('data-mark', !!props.mark && e.dataset.src === props.mark)
  })
}
watch([() => s.point, () => props.mark, at], () => nextTick(paint))
onMounted(paint)
onUpdated(paint)
function choose(e: MouseEvent) {
  if (!props.pick) return
  e.stopPropagation()
  e.preventDefault()
  const x = SRC[part(e)]
  if (x) open(x.file, x.line)
}
const sheet = computed(() => ['ask', 'loading', 'refused', 'failed'].includes(at.value))
</script>

<template>
  <div ref="root" class="tt relative flex h-[640px] w-[320px] shrink-0 flex-col overflow-hidden rounded-[28px] border-[6px] border-neutral-800 text-[14px]" :class="[still && 'pointer-events-none', pick && 'picking']" :inert="still" :style="{ zoom }" @click.capture="choose" @mouseover="linked && (s.point = part($event))" @mouseleave="linked && (s.point = '')">
    <div class="flex items-center justify-between px-4 pb-2 pt-3">
      <b class="text-[18px] tracking-tight">{{ at === 'friend' ? 'Swim January' : 'Your week' }}</b>
      <span class="rounded-full px-2 py-0.5 text-[10px] font-semibold" :class="real ? 'bg-[#e7ebe9]' : 'bg-[#d5ec55]'">{{ real ? 'Real data' : 'Fake data' }}</span>
    </div>

    <div v-if="at === 'friend'" class="space-y-2 px-4">
      <div v-for="f in [{ n: 'Tom', t: 'Posted today' }, { n: 'Maya', t: shared ? `Paused until ${end}` : 'No post yet' }, { n: 'Ines', t: 'Posted yesterday' }, { n: 'Sam', t: 'Owes one swim this week' }]" :key="f.n" :data-src="f.n === 'Maya' ? 'member' : 'friend'" class="flex items-center gap-3 rounded-[20px] bg-white p-3">
        <span class="grid size-9 place-items-center rounded-full bg-[#e7ebe9] font-bold">{{ f.n[0] }}</span>
        <span class="flex-1"><b class="block">{{ f.n }}</b><span class="text-[12px] text-[#5f634e]">{{ f.t }}</span></span>
        <UIcon v-if="f.t.startsWith('Paused')" name="i-lucide-pause" class="size-4" />
      </div>
      <button v-if="seen.answers.all === 'in'" data-src="group" class="pill w-full">Pause the whole group</button>
    </div>

    <div v-else class="space-y-3 px-4">
      <div class="rounded-[20px] bg-white p-4">
        <p class="text-[12px] text-[#5f634e]">Swim January</p>
        <b class="text-[18px] tracking-tight">Three swims a week</b>
        <template v-if="at === 'paused'">
          <p data-src="paused" class="mt-3" :class="s.bigDate ? 'text-[13px]' : ''">Paused until <b :class="s.bigDate && 'block text-[34px] leading-tight tracking-tight'">{{ end }}</b></p>
          <p data-src="hint" class="mt-1 text-[12px] text-[#5f634e]">{{ limits.post ? words.hint : 'Posting does not end your pause.' }}</p>
          <button data-src="post" class="pill mt-4 w-full" @click="post">Post a swim</button>
        </template>
        <template v-else>
          <div data-src="week" class="mt-3 flex gap-1.5"><span v-for="d in 7" :key="d" class="h-7 flex-1 rounded-full" :class="d === 1 || d === 3 ? 'bg-[#103a27]' : 'bg-[#eceae3]'" /></div>
          <p class="mt-2 text-[12px] text-[#5f634e]">One swim to go this week</p>
          <button data-src="post" class="pill mt-4 w-full">Post a swim</button>
          <button data-src="open" class="mt-2 w-full py-2 text-[13px] font-semibold underline underline-offset-4" @click="at = 'ask'">{{ words.title || 'Pause' }}</button>
        </template>
      </div>
    </div>

    <div v-if="sheet" class="absolute inset-0 flex items-end bg-[#1c1e14]/50">
      <div class="w-full rounded-t-[28px] bg-white p-5">
        <div class="flex items-start justify-between gap-3"><b data-src="title" class="text-[20px] leading-tight tracking-tight">{{ words.title }}</b><button aria-label="Close" @click="at = 'home'"><UIcon name="i-lucide-x" class="size-5" /></button></div>
        <p data-src="line" class="mt-1 text-[13px] text-[#5f634e]">{{ words.line }}</p>
        <div data-src="from" class="mt-4 flex gap-1.5 text-[12px] font-semibold">
          <span class="flex-1 rounded-full py-1.5 text-center" :class="limits.missed ? 'bg-[#103a27] text-[#f8f6f1]' : 'text-[#5f634e]/50 line-through'">Mon, missed</span>
          <span class="flex-1 rounded-full py-1.5 text-center" :class="limits.missed ? 'bg-[#eceae3]' : 'bg-[#103a27] text-[#f8f6f1]'">Today</span>
          <span class="flex-1 rounded-full bg-[#eceae3] py-1.5 text-center">Tomorrow</span>
        </div>
        <div data-src="stepper" class="my-4 flex items-center justify-between">
          <button class="grid size-11 place-items-center rounded-full bg-[#eceae3] text-xl" aria-label="Fewer days" @click="days = Math.max(1, days - 1)">−</button>
          <span class="text-center"><b class="block text-[30px] leading-none">{{ days }}</b><span class="text-[12px] text-[#5f634e]">{{ days === 1 ? 'day' : 'days' }}, until {{ end }}</span></span>
          <button class="grid size-11 place-items-center rounded-full bg-[#eceae3] text-xl" :class="days >= max && 'opacity-35'" aria-label="More days" @click="days = Math.min(max, days + 1)">+</button>
        </div>
        <p v-if="at === 'refused'" data-src="refusal" class="mb-3 rounded-[12px] bg-[#fdf2f0] p-3 text-[13px] text-[#8e1d16]">{{ why === 'used' ? `You have used your ${limits.pauses === 1 ? 'pause' : `${limits.pauses} pauses`} for this season.` : `A pause is at most ${limits.days} ${limits.days === 1 ? 'day' : 'days'}. Pick fewer.` }}</p>
        <p v-if="at === 'failed'" data-src="refusal" class="mb-3 rounded-[12px] bg-[#fdf2f0] p-3 text-[13px] text-[#8e1d16]">You are offline, so nothing was saved. Try again when you are back.</p>
        <button data-src="button" class="pill w-full" :disabled="at === 'loading'" @click="pause"><UIcon v-if="at === 'loading'" name="i-lucide-loader-circle" class="size-4 animate-spin" />{{ at === 'loading' ? 'Pausing' : at === 'failed' ? 'Try again' : words.button }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tt { background: #f8f6f1; color: #1c1e14; font-family: Montserrat, ui-sans-serif, system-ui, sans-serif; }
.pill { display: flex; align-items: center; justify-content: center; gap: 8px; border-radius: 999px; background: #103a27; color: #f8f6f1; padding: 11px 18px; font-weight: 600; }
.pill:disabled { opacity: .7; }
[data-src] { outline-offset: 4px; }
[data-mark] { outline: 2px dashed #d97706; }
[data-on] { outline: 2px solid #2563eb; }
.picking, .picking * { cursor: pointer; }
</style>
