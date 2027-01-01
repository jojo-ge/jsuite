<script setup lang="ts">
// PROTOTYPE. The feature's copy, drawn where a person meets them. You click one and type; nothing reaches Claude until you confirm.
import WorkshopTermNote from './TermNote.vue'
import { filled, tokened, type WordsLine } from '~/utils/workshopWords'
const { view, ui, call } = useWorkshop()
const KEEP = `workshop-copy-${view.value!.trial}`
const words = computed(() => view.value!.words!)
const names = computed(() => words.value.names)
/** Typed here and not sent yet; survives a reload. */
const drafts = ref<Record<string, string>>({})
onMounted(() => {
  try { drafts.value = JSON.parse(localStorage.getItem(KEEP) ?? '{}') } catch { /* none kept */ }
  watch(drafts, (d) => localStorage.setItem(KEEP, JSON.stringify(d)), { deep: true })
})
const long = ref(false)
const sure = ref(false)
const sent = ref(false)
const now = (l: WordsLine) => view.value!.yourWords[l.id] ?? l.text
const text = (l: WordsLine) => drafts.value[l.id] ?? now(l)
const shown = (l: WordsLine) => filled(text(l), names.value, long.value)
function type(l: WordsLine, e: Event) {
  const t = tokened((e.target as HTMLTextAreaElement).value.replace(/\n/g, ' '), names.value, long.value)
  sent.value = false
  if (t === now(l)) delete drafts.value[l.id]
  else drafts.value[l.id] = t
}
function back(l: WordsLine) { sent.value = false; if (now(l) === l.text) delete drafts.value[l.id]; else drafts.value[l.id] = l.text }
const changed = computed(() => words.value.places.flatMap((p) => p.lines).filter((l) => l.id in drafts.value && drafts.value[l.id] !== now(l)))
const empty = computed(() => changed.value.some((l) => !text(l).trim()))
watch(() => changed.value.length, (n) => { if (!n) sure.value = false })
const over = (l: WordsLine) => !!l.max && shown(l).length > l.max
async function send() {
  const lines = Object.fromEntries(changed.value.map((l) => [l.id, text(l).trim()]))
  if (!(await call('words', { lines }))) return
  for (const id of Object.keys(lines)) delete drafts.value[id]
  sure.value = false
  sent.value = true
}
/** Notes on a line ('' is all of the copy, and any line that is gone since). */
const lines = computed(() => new Set(words.value.places.flatMap((p) => p.lines.map((l) => l.id))))
const notesOn = (id: string) => view.value!.copyNotes.filter((n) => !n.done && (id ? n.term === id : !lines.value.has(n.term)))
const noting = ref<string | null>(null)
const note = ref('')
function write(id: string) { noting.value = id; note.value = ''; ui.error = ''; void nextTick(() => document.getElementById('board-note')?.focus()) }
async function sendNote(l?: WordsLine) {
  if (!note.value.trim() || !(await call('copy-note', { line: l?.id ?? '', text: note.value, ...(l && { now: text(l).trim() }) }))) return
  if (l) delete drafts.value[l.id]
  noting.value = null
}
const copied = computed(() => view.value!.messages.findLast((m) => m.about === 'The copy')?.state ?? 'done')
const LOOK = {
  title: 'text-lg font-semibold leading-snug',
  text: 'text-base leading-snug',
  button: 'rounded-lg bg-inverted px-4 py-3 text-center text-base font-medium text-inverted',
  error: 'rounded-lg border border-error bg-error/10 px-4 py-3 text-base text-error',
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden bg-default text-sm">
    <header class="flex shrink-0 items-center gap-3 border-b border-default px-4 py-2">
      <b class="text-base font-semibold">Write the copy</b>
      <span class="text-muted">Click any text and type. Names change from person to person.</span>
      <span class="ml-auto flex items-center gap-3"><USwitch v-model="long" label="Long names" /><slot /></span>
    </header>
    <div class="min-h-0 flex-1 overflow-y-auto bg-elevated/40 p-6 2xl:p-12">
      <div class="mx-auto grid max-w-[1900px] grid-cols-[repeat(auto-fit,minmax(360px,1fr))] items-start gap-10 2xl:gap-14">
        <section v-for="p in words.places" :key="p.id" :aria-label="p.label">
          <h2 class="mb-4 text-xl font-semibold text-highlighted">{{ p.label }}</h2>
          <div class="grid gap-5 rounded-2xl border border-accented bg-default p-5 2xl:p-6">
            <div v-for="l in p.lines" :key="l.id">
              <div class="mb-1.5 flex min-h-6 items-center gap-2 text-sm text-muted">
                <span>{{ l.when }}</span>
                <UButton class="ml-auto shrink-0" size="xs" color="neutral" variant="ghost" icon="i-lucide-message-square-plus" label="Note" :aria-label="`Add a note on ${p.label}, ${l.when}`" @click="write(l.id)" />
                <UButton v-if="text(l) !== l.text" class="shrink-0" size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" label="Claude’s" @click="back(l)" />
              </div>
              <textarea
                rows="1"
                :value="shown(l)"
                :aria-label="`${p.label}, ${l.when}`"
                class="block w-full resize-none field-sizing-content outline-none ring-offset-2 ring-offset-default hover:ring-2 hover:ring-accented focus:ring-2 focus:ring-primary"
                :class="[LOOK[l.role], (l.role === 'title' || l.role === 'text') && 'rounded-sm bg-transparent', l.id in drafts && 'ring-2 ring-info']"
                @input="type(l, $event)"
                @keydown.enter.prevent="($event.target as HTMLElement).blur()"
              />
              <p v-if="!text(l).trim()" class="mt-2 text-sm text-error">This can’t be empty.</p>
              <p v-else-if="over(l)" class="mt-2 text-sm text-warning">{{ shown(l).length }} letters. About {{ l.max }} fit, so the end may be cut off.</p>
              <WorkshopTermNote v-if="noting === l.id || notesOn(l.id).length" v-model="note" quiet :notes="notesOn(l.id)" :writing="noting === l.id" :busy="ui.busy" :label="`Note on ${p.label}, ${l.when}`" @close="noting = null" @send="sendNote(l)" />
            </div>
          </div>
        </section>
      </div>
      <div class="mx-auto mt-8 max-w-[1900px]"><WorkshopTermNote v-model="note" long class="max-w-2xl" :notes="notesOn('')" :writing="noting === ''" :busy="ui.busy" label="Add a note on all of the copy" @open="write('')" @close="noting = null" @send="sendNote()" /></div>
    </div>
    <footer v-if="changed.length || sent || ui.error" class="flex shrink-0 items-center gap-3 border-t border-default px-6 py-4" role="group" aria-label="Your copy">
      <p v-if="ui.error" class="text-error" role="alert">{{ ui.error }}</p>
      <span v-if="sent && !changed.length" class="flex items-center gap-2 text-base" role="status"><UIcon :name="copied === 'done' ? 'i-lucide-check' : copied === 'queued' ? 'i-lucide-clock' : 'i-lucide-loader-circle'" class="size-4" :class="copied === 'done' ? 'text-success' : copied === 'applying' && 'animate-spin'" />{{ { queued: 'Claude takes your copy as soon as it has finished.', applying: 'Claude is putting your copy in the designs.', done: 'Your copy is in the designs.' }[copied] }}</span>
      <template v-else-if="sure">
        <span class="text-base">Use your copy in the designs?</span>
        <UButton size="lg" icon="i-lucide-check" label="Confirm" :loading="ui.busy" @click="send" />
        <UButton size="lg" color="neutral" variant="ghost" label="Not yet" @click="sure = false" />
      </template>
      <UButton v-else-if="changed.length" size="lg" :label="`Use my copy (${changed.length} changed)`" :disabled="empty || !view?.session" @click="sure = true" />
    </footer>
  </div>
</template>
