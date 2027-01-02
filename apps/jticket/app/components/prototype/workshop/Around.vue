<script lang="ts">
// What you clicked and looked at, kept while the page is open: closing the map loses nothing.
const kept = reactive({ trial: '', scene: '', picks: {} as Record<string, string[]>, shown: [] as string[] })
</script>

<script setup lang="ts">
// PROTOTYPE. The feature in the middle, the systems around it, and what passes between them. Something happens next door, and you
// say which parts it reaches. Only "Raise this" goes to Claude.
import type { MapNode } from '~/utils/workshopTerms'
const { view, ui, call, openFile } = useWorkshop()
if (kept.trial !== view.value!.trial) Object.assign(kept, { trial: view.value!.trial, scene: '', picks: {}, shown: [] })
const map = computed(() => view.value!.board.map!)
const node = (id: string) => map.value.nodes.find((n) => n.id === id)
const scene = computed(() => map.value.scenes.find((s) => s.id === kept.scene))
const picks = computed(() => kept.picks[kept.scene] ?? [])
const shown = computed(() => kept.shown.includes(kept.scene))
const looking = ref('')
const guessing = computed(() => !!scene.value && !shown.value)
function click(id: string) {
  if (guessing.value) kept.picks[kept.scene] = picks.value.includes(id) ? picks.value.filter((x) => x !== id) : [...picks.value, id]
  else looking.value = looking.value === id ? '' : id
}
function pick(id: string) { kept.scene = id; looking.value = ''; raising.value = false; raised.value = false; text.value = '' }
const touched = (id: string) => scene.value?.touched.find((t) => t.at === id)
/** After the answer: what you saw, what you missed, and what stays out of it. */
const state = (id: string) => {
  if (!scene.value) return looking.value === id ? 'on' : ''
  if (!shown.value) return picks.value.includes(id) ? 'on' : ''
  return touched(id) ? (picks.value.includes(id) ? 'right' : 'missed') : picks.value.includes(id) ? 'extra' : ''
}
const LOOK: Record<string, string> = { on: 'border-primary ring-2 ring-primary', right: 'border-success ring-2 ring-success', missed: 'border-warning ring-2 ring-warning', extra: 'border-accented opacity-60', '': 'border-accented hover:border-primary' }
const MARK: Record<string, string> = { right: 'You had it', missed: 'You missed it', extra: 'Not reached' }

const inside = computed(() => map.value.nodes.filter((n) => n.group === 'feature'))
/** Neighbours go to the two sides in turn, each near the parts it talks to. */
const sides = computed(() => {
  const at = (n: MapNode) => { const k = map.value.flows.flatMap((f) => (f.from === n.id ? [f.to] : f.to === n.id ? [f.from] : [])).map((id) => inside.value.findIndex((x) => x.id === id)).filter((i) => i >= 0); return k.length ? k.reduce((a, b) => a + b, 0) / k.length : 99 }
  const all = map.value.nodes.filter((n) => n.group === 'around').sort((a, b) => at(a) - at(b))
  return [all.filter((_, i) => i % 2 === 0), all.filter((_, i) => i % 2 === 1)]
})
const board = ref<HTMLElement | null>(null)
const box = useFlowBox(board)
const els = new Map<string, HTMLElement>()
const hold = (id: string) => (el: unknown) => { if (el) els.set(id, el as HTMLElement); else els.delete(id) }
const lines = shallowRef<Array<{ key: string; d: string; from: string; to: string }>>([])
async function draw() {
  await nextTick()
  const b = board.value?.getBoundingClientRect()
  if (!b) return
  lines.value = map.value.flows.flatMap((f) => {
    const [p, q] = [els.get(f.from)?.getBoundingClientRect(), els.get(f.to)?.getBoundingClientRect()]
    if (!p || !q) return []
    const level = Math.abs(p.x - q.x) < p.width / 2
    const right = q.x > p.x
    const a = level ? { x: p.right, y: p.y + p.height / 2 } : { x: right ? p.right : p.x, y: p.y + p.height / 2 }
    const z = level ? { x: q.right, y: q.y + q.height / 2 } : { x: right ? q.x : q.right, y: q.y + q.height / 2 }
    const pull = level ? 36 : ((z.x - a.x) / 2)
    const at = (v: { x: number; y: number }) => `${Math.round(v.x - b.x)} ${Math.round(v.y - b.y)}`
    return [{ key: `${f.from}-${f.to}-${f.says}`, from: f.from, to: f.to, d: `M${at(a)}C${at({ x: a.x + pull, y: a.y })} ${at({ x: z.x + (level ? pull : -pull), y: z.y })} ${at(z)}` }]
  })
}
watch([() => box.w, () => box.h, map, () => kept.scene, shown], () => void draw(), { immediate: true })
onMounted(() => void document.fonts.ready.then(draw))
const lit = (l: { from: string; to: string }) => (shown.value && !looking.value ? !!touched(l.from) && !!touched(l.to) : !!looking.value && (l.from === looking.value || l.to === looking.value))
const talk = computed(() => map.value.flows.filter((f) => f.from === looking.value || f.to === looking.value))

const raising = ref(false)
const raised = ref(false)
const text = ref('')
async function raise() { if (await call('raise', { scene: kept.scene, text: text.value })) { raising.value = false; raised.value = true; text.value = '' } }
const following = computed(() => map.value.scenes.find((s) => !kept.shown.includes(s.id)))
function code(f: string) { openFile(f); ui.board = ''; ui.ready = '' }
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden bg-default text-sm">
    <header class="flex shrink-0 items-center gap-3 border-b border-default px-4 py-2">
      <b class="text-base font-semibold">What is around it</b>
      <span class="text-muted">{{ guessing ? 'Click every part you think this reaches.' : 'Click a part to see what it does and who it talks to.' }}</span>
      <span class="ml-auto flex items-center gap-3"><slot /></span>
    </header>
    <div class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_380px] 2xl:grid-cols-[minmax(0,1fr)_600px]">
      <div class="min-h-0 overflow-auto bg-elevated/40 p-6 2xl:p-12">
        <div ref="board" class="relative grid min-h-full grid-cols-[minmax(0,240px)_minmax(0,300px)_minmax(0,240px)] items-stretch justify-between gap-x-14">
          <svg class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
            <defs><marker id="around-tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" fill="context-stroke" /></marker></defs>
            <path v-for="l in lines" :key="l.key" :d="l.d" fill="none" marker-end="url(#around-tip)" :stroke="lit(l) ? 'var(--ui-text-highlighted)' : 'var(--ui-border-accented)'" :stroke-width="lit(l) ? 2.5 : 1.5" />
          </svg>
          <div v-for="(list, col) in [sides[0]!, inside, sides[1]!]" :key="col" class="relative flex flex-col justify-around gap-4" :class="col === 1 && 'rounded-2xl border border-dashed border-accented p-4 2xl:p-6'">
            <button v-for="n in list" :key="n.id" :ref="hold(n.id)" :data-node="n.id" :aria-pressed="guessing ? picks.includes(n.id) : looking === n.id" class="w-full rounded-lg border bg-default p-3 text-left outline-none transition-[border-color,box-shadow,opacity] focus-visible:ring-2 focus-visible:ring-primary 2xl:p-4" :class="LOOK[state(n.id)]" @click="click(n.id)">
              <span class="block text-base font-medium leading-tight">{{ n.label }}</span>
              <span class="mt-1 block text-xs text-muted 2xl:text-sm">{{ n.does }}</span>
              <span v-if="MARK[state(n.id)]" class="mt-1.5 block text-xs font-medium" :class="{ 'text-success': state(n.id) === 'right', 'text-warning': state(n.id) === 'missed', 'text-muted': state(n.id) === 'extra' }">{{ MARK[state(n.id)] }}</span>
            </button>
          </div>
        </div>
      </div>

      <aside class="flex min-h-0 flex-col gap-6 overflow-y-auto border-l border-default p-6 2xl:p-10">
        <section v-if="looking" class="space-y-3" aria-label="This part">
          <div class="flex items-start gap-2"><h2 class="text-xl font-semibold">{{ node(looking)!.label }}</h2><UButton class="ml-auto shrink-0" color="neutral" variant="ghost" icon="i-lucide-x" label="Close" aria-label="Close this part" @click="looking = ''" /></div>
          <p class="text-base">{{ touched(looking)?.why && shown ? touched(looking)!.why : node(looking)!.does }}</p>
          <ul class="space-y-2"><li v-for="f in talk" :key="f.from + f.to + f.says" class="text-base"><b class="font-medium">{{ node(f.from)!.label }} → {{ node(f.to)!.label }}</b><span class="block text-muted">{{ f.says }}</span></li></ul>
          <UButton color="neutral" variant="outline" icon="i-lucide-code" label="Show its code" @click="code(node(looking)!.file)" />
        </section>
        <section v-else-if="scene" class="space-y-4" aria-label="What happens">
          <UButton class="-ml-2" color="neutral" variant="ghost" size="sm" icon="i-lucide-arrow-left" label="All of them" @click="pick('')" />
          <h2 class="text-xl font-semibold">{{ scene.title }}</h2>
          <p class="text-base">{{ scene.story }}</p>
          <UButton v-if="!shown" size="lg" :label="picks.length ? `Show what happens (${picks.length} picked)` : 'Show what happens'" :disabled="!picks.length" @click="kept.shown.push(scene.id)" />
          <template v-else>
            <p class="text-lg font-medium text-highlighted">{{ scene.ending }}</p>
            <ul class="space-y-2"><li v-for="t in scene.touched" :key="t.at" class="text-base"><b class="font-medium">{{ node(t.at)!.label }}</b><span class="block text-muted">{{ t.why }}</span></li></ul>
            <p v-if="raised" class="flex items-center gap-2 text-base" role="status"><UIcon name="i-lucide-check" class="size-4 text-success" />Claude looks at it and puts it up as a question.</p>
            <div v-else-if="raising" class="space-y-3 rounded-lg border border-primary p-4" role="group" aria-label="Raise this">
              <UTextarea v-model="text" autofocus :rows="2" autoresize class="w-full" size="lg" placeholder="What should happen instead?" aria-label="What should happen instead?" />
              <div class="flex gap-2"><UButton size="lg" icon="i-lucide-check" label="Confirm" :loading="ui.busy" :disabled="!view?.session" @click="raise" /><UButton size="lg" color="neutral" variant="ghost" label="Not yet" @click="raising = false" /></div>
              <p v-if="ui.error" class="text-error" role="alert">{{ ui.error }}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <UButton v-if="following && !raising" size="lg" trailing-icon="i-lucide-arrow-right" label="Next one" @click="pick(following.id)" />
              <UButton v-if="!raising && !raised" size="lg" color="neutral" variant="outline" icon="i-lucide-flag" label="Raise this" @click="raising = true" />
            </div>
          </template>
        </section>
        <section v-else class="space-y-3" aria-label="Something happens next door">
          <h2 class="text-xl font-semibold">Something happens next door</h2>
          <button v-for="s in map.scenes" :key="s.id" class="flex w-full items-start gap-3 rounded-lg border border-accented p-4 text-left text-base hover:border-primary" @click="pick(s.id)"><UIcon :name="kept.shown.includes(s.id) ? 'i-lucide-check' : 'i-lucide-circle'" class="mt-1 size-4 shrink-0 text-muted" />{{ s.title }}</button>
        </section>
      </aside>
    </div>
  </div>
</template>
