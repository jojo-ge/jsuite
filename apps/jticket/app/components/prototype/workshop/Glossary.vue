<script setup lang="ts">
// PROTOTYPE. What the feature's things are called. You rename, reword and check; once confirmed, the words hold everywhere.
import WorkshopTermNote from './TermNote.vue'
import { sameWord, type TermCheck, type Verdict, type WorkshopTerm } from '~/utils/workshopTerms'
const { view, ui, call, openTerms } = useWorkshop()
const KEEP = `workshop-glossary-${view.value!.trial}`
const terms = computed(() => view.value!.board.terms ?? [])
const drafts = ref<Record<string, { word?: string; means?: string }>>({})
onMounted(() => {
  try { drafts.value = JSON.parse(localStorage.getItem(KEEP) ?? '{}') } catch { /* none kept */ }
  watch(drafts, (d) => localStorage.setItem(KEEP, JSON.stringify(d)), { deep: true })
})
const now = (t: WorkshopTerm) => view.value!.settled[t.id] ?? t
const word = (t: WorkshopTerm) => drafts.value[t.id]?.word ?? now(t).word
const means = (t: WorkshopTerm) => drafts.value[t.id]?.means ?? now(t).means
function put(t: WorkshopTerm, b: { word?: string; means?: string }) { drafts.value[t.id] = { ...drafts.value[t.id], ...b }; sure.value = false; ui.error = '' }
const changed = (t: WorkshopTerm) => word(t).trim() !== now(t).word || means(t).trim() !== now(t).means
/** Your notes on a word ('' is the whole list). One without an answer keeps its word back: Claude may still change it. */
const notesOn = (id: string) => view.value!.termNotes.filter((n) => n.term === id && !n.done)
const waits = (id: string) => notesOn(id).some((n) => n.state !== 'done')
const reading = computed(() => view.value!.termNotes.some((n) => !n.done && n.state !== 'done'))
const noting = ref<string | null>(null)
const note = ref('')
function write(id: string) { noting.value = id; note.value = ''; ui.error = ''; void nextTick(() => document.getElementById('board-note')?.focus()) }
async function sendNote(t?: WorkshopTerm) {
  if (!note.value.trim() || !(await call('note', { term: t?.id ?? '', text: note.value, ...(t && { word: word(t).trim(), means: means(t).trim() }) }))) return
  if (t) delete drafts.value[t.id]
  noting.value = null
}
/** What a confirm would settle: every open word, and every settled one you changed. */
const due = computed(() => terms.value.filter((t) => !waits(t.id) && (!view.value!.settled[t.id] || changed(t))))
const twin = (t: WorkshopTerm) => terms.value.some((x) => x.id !== t.id && sameWord(word(x), word(t)))
const wrong = computed(() => due.value.some((t) => !word(t).trim() || !means(t).trim() || twin(t)))
/** An answer is about the word as it was asked; rename it or change its meaning, and the answer no longer counts. */
const check = (t: WorkshopTerm): TermCheck | undefined => { const c = view.value!.checks[t.id]; return c && sameWord(c.word, word(t)) && c.means === means(t).trim() ? c : undefined }
const LOOK: Record<Verdict, { says: string; icon: string; color: string }> = {
  free: { says: 'Free to use', icon: 'i-lucide-circle-check', color: 'text-success' },
  taken: { says: 'Already means something else', icon: 'i-lucide-circle-alert', color: 'text-error' },
  close: { says: 'Easy to mix up', icon: 'i-lucide-circle-alert', color: 'text-warning' },
  reserved: { says: 'Reserved', icon: 'i-lucide-lock', color: 'text-error' },
}
const look = (c: TermCheck) => LOOK[c.status as Verdict]
const ask = (t: WorkshopTerm) => call('check', { id: t.id, word: word(t).trim(), means: means(t).trim() })
const sure = ref(false)
watch(() => due.value.length, () => { sure.value = false })
async function confirm() {
  const list = Object.fromEntries(due.value.map((t) => [t.id, { word: word(t).trim(), means: means(t).trim() }]))
  if (!(await call('glossary', { terms: list }))) return
  for (const id of Object.keys(list)) delete drafts.value[id]
  sure.value = false
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden bg-default text-sm">
    <header class="flex shrink-0 items-center gap-3 border-b border-default px-4 py-2">
      <b class="text-base font-semibold">Glossary</b>
      <span class="text-muted">What do we call things? Click a word or its meaning to change it.</span>
      <span class="ml-auto flex items-center gap-3"><slot /></span>
    </header>
    <div class="min-h-0 flex-1 overflow-y-auto p-6 2xl:p-12">
      <ul class="mx-auto max-w-[1500px] divide-y divide-default">
        <li v-for="t in terms" :key="t.id" class="grid grid-cols-[240px_minmax(0,1fr)_minmax(0,1fr)] gap-6 py-6 2xl:grid-cols-[320px_minmax(0,1fr)_minmax(0,1fr)] 2xl:gap-12">
          <div class="min-w-0">
            <input :value="word(t)" :aria-label="`Word: ${now(t).word}`" maxlength="60" class="w-full rounded-sm bg-transparent text-2xl font-semibold text-highlighted outline-none ring-offset-4 ring-offset-default hover:ring-2 hover:ring-accented focus:ring-2 focus:ring-primary" @input="put(t, { word: ($event.target as HTMLInputElement).value })" @keydown.enter="($event.target as HTMLElement).blur()">
            <p class="mt-2 text-muted">{{ twin(t) ? '' : !view!.settled[t.id] ? (t.known ? 'In the app’s glossary already' : 'New') : changed(t) ? 'Changed, not confirmed yet' : 'Confirmed' }}<span v-if="!twin(t) && !view!.settled[t.id] && t.was?.length" class="block">In place of {{ t.was.join(', ') }}</span><span v-if="twin(t)" class="text-error">Two things have this name.</span></p>
          </div>
          <div class="min-w-0">
            <textarea rows="1" :value="means(t)" :aria-label="`Meaning of ${word(t)}`" maxlength="400" class="block w-full resize-none rounded-sm bg-transparent text-lg leading-snug outline-none ring-offset-4 ring-offset-default field-sizing-content hover:ring-2 hover:ring-accented focus:ring-2 focus:ring-primary" @input="put(t, { means: ($event.target as HTMLTextAreaElement).value })" @keydown.enter.prevent="($event.target as HTMLElement).blur()" />
            <p class="mt-2 text-base text-muted">{{ t.example }}</p>
          </div>
          <div class="min-w-0">
            <template v-if="check(t)">
              <p v-if="check(t)!.status === 'checking'" class="flex items-center gap-2 text-base text-muted" role="status"><UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />Looking through the app</p>
              <template v-else-if="check(t)!.status === 'failed'"><p class="text-base text-error">{{ check(t)!.says }}</p></template>
              <template v-else>
                <p class="flex items-center gap-2 text-base font-medium" :class="look(check(t)!).color"><UIcon :name="look(check(t)!).icon" class="size-5 shrink-0" />{{ look(check(t)!).says }}</p>
                <p class="mt-1 text-base">{{ check(t)!.says }}</p>
                <ul v-if="check(t)!.places.length" class="mt-2 space-y-1.5"><li v-for="p in check(t)!.places" :key="p.what + p.where"><q>{{ p.what }}</q><span class="block break-words text-xs text-muted">{{ p.where }}</span></li></ul>
                <div v-if="check(t)!.suggest.length" class="mt-3 flex flex-wrap items-center gap-2"><span class="text-muted">Use instead:</span><UButton v-for="x in check(t)!.suggest" :key="x" color="neutral" variant="outline" size="sm" :label="x" @click="put(t, { word: x })" /></div>
              </template>
            </template>
            <UButton v-if="!check(t) || check(t)!.status === 'failed'" color="neutral" variant="outline" size="lg" icon="i-lucide-search-check" :label="check(t) ? 'Check again' : 'Check'" :aria-label="`Check ${word(t)}`" :disabled="!word(t).trim() || ui.busy" @click="ask(t)" />
            <WorkshopTermNote :notes="notesOn(t.id)" :writing="noting === t.id" v-model="note" :busy="ui.busy" :label="`Add a note on ${word(t)}`" @open="write(t.id)" @close="noting = null" @send="sendNote(t)" />
          </div>
        </li>
      </ul>
      <div class="mx-auto max-w-[1500px] border-t border-default py-6"><WorkshopTermNote :notes="notesOn('')" :writing="noting === ''" v-model="note" :busy="ui.busy" label="Add a note on the whole list" long @open="write('')" @close="noting = null" @send="sendNote()" /></div>
    </div>
    <footer class="flex min-h-16 shrink-0 items-center gap-3 border-t border-default px-6 py-3" role="group" aria-label="Confirm the glossary">
      <p v-if="ui.error" class="text-error" role="alert">{{ ui.error }}</p>
      <span v-if="!due.length && reading" class="flex items-center gap-2 text-base text-muted" role="status"><UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />Claude has to answer your note first</span>
      <span v-else-if="!due.length" class="flex items-center gap-2 text-base" role="status"><UIcon name="i-lucide-check" class="size-4 text-success" />Confirmed. {{ { queued: 'Claude takes them as soon as it has finished.', applying: 'Claude is putting them in.', done: 'These words hold everywhere.' }[view!.messages.findLast((m) => m.about === 'The glossary')?.state ?? 'done'] }}</span>
      <template v-else-if="sure">
        <span class="text-base">Use {{ due.length > 1 ? `these ${due.length} words` : 'this word' }} on every screen, in the code and in the app’s glossary?</span>
        <UButton size="lg" icon="i-lucide-check" label="Confirm" :loading="ui.busy" @click="confirm" />
        <UButton size="lg" color="neutral" variant="ghost" label="Not yet" @click="sure = false" />
      </template>
      <UButton v-else size="lg" :label="openTerms.length === terms.length ? 'Confirm the glossary' : `Confirm ${due.length} ${due.length > 1 ? 'words' : 'word'}`" :disabled="wrong" @click="sure = true" />
    </footer>
  </div>
</template>
