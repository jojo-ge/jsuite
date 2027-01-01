<script setup lang="ts">
// PROTOTYPE. "Wire it yourself": you connect the nudge's parts in the order one tap travels, send a nudge through them, and both
// phones show what your wiring does. In the workshop it fills the waits. It is for your own recall: nothing here reaches Claude, the code or the plan.
import { CLAUDES, PARTS, STARTED, STORIES, remarks, runWiring, type Got, type PartId, type Run, type Wire } from '~/utils/wiringTrial'
import { methodOf } from '~/utils/wiringMethods'
const W = 200
const H = 84
const KEEP = 'wiring-trial'
const loose = () => Object.fromEntries(PARTS.map((p) => [p.id, p.start])) as Record<PartId, [number, number]>
const at = ref(loose())
const begin = () => STARTED.map((w) => ({ ...w }))
const wires = ref<Wire[]>(begin())
const played = ref<string[]>([])
const storyId = ref<string>(STORIES[0].id)
const memory = ref(false)
const shown = ref(false)
onMounted(() => {
  try { const k = JSON.parse(localStorage.getItem(KEEP) ?? ''); at.value = k.at; wires.value = k.wires.length || k.memory ? k.wires : begin(); played.value = k.played; memory.value = k.memory } catch { /* a fresh board */ }
  watch([at, wires, played, memory], () => localStorage.setItem(KEEP, JSON.stringify({ at: at.value, wires: wires.value, played: played.value, memory: memory.value })), { deep: true })
})

const board = ref<HTMLElement | null>(null)
const size = { width: ref(0), height: ref(0) }
const ro = import.meta.client ? new ResizeObserver(([e]) => { size.width.value = e!.contentRect.width; size.height.value = e!.contentRect.height }) : undefined
watch(board, (el, was) => { if (was) ro?.unobserve(was); if (el) ro?.observe(el) })
onUnmounted(() => ro?.disconnect())
const spot = (id: PartId) => ({ x: at.value[id][0] * Math.max(0, size.width.value - W), y: at.value[id][1] * Math.max(0, size.height.value - H) })

// ── Moving a card, and drawing a wire from its dot ──────────────────────────
const drawing = ref<{ from: PartId; x: number; y: number } | null>(null)
const over = ref<PartId | null>(null)
const picked = ref<Wire | null>(null)
const inside = (e: PointerEvent) => { const b = board.value!.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top } }
function follow(move: (e: PointerEvent) => void, end: () => void) {
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); end() }
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
}
/** The card whose method you look at. A click opens it; a drag only moves the card. */
const reading = ref<PartId | null>(null)
const method = computed(() => (reading.value ? { part: PARTS.find((p) => p.id === reading.value)!, ...methodOf(reading.value, wires.value) } : null))
let moved = false
function grab(id: PartId, e: PointerEvent) {
  moved = false
  const s = spot(id)
  const p = inside(e)
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  follow((m) => { const q = inside(m); if (!moved && Math.hypot(q.x - p.x, q.y - p.y) < 5) return; moved = true; at.value[id] = [clamp((s.x + q.x - p.x) / (size.width.value - W)), clamp((s.y + q.y - p.y) / (size.height.value - H))] }, () => {})
}
function draw(id: PartId, e: PointerEvent) {
  picked.value = null
  drawing.value = { from: id, ...inside(e) }
  follow((m) => {
    const q = inside(m)
    drawing.value = { from: id, ...q }
    over.value = PARTS.find((p) => { const s = spot(p.id); return p.id !== id && p.id !== 'button' && q.x > s.x - 12 && q.x < s.x + W + 12 && q.y > s.y - 12 && q.y < s.y + H + 12 })?.id ?? null
  }, () => { if (over.value) connect(id, over.value); drawing.value = null; over.value = null })
}
/** A part is called once: a new wire into it takes the old one's place. */
function connect(from: PartId, to: PartId) {
  let up: PartId | undefined = from
  while (up) { if (up === to) return; up = wires.value.find((w) => w.to === up)?.from }
  wires.value = [...wires.value.filter((w) => w.to !== to), { from, to }]
  touched()
}
function cut(w: Wire) { wires.value = wires.value.filter((x) => x !== w); touched() }
/** Put a call at place `n` among the calls its part makes. */
function place(w: Wire, n: number) {
  const mates = wires.value.filter((x) => x.from === w.from && x !== w)
  mates.splice(n - 1, 0, w)
  wires.value = [...wires.value.filter((x) => x.from !== w.from), ...mates]
  touched()
}
function touched() { picked.value = null; halt(); shown.value = false }

/** Side to side when two cards stand apart, so a fan of wires stays off the cards between; else from the nearest border. */
const edge = (c: { x: number; y: number }, to: { x: number; y: number }, pad: number) => {
  const dx = to.x - c.x
  const dy = to.y - c.y
  if (Math.abs(dx) > W + 60) return { x: c.x + Math.sign(dx) * (W / 2 + pad), y: c.y }
  const k = Math.min((W / 2 + pad) / Math.abs(dx || 1e-6), (H / 2 + pad) / Math.abs(dy || 1e-6), 1)
  return { x: c.x + dx * k, y: c.y + dy * k }
}
const mid = (id: PartId) => { const s = spot(id); return { x: s.x + W / 2, y: s.y + H / 2 } }
const lines = computed(() => wires.value.map((w) => {
  const a = edge(mid(w.from), mid(w.to), 10)
  const b = edge(mid(w.to), mid(w.from), 12)
  const mates = wires.value.filter((x) => x.from === w.from)
  return { w, a, b, n: mates.length > 1 ? mates.indexOf(w) + 1 : 0, tag: { x: a.x + (b.x - a.x) * 0.55, y: a.y + (b.y - a.y) * 0.55 } }
}))

// ── Sending a nudge through it ──────────────────────────────────────────────
const story = computed(() => STORIES.find((s) => s.id === storyId.value)!)
const results = computed(() => Object.fromEntries(STORIES.map((s) => [s.id, runWiring(wires.value, s)])) as Record<string, Run>)
const run = shallowRef<Run | null>(null)
const hop = ref(-1)
const dot = ref<{ x: number; y: number } | null>(null)
const ended = computed(() => !!run.value && hop.value >= run.value.hops.length)
const here = computed(() => (run.value && !ended.value ? run.value.hops[hop.value] : undefined))
const empty: Got = { push: [], email: [], bell: [] }
const got = computed(() => (ended.value ? run.value!.got : here.value?.got ?? empty))
let token = 0
function halt() { token++; run.value = null; hop.value = -1; dot.value = null }
onUnmounted(halt)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function play() {
  halt()
  reading.value = null
  const mine = token
  const r = results.value[story.value.id]!
  run.value = r
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  for (const [k, h] of r.hops.entries()) {
    if (h.from && !still) {
      const line = lines.value.find((l) => l.w.from === h.from && l.w.to === h.at)
      if (line) for (let t = 0, t0 = performance.now(); t < 1;) { t = Math.min(1, (performance.now() - t0) / 320); dot.value = { x: line.a.x + (line.b.x - line.a.x) * t, y: line.a.y + (line.b.y - line.a.y) * t }; await new Promise(requestAnimationFrame); if (mine !== token) return }
    }
    dot.value = null
    hop.value = k
    await wait(still ? 300 : 620)
    if (mine !== token) return
  }
  hop.value = r.hops.length
  if (!played.value.includes(story.value.id)) played.value.push(story.value.id)
}
function take(id: string) { halt(); storyId.value = id }
const state = (id: string) => (played.value.includes(id) ? (results.value[id]!.ok ? 'ok' : 'bad') : 'new')
const nextStory = computed(() => STORIES.find((s) => state(s.id) !== 'ok' && s.id !== story.value.id) ?? STORIES.find((s) => state(s.id) !== 'ok'))
const solved = computed(() => STORIES.every((s) => state(s.id) === 'ok'))
const notes = computed(() => (solved.value ? remarks(wires.value) : []))

// Your own wiring is kept while you look at Claude's.
let mineWas: { at: Record<PartId, [number, number]>; wires: Wire[] } | null = null
function showClaudes() {
  mineWas = JSON.parse(JSON.stringify({ at: at.value, wires: wires.value }))
  at.value = Object.fromEntries(PARTS.map((p) => [p.id, [...p.tidy]])) as Record<PartId, [number, number]>
  wires.value = CLAUDES.map((w) => ({ ...w }))
  touched()
  shown.value = true
}
function showMine() { if (mineWas) { at.value = mineWas.at; wires.value = mineWas.wires } touched() }
function again(fromMemory: boolean) { at.value = loose(); wires.value = fromMemory ? [] : begin(); played.value = []; storyId.value = STORIES[0].id; memory.value = fromMemory; touched() }
const files = computed(() => solved.value || shown.value)
const fresh = computed(() => JSON.stringify(wires.value) === JSON.stringify(STARTED))
const hint = computed(() => shown.value ? 'This is how Claude wired it.'
  : !wires.value.length ? 'From memory: start at the nudge button.'
  : fresh.value ? 'Each card is a piece of the code, and a wire means “calls”. Drag from the black dot on Nudge service to what should happen next.'
  : 'Drag from a black dot to what it calls. Click a number to change the order.')
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden bg-default text-sm">
      <header class="flex shrink-0 items-center gap-3 border-b border-default px-4 py-2">
        <b class="text-base font-semibold">Wire the nudge</b>
        <span class="text-muted">{{ hint }}</span>
        <span class="ml-auto flex gap-2">
          <UButton v-if="shown" color="neutral" variant="outline" label="Back to mine" @click="showMine" />
          <UButton v-else color="neutral" variant="ghost" label="Show Claude’s" @click="showClaudes" />
          <UButton color="neutral" variant="ghost" label="Start over" :disabled="memory ? !wires.length : fresh" @click="again(memory)" />
          <slot />
        </span>
      </header>

      <div class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_380px] 2xl:grid-cols-[minmax(0,1fr)_600px]">
        <div class="min-h-0 min-w-0 bg-elevated/40 p-6 2xl:p-12">
          <div ref="board" class="relative size-full select-none" @pointerdown.self="picked = null">
            <svg class="pointer-events-none absolute inset-0 size-full overflow-visible text-muted">
              <defs><marker id="tip" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 8 4 0 8z" fill="context-stroke" /></marker></defs>
              <g v-for="l in lines" :key="`${l.w.from}-${l.w.to}`">
                <line :x1="l.a.x" :y1="l.a.y" :x2="l.b.x" :y2="l.b.y" :stroke="picked === l.w ? 'var(--ui-text-highlighted)' : 'currentColor'" stroke-width="2" marker-end="url(#tip)" />
                <line :x1="l.a.x" :y1="l.a.y" :x2="l.b.x" :y2="l.b.y" stroke="transparent" stroke-width="20" class="pointer-events-auto cursor-pointer" @click="picked = l.w" />
              </g>
              <line v-if="drawing" :x1="mid(drawing.from).x" :y1="mid(drawing.from).y" :x2="drawing.x" :y2="drawing.y" stroke="var(--ui-text-highlighted)" stroke-width="2" stroke-dasharray="6 5" />
            </svg>

            <div
              v-for="p in PARTS"
              :key="p.id"
              :data-part="p.id"
              class="absolute flex cursor-grab touch-none items-center gap-3 rounded-lg border bg-default px-3 transition-[border-color,box-shadow] active:cursor-grabbing"
              :class="here?.at === p.id ? (here.bad ? 'border-error ring-2 ring-error' : 'border-primary ring-2 ring-primary') : over === p.id ? 'border-primary ring-2 ring-primary' : reading === p.id ? 'border-primary' : 'border-accented'"
              :style="{ width: `${W}px`, height: `${H}px`, left: `${spot(p.id).x}px`, top: `${spot(p.id).y}px` }"
              @pointerdown.prevent="grab(p.id, $event)"
              @click="!moved && (reading = p.id)"
            >
              <UIcon :name="p.icon" class="size-5 shrink-0 text-muted" />
              <span class="min-w-0">
                <button class="block max-w-full truncate text-left text-base font-medium leading-tight" :aria-label="`${p.name}: show its method`">{{ p.name }}</button>
                <span v-if="files" class="mt-0.5 block break-all font-mono text-xs leading-snug text-muted">{{ p.file }}</span>
                <span v-else-if="!memory" class="mt-0.5 block text-xs leading-snug text-muted">{{ p.does }}</span>
              </span>
              <button class="group absolute -right-4 top-1/2 grid size-8 -translate-y-1/2 cursor-crosshair touch-none place-items-center" :aria-label="`Connect ${p.name} to the next part`" @pointerdown.stop.prevent="draw(p.id, $event)" @click.stop><span class="size-4 rounded-full border-2 border-default bg-inverted transition-transform group-hover:scale-125" /></button>
              <span v-if="here?.at === p.id" class="pointer-events-none absolute -top-3 left-3 z-20 -translate-y-full whitespace-nowrap rounded-md px-2.5 py-1 text-sm font-medium" :class="here.bad ? 'bg-error text-inverted' : 'bg-inverted text-inverted'">{{ here.says }}</span>
            </div>

            <template v-for="l in lines" :key="`n-${l.w.from}-${l.w.to}`">
              <span v-if="picked === l.w" class="absolute z-30 flex items-center -translate-x-1/2 -translate-y-1/2 gap-1 rounded-md border border-default bg-default p-1 shadow-lg" :style="{ left: `${l.tag.x}px`, top: `${l.tag.y}px` }">
                <template v-if="l.n"><button v-for="k in wires.filter((x) => x.from === l.w.from).length" :key="k" class="grid size-7 place-items-center rounded-full text-xs font-semibold" :class="k === l.n ? 'bg-inverted text-inverted' : 'hover:bg-elevated'" :aria-label="`Make it step ${k}`" @click="place(l.w, k)">{{ k }}</button></template>
                <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-scissors" label="Cut" @click="cut(l.w)" />
              </span>
              <button v-else-if="l.n" class="absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-accented bg-default text-xs font-semibold" :style="{ left: `${l.tag.x}px`, top: `${l.tag.y}px` }" :aria-label="`Step ${l.n}: change or cut`" @click="picked = l.w">{{ l.n }}</button>
            </template>
            <span v-if="dot" class="pointer-events-none absolute z-10 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-4 ring-primary/25" :style="{ left: `${dot.x}px`, top: `${dot.y}px` }" />
          </div>
        </div>

        <aside class="flex min-h-0 flex-col gap-6 overflow-y-auto border-l border-default p-6 2xl:p-10">
          <section v-if="method" aria-label="The method" class="flex min-h-0 flex-col gap-4">
            <div class="flex items-start gap-2">
              <div class="min-w-0"><h2 class="text-xl font-semibold">{{ method.part.name }}</h2><p class="break-all font-mono text-xs text-muted">{{ method.part.file }}</p></div>
              <UButton class="ml-auto shrink-0" color="neutral" variant="ghost" icon="i-lucide-x" label="Close" @click="reading = null" />
            </div>
            <div class="overflow-x-auto rounded-lg border border-default bg-elevated/40 p-4 font-mono text-sm leading-7 2xl:p-5 2xl:text-base 2xl:leading-8">
              <p class="font-semibold">{{ method.head }}</p>
              <p v-for="(l, k) in method.lines" :key="k" class="border-l-2 pl-4" :class="[l.wired ? 'border-primary' : 'border-default', l.deep && '!pl-10']">
                <template v-for="(b, n) in l.bits" :key="n"><template v-if="typeof b === 'string'">{{ b }}</template><UTooltip v-else :text="b.tip" :delay-duration="0" :content="{ side: 'left', sideOffset: 12 }" :ui="{ content: 'h-auto max-w-80 px-3 py-2', text: 'whitespace-normal text-sm leading-snug' }"><button class="rounded-sm text-left underline decoration-dotted underline-offset-4 hover:bg-accented" :class="b.part ? 'cursor-pointer font-medium' : 'cursor-help'" @click="b.part && (reading = b.part)">{{ b.name }}</button></UTooltip></template>
              </p>
              <p v-if="!method.lines.length" class="border-l-2 border-default pl-4 font-sans text-muted">Nothing yet. Each wire you draw from this card adds a line.</p>
            </div>
            <p v-if="method.lines.some((l) => l.wired)" class="text-muted">The lines with a dark edge are your wires.</p>
          </section>
          <template v-else>
          <div class="grid gap-1" role="group" aria-label="What happens">
            <button v-for="s in STORIES" :key="s.id" :aria-pressed="s.id === story.id" class="flex items-center gap-3 rounded-md px-3 py-2 text-left text-base" :class="s.id === story.id ? 'bg-elevated font-medium' : 'text-muted hover:bg-elevated/60'" @click="take(s.id)">
              <UIcon :name="state(s.id) === 'ok' ? 'i-lucide-circle-check-big' : state(s.id) === 'bad' ? 'i-lucide-circle-x' : 'i-lucide-circle'" class="size-4 shrink-0" :class="state(s.id) === 'ok' ? 'text-success' : state(s.id) === 'bad' ? 'text-error' : ''" />{{ s.title }}
            </button>
          </div>

          <div class="grid grid-cols-2 gap-4">
            <div class="flex h-72 flex-col rounded-3xl border border-accented p-4 2xl:h-96">
              <b class="text-center font-medium">{{ story.senders.length > 1 ? 'Tom and three friends' : story.senders[0] }}</b>
              <div class="grid flex-1 place-content-center gap-3 text-center">
                <span class="rounded-full bg-inverted px-5 py-2.5 font-medium text-inverted">Nudge {{ story.to }}</span>
                <span class="min-h-10 text-muted" role="status">{{ ended ? run!.told : '' }}</span>
              </div>
            </div>
            <div class="flex h-72 flex-col rounded-3xl bg-inverted p-4 text-inverted 2xl:h-96">
              <div class="flex items-center justify-between"><b class="font-medium">{{ story.to }}</b><span class="flex items-center gap-1" :class="!got.bell.length && 'opacity-40'" :aria-label="`${got.bell.length} under the bell`"><UIcon name="i-lucide-bell" class="size-4" />{{ got.bell.length }}</span></div>
              <TransitionGroup tag="div" name="land" class="mt-4 min-h-0 flex-1 space-y-1.5 overflow-hidden">
                <p v-for="n in got.push" :key="`p${n}`" class="truncate rounded-lg bg-default px-3 py-1.5 text-default">{{ n }} nudged you</p>
              </TransitionGroup>
              <p class="flex items-center gap-1.5" :class="!got.email.length && 'opacity-40'"><UIcon name="i-lucide-mail" class="size-4" />{{ got.email.length }} {{ got.email.length === 1 ? 'email' : 'emails' }}</p>
            </div>
          </div>

          <div class="min-h-32 space-y-4">
            <p v-if="ended" class="text-lg font-medium leading-snug" :class="run!.ok ? 'text-success' : 'text-error'" role="alert">{{ run!.ok ? 'That is how it should end.' : run!.why }}</p>
            <div class="flex flex-wrap gap-2">
              <UButton v-if="ended && run!.ok && nextStory" size="lg" trailing-icon="i-lucide-arrow-right" label="Next one" @click="take(nextStory.id)" />
              <UButton v-else-if="!(ended && solved)" size="lg" icon="i-lucide-send" :label="ended ? 'Send it again' : 'Send it'" :loading="!!run && !ended" :disabled="!wires.some((w) => w.from === 'button')" @click="play" />
            </div>
            <div v-if="solved && !run || solved && ended" class="space-y-3 border-t border-default pt-4">
              <p class="text-lg font-medium">{{ shown ? 'All five end well.' : notes.length ? 'Your wiring works. Claude wired these differently:' : 'Your wiring works, and the real code does it in this order.' }}</p>
              <ul v-if="!shown && notes.length" class="list-disc space-y-1 pl-5 text-base text-muted"><li v-for="n in notes.slice(0, 3)" :key="n">{{ n }}</li></ul>
              <UButton size="lg" color="neutral" variant="outline" icon="i-lucide-rotate-ccw" label="Again, from memory" @click="again(true)" />
            </div>
          </div>
          </template>
        </aside>
      </div>
    </div>
</template>

<style scoped>
.land-enter-active { transition: opacity 200ms ease-out, transform 200ms ease-out; }
.land-enter-from { opacity: 0; transform: translateY(-8px); }
@media (prefers-reduced-motion: reduce) { .land-enter-active { transition: none; } }
</style>
