<script setup lang="ts">
// PROTOTYPE. The one thing to settle now, and under it the line to Claude.
import { WORKSHOP_STEPS } from '~/utils/workshopTypes'
const { view, ui, items, open, openTerms, changes, progress, item, option, isDesign, goTo, send, call, step } = useWorkshop()
const text = ref('')
const all = ref(false)
const answer = computed(() => (item.value ? view.value?.answers[item.value.id] : undefined))
const session = computed(() => view.value?.session ?? null)
const working = computed(() => ['working', 'starting'].includes(session.value?.status ?? '') || !!session.value?.waiting)
/** Done only once it has stayed done for two seconds: between two messages it looks idle for a moment. */
const busy = ref(working.value)
const { play, ready: soundOn } = useDoneSound()
/** You are on a board: say there that something waits here. Nothing closes the board but you. */
function ready() {
  if (!ui.board) return
  const n = changes.value.length
  const next = open.value[0]?.title
  ui.ready = [n && `${n > 1 ? `Your ${n} changes are` : 'Your change is'} done.`, next && (n ? `Next: ${next}` : next)].filter(Boolean).join(' ') || 'Claude has finished'
}
watch(() => openTerms.value.length, (n, old) => { if (n > old && ui.board && ui.board !== 'glossary') ui.ready = n > 1 ? `${n} new words to settle` : 'A new word to settle' })
watch(() => view.value?.termNotes.filter((n) => n.says).length ?? 0, (n, old) => { if (n > old && ui.board && ui.board !== 'glossary') ui.ready = 'Claude answered your note on the glossary' })
watch(() => view.value?.copyNotes.filter((n) => n.says).length ?? 0, (n, old) => { if (n > old && ui.board && ui.board !== 'copy') ui.ready = 'Claude answered your note on the copy' })
let settle: ReturnType<typeof setTimeout> | undefined
watch(working, (w) => {
  clearTimeout(settle)
  if (w) busy.value = true
  else if (busy.value) settle = setTimeout(() => { busy.value = false; play(); ready() }, 2000)
})
onUnmounted(() => clearTimeout(settle))
const next = computed(() => WORKSHOP_STEPS[WORKSHOP_STEPS.findIndex((s) => s.id === view.value?.step) + 1])
const said = computed(() => { const m = view.value?.messages ?? []; return all.value ? m : m.filter((x) => x.from === 'claude').slice(-1) })
const log = ref<HTMLElement | null>(null)
watch(() => [view.value?.messages.length, all.value], async () => { await nextTick(); if (log.value) log.value.scrollTop = log.value.scrollHeight }, { immediate: true })
// Stay on a question until it is answered; then take the next open one.
watch([items, open], () => { if (!item.value) goTo(open.value[0] ?? items.value.at(-1)) }, { immediate: true })
// Something new to settle came up while you were on a settled one: go to it, unless you are writing. A question your note raised comes before a design.
watch(() => open.value.map((i) => i.id), (ids, old) => {
  const all = open.value.filter((i) => !old.includes(i.id))
  const fresh = all.find((i) => i.step === 'grill') ?? all[0]
  if (fresh) ready()
  if (fresh && ids.length && (answer.value || (fresh.step === 'grill' && view.value?.step !== 'grill')) && !text.value.trim() && !ui.notes.length && !ui.pick && !ui.chosen) goTo(fresh)
})
const waiting = computed(() => (item.value && answer.value ? open.value.find((i) => i.id !== item.value!.id) : undefined))
const notes = computed(() => ui.notes)
/** Every way of sending takes the notes and the words with it. */
async function go(b: Parameters<typeof send>[0]) {
  if (!(await send({ ...b, text: text.value, notes: notes.value }))) return false
  text.value = ''
  ui.notes = []
  ui.pick = false
  return true
}
/** Two steps, always: a click chooses, and only Confirm sends it. */
const choose = (id: string) => { ui.page = ''; ui.chosen = ui.chosen === id || answer.value?.option === id ? '' : id }
const chosen = computed(() => item.value?.options.find((o) => o.id === ui.chosen))
async function confirm() {
  const at = item.value!
  const id = ui.chosen
  ui.trying = ''
  if (!id || !(await go({ item: at.id, option: id }))) return
  ui.chosen = ''
  const rest = open.value.find((i) => i.id !== at.id)
  if (rest) setTimeout(() => { if (ui.itemId === at.id) goTo(rest) }, 900)
}
const look = (id: string) => { ui.version = id; ui.page = '' }
const make = (kind: 'version' | 'change') => go({ item: item.value!.id, make: kind, from: option.value!.id })
const feedback = computed(() => !!text.value.trim() || notes.value.length > 0)
/** Claude is at work and nothing here waits for you: the whole panel says so. A note you are writing keeps the panel. */
const loading = computed(() => busy.value && !open.value.length && !feedback.value && !ui.pick && !ui.chosen)
watchEffect(() => { ui.waiting = loading.value })
const GLOSSARY = { id: 'glossary' as const, icon: 'i-lucide-book-a', label: 'Settle the glossary' }
/** The words come first: in Design nothing can be approved without them, and later no step can end. */
const gate = computed(() => view.value?.step !== 'grill' && openTerms.value.length > 0)
/** What there is to do in this wait: the names, then the copy, while the looks are made; the wiring while the code is; then what is around it. */
const meanwhile = computed(() => {
  const b = view.value?.board
  if (gate.value) return GLOSSARY
  switch (view.value?.step) {
    case 'design': return view.value.words ? { id: 'copy' as const, icon: 'i-lucide-text-cursor-input', label: 'Write the copy' } : null
    case 'join': return { id: 'wiring' as const, icon: 'i-lucide-waypoints', label: 'Wire how it runs' }
    case 'review': return b?.map ? { id: 'around' as const, icon: 'i-lucide-network', label: 'Something happens next door' } : null
    default: return null
  }
})
/** Until you press Start: Claude reads the code and prepares the first questions, and there is nothing for you to do. */
const warming = computed(() => !!session.value && !view.value?.started)
const claudeSaid = computed(() => view.value?.messages.findLast((m) => m.from === 'claude')?.text ?? '')
function say() {
  if (!feedback.value) return
  if (isDesign.value) return make('version')
  return go({ item: item.value && !answer.value ? item.value.id : undefined })
}
function seeNote(k: number) { const n = notes.value[k]!; if (n.version && isDesign.value) look(n.version); else ui.page = n.element.screen }
const status = computed(() => {
  const s = session.value
  if (!s) return 'Claude is not connected'
  return { starting: 'Claude is starting', working: progress.value || 'Claude is working', idle: progress.value || 'Claude is ready', asking: 'Claude is asking something in its terminal', gone: 'Claude’s session has ended' }[s.status]
})
</script>

<template>
  <section v-if="warming || !session && !view?.messages.length" class="flex min-h-0 min-w-0 flex-col items-center justify-center gap-5 bg-elevated/40 p-10 text-center">
    <template v-if="!session">
      <h2 class="text-2xl font-semibold text-highlighted first-letter:uppercase 2xl:text-3xl">{{ view?.item.title }}</h2>
      <p class="max-w-prose text-base text-muted">{{ view?.item.text }}</p>
      <UButton size="lg" icon="i-lucide-power" label="Get Claude ready" :loading="ui.busy" @click="call('start')" />
    </template>
    <template v-else-if="view?.board.items.length">
      <UIcon name="i-lucide-circle-check" class="size-12 text-success" />
      <h2 class="text-2xl font-semibold text-highlighted 2xl:text-3xl" role="status">Claude is ready</h2>
      <UButton size="lg" icon="i-lucide-play" label="Start" :loading="ui.busy" @click="call('begin')" />
    </template>
    <template v-else>
      <UIcon name="i-lucide-loader-circle" class="size-12 animate-spin text-muted" />
      <h2 class="text-2xl font-semibold text-highlighted 2xl:text-3xl" role="status">{{ session?.status === 'gone' ? 'Claude’s session has ended' : 'Claude is getting ready' }}</h2>
      <p class="max-w-prose text-base text-muted">{{ session?.status === 'asking' ? 'It is asking something in its terminal: herdr session attach jsuite-sandbox' : 'It is reading the code. There is nothing to do yet.' }}</p>
      <UButton v-if="session?.status === 'gone'" size="lg" label="Start again" @click="call('start')" />
    </template>
    <p v-if="ui.error || view?.problem || ui.lost" class="text-sm text-error" role="alert">{{ ui.lost ? 'The prototype’s server is not answering.' : ui.error || view?.problem }}</p>
  </section>
  <section v-else-if="loading" class="flex min-h-0 min-w-0 flex-col items-center justify-center gap-5 bg-elevated/40 p-10 text-center">
    <UIcon name="i-lucide-loader-circle" class="size-12 animate-spin text-muted" />
    <h2 class="text-2xl font-semibold text-highlighted 2xl:text-3xl" role="status">{{ status === 'Claude is ready' ? 'Claude is working' : status }}</h2>
    <p v-if="claudeSaid" class="max-w-prose whitespace-pre-line text-base text-muted">{{ claudeSaid }}</p>
    <PrototypeWorkshopChanges class="w-full max-w-xl" />
    <UButton v-if="meanwhile" size="lg" :color="gate ? 'primary' : 'neutral'" :variant="gate ? 'solid' : 'outline'" :icon="meanwhile.icon" :label="meanwhile.label" @click="ui.board = meanwhile.id" />
    <p class="text-sm text-muted">{{ soundOn ? 'You will hear a sound when it is done.' : 'Click anywhere on this page to hear a sound when it is done.' }}</p>
    <p v-if="ui.error || view?.problem || ui.lost" class="text-sm text-error" role="alert">{{ ui.lost ? 'The prototype’s server is not answering.' : ui.error || view?.problem }}</p>
  </section>
  <section v-else class="flex min-h-0 min-w-0 flex-col">
    <div class="min-h-0 flex-1 overflow-y-auto p-6 2xl:p-10">
      <template v-if="item">
        <h2 class="max-w-3xl text-2xl font-semibold leading-tight text-highlighted 2xl:text-3xl">{{ item.title }}</h2>
        <p class="mt-3 max-w-prose whitespace-pre-line text-base text-muted">{{ item.story }}</p>
        <div class="mt-6 grid gap-3">
          <button
            v-for="o in item.options"
            :key="o.id"
            :aria-pressed="isDesign ? option?.id === o.id : (ui.chosen || answer?.option) === o.id"
            :disabled="!isDesign && (ui.busy || !session)"
            class="min-w-0 rounded-lg border p-4 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
            :class="(isDesign ? option?.id : ui.chosen || answer?.option) === o.id ? 'border-primary bg-elevated' : 'border-accented hover:border-primary hover:bg-elevated/50'"
            @mouseenter="ui.trying = isDesign ? '' : o.id; ui.page = ''"
            @mouseleave="ui.trying = ''"
            @focus="ui.trying = isDesign ? '' : o.id"
            @blur="ui.trying = ''"
            @click="isDesign ? look(o.id) : choose(o.id)"
          >
            <span class="flex items-start gap-2 text-lg font-medium leading-snug"><UIcon v-if="!isDesign || answer?.option === o.id" :name="ui.chosen === o.id ? 'i-lucide-circle-dot' : answer?.option === o.id ? 'i-lucide-circle-check-big' : 'i-lucide-circle'" class="mt-1 size-4 shrink-0" />{{ o.label }}<span v-if="isDesign && answer?.option === o.id" class="ml-auto shrink-0 text-sm font-normal text-muted">Approved</span></span>
            <span class="mt-2 block text-base text-muted">{{ o.then }}</span>
            <span v-if="o.rec && item.options.length > 1" class="mt-2 block text-sm text-muted">Recommended</span>
          </button>
        </div>
        <UButton v-if="isDesign && gate" class="mt-6" size="lg" :icon="GLOSSARY.icon" :label="GLOSSARY.label" @click="ui.board = 'glossary'" />
        <div v-else-if="chosen" class="sticky bottom-0 mt-6 space-y-3 rounded-lg border border-primary bg-default p-4" role="group" aria-label="Confirm your choice">
          <p class="text-base">{{ isDesign ? 'Approve' : answer ? 'Change your answer to' : 'Your answer:' }} <b class="font-medium">{{ chosen.label }}</b>{{ isDesign ? '?' : '' }}</p>
          <div class="flex gap-2">
            <UButton size="lg" icon="i-lucide-check" label="Confirm" :disabled="ui.busy || (isDesign && busy) || !session" @click="confirm" />
            <UButton size="lg" color="neutral" variant="ghost" label="Not yet" @click="ui.chosen = ''" />
          </div>
        </div>
        <UButton v-else-if="isDesign && option && !feedback && answer?.option !== option.id" class="mt-6" size="lg" icon="i-lucide-check" :label="`Approve ${option.id.toUpperCase()}`" :disabled="ui.busy || busy || !session" @click="ui.chosen = option.id" />
      </template>
      <div v-else-if="!session" class="max-w-prose">
        <h2 class="text-2xl font-semibold text-highlighted 2xl:text-3xl">{{ view?.item.title }}</h2>
        <p class="mt-3 text-base text-muted">{{ view?.item.text }}</p>
        <UButton class="mt-6" size="lg" icon="i-lucide-play" label="Start with Claude" :loading="ui.busy" @click="call('start')" />
      </div>
      <p v-else class="text-base text-muted">{{ busy ? 'Claude is preparing this step. Its first question appears here.' : 'Nothing to settle here right now.' }}</p>
      <UButton v-if="waiting && !chosen" class="mt-8" size="lg" trailing-icon="i-lucide-arrow-right" :label="`Next: ${waiting.title}`" @click="goTo(waiting)" />
       <UButton v-if="view?.step === 'review' && view.board.map" class="mr-2 mt-8" size="lg" color="neutral" variant="outline" icon="i-lucide-network" label="See what is around it" @click="ui.board = 'around'" />
      <UButton v-if="gate && !isDesign && !open.length" class="mt-8" size="lg" :icon="GLOSSARY.icon" :label="openTerms.length > 1 ? `Settle ${openTerms.length} new words` : `Settle a new word: ${openTerms[0]!.word}`" @click="ui.board = 'glossary'" />
      <div v-else-if="item && !open.length && !busy && next && !chosen && !gate" class="mt-8"><UButton size="lg" trailing-icon="i-lucide-arrow-right" :label="`Go on to ${next.label}`" @click="step(next.id)" /></div>
    </div>

    <div v-if="items.length > 1" class="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-default px-6 py-2 2xl:px-10">
      <button v-for="i in items" :key="i.id" :title="i.title" :aria-label="i.title" class="grid size-6 place-items-center rounded-full" :class="i.id === ui.itemId ? 'bg-primary text-inverted' : 'text-muted hover:bg-elevated'" @click="goTo(i)"><UIcon :name="view!.answers[i.id] ? 'i-lucide-check' : 'i-lucide-circle'" class="size-3.5" /></button>
      <span class="ml-2 text-xs text-muted">{{ open.length ? `${open.length} open` : 'All settled' }}</span>
    </div>

    <div class="shrink-0 space-y-3 border-t border-default bg-elevated/40 px-6 py-4 2xl:px-10">
      <div v-if="said.length" ref="log" class="space-y-2 overflow-y-auto" :class="all ? 'max-h-96' : 'max-h-40'">
        <div v-for="m in said" :key="m.id" :class="m.from === 'you' && 'text-muted'">
          <p v-if="m.about" class="truncate text-xs text-dimmed">{{ m.about }}</p>
          <p class="whitespace-pre-line"><b class="mr-1.5 font-medium">{{ m.from === 'you' ? 'You' : 'Claude' }}</b>{{ m.text }}</p>
          <p v-for="(n, k) in m.notes" :key="k" class="pl-4"><span class="text-dimmed">{{ n.on }}:</span> {{ n.text }}</p>
        </div>
      </div>
      <PrototypeWorkshopChanges />
      <ol v-if="notes.length" class="max-h-52 space-y-1 overflow-y-auto" aria-label="Notes to send">
        <li v-for="(n, k) in notes" :key="k" class="flex items-start gap-2">
          <button class="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-info text-xs font-semibold text-inverted" :aria-label="`Show note ${k + 1}`" @click="seeNote(k)">{{ k + 1 }}</button>
          <span class="min-w-0 flex-1"><span class="text-dimmed">{{ n.version ? `${n.version.toUpperCase()}, ` : '' }}{{ n.element.text || n.element.label || n.element.testid || n.element.tag }}:</span> {{ n.text }}</span>
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="`Remove note ${k + 1}`" @click="ui.notes.splice(k, 1)" />
        </li>
      </ol>
      <form class="space-y-2" @submit.prevent="say">
        <UTextarea v-model="text" :rows="1" autoresize :maxrows="6" size="lg" class="w-full" :disabled="!session" :placeholder="isDesign ? 'What should the next version be?' : item && !answer ? 'Answer in your own words, or ask' : 'Ask, or request a change'" aria-label="Message to Claude" @keydown.enter.exact.prevent="say" />
        <div v-if="isDesign && option" class="flex flex-wrap gap-2">
          <UButton type="submit" :variant="feedback ? 'solid' : 'outline'" :color="feedback ? 'primary' : 'neutral'" icon="i-lucide-copy-plus" label="Make another version" :disabled="!feedback || ui.busy || !session" />
          <UButton color="neutral" variant="outline" icon="i-lucide-pencil" :label="`Change ${option.id.toUpperCase()}`" :disabled="!feedback || ui.busy || !session" @click="make('change')" />
        </div>
        <UButton v-else-if="feedback" type="submit" icon="i-lucide-send" :label="notes.length ? `Send ${notes.length} ${notes.length > 1 ? 'notes' : 'note'}` : 'Send'" :disabled="ui.busy || !session" />
      </form>
      <div class="flex items-center gap-2 text-xs text-muted">
        <UIcon :name="busy ? 'i-lucide-loader-circle' : session?.status === 'idle' ? 'i-lucide-check' : 'i-lucide-circle-alert'" class="size-3.5" :class="busy && 'animate-spin'" />
        <span class="truncate" role="status">{{ status }}</span>
        <span v-if="session?.status === 'asking'">Run <code>herdr session attach jsuite-sandbox</code></span>
        <button v-if="session?.status === 'gone'" class="text-primary underline" @click="call('start')">Start again</button>
        <button v-if="(view?.messages.length ?? 0) > 2" class="ml-auto shrink-0 hover:text-highlighted" @click="all = !all">{{ all ? 'Show less' : 'Whole conversation' }}</button>
      </div>
      <p v-if="ui.error || view?.problem || ui.lost" class="text-sm text-error" role="alert">{{ ui.lost ? 'The prototype’s server is not answering.' : ui.error || view?.problem }}</p>
    </div>
  </section>
</template>
