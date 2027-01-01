<script setup lang="ts">
// PROTOTYPE. Everything you sent that Claude has not got yet, with what each is about; you can change or take out any of it.
import { filled, tokened } from '~/utils/workshopWords'
import type { WorkshopMessage, WorkshopPart } from '~/utils/workshopTypes'
const { view, ui, changes, call } = useWorkshop()
const names = computed(() => view.value?.words?.names ?? {})
const words = (p: WorkshopPart) => (p.names === 'both' ? filled(p.text, names.value) : p.text)
const waiting = computed(() => changes.value.filter((m) => m.state === 'queued'))
const going = computed(() => changes.value.filter((m) => m.state === 'applying'))
const done = computed(() => changes.value.filter((m) => m.state === 'done'))
const sections = computed(() => [
  { id: 'queued', title: 'Waiting', list: waiting.value },
  { id: 'applying', title: 'Claude is on these', list: going.value },
  { id: 'done', title: 'Done last', list: done.value },
].filter((s) => s.list.length))
const texts = ref<string[]>([])
const removing = ref('')
const gone = ref('')
async function edit(m: WorkshopMessage) {
  gone.value = ''
  removing.value = ''
  if (!(await call('hold', { id: m.id }))) return
  texts.value = m.parts!.map(words)
  ui.editing = m.id
  await nextTick()
  document.querySelector<HTMLTextAreaElement>('[data-queue] textarea')?.focus()
}
const empty = computed(() => !!waiting.value.find((m) => m.id === ui.editing)?.parts?.some((p, k) => !p.optional && !texts.value[k]?.trim()))
async function save(m: WorkshopMessage) {
  if (empty.value) return
  if (await call('edit', { id: m.id, texts: m.parts!.map((p, k) => (p.names === 'both' ? tokened(texts.value[k]!, names.value) : texts.value[k])) })) ui.editing = ''
}
async function stop() { ui.editing = ''; await call('hold') }
async function drop(m: WorkshopMessage) { if (await call('drop', { id: m.id })) removing.value = '' }
// It went to Claude under you: the page lost touch for too long.
watch(waiting, (w) => { if (ui.editing && !w.some((m) => m.id === ui.editing)) { ui.editing = ''; gone.value = 'Claude got this one before you saved. Send a new note to change it.' } })
function close() { if (ui.editing) void stop(); ui.queue = false }
/** Parts with nothing said, like an answer without a comment, show only while you edit. */
const partsOf = (m: WorkshopMessage) => (m.parts ?? []).map((p, k) => ({ p, k })).filter(({ p, k }) => ui.editing === m.id || p.text || (!k && m.lead))
const thing = (m: WorkshopMessage, p: WorkshopPart) => (p.names ? filled(p.thing, names.value) : p.thing || m.about || '')
</script>

<template>
  <aside data-queue class="flex flex-col border-l border-default bg-default text-sm shadow-xl" aria-label="Queue" @keydown.esc="ui.editing ? stop() : close()">
    <header class="flex shrink-0 items-center gap-3 border-b border-default px-5 py-3">
      <b class="text-base font-semibold">Queue</b>
      <span v-if="ui.editing" class="flex items-center gap-1.5 text-warning" role="status"><UIcon name="i-lucide-pause" class="size-4" />Held while you edit</span>
      <span v-else-if="waiting.length" class="text-muted" role="status">Goes to Claude when it is quiet</span>
      <UButton class="ml-auto" color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Close the queue" @click="close" />
    </header>
    <div class="min-h-0 flex-1 space-y-8 overflow-y-auto p-5">
      <p v-if="gone || ui.error" class="text-error" role="alert">{{ gone || ui.error }}</p>
      <section v-if="ui.notes.length">
        <h2 class="mb-3 font-medium text-muted">Not sent yet</h2>
        <ul class="divide-y divide-default border-y border-default">
          <li v-for="(n, k) in ui.notes" :key="k" class="py-4">
            <p class="text-muted">{{ [n.version && `Version ${n.version.toUpperCase()}`, 'On the design'].filter(Boolean).join(' · ') }}</p>
            <p class="mt-1 text-base">{{ n.element.text || n.element.label || n.element.testid || n.element.tag }}</p>
            <UTextarea v-model="n.text" :rows="1" autoresize size="lg" class="mt-2 w-full" :aria-label="`Note ${k + 1}`" />
            <UButton class="-ml-2.5 mt-2" color="neutral" variant="ghost" icon="i-lucide-trash-2" label="Take out" @click="ui.notes.splice(k, 1)" />
          </li>
        </ul>
        <p class="mt-2 text-muted">These go with the next thing you send from the left.</p>
      </section>
      <section v-for="s in sections" :key="s.id">
        <h2 class="mb-3 font-medium text-muted">{{ s.title }}</h2>
        <ul class="divide-y divide-default border-y border-default">
          <li v-for="m in s.list" :key="m.id" class="py-4">
            <p v-if="!m.parts" class="text-base"><span v-if="m.about" class="block text-sm text-muted">{{ m.about }}</span>{{ m.text }}</p>
            <form v-else class="space-y-4" @submit.prevent="save(m)">
              <div v-for="{ p, k } in partsOf(m)" :key="k">
                <p class="text-muted">{{ p.where }}</p>
                <p v-if="thing(m, p)" class="mt-1 break-words text-base" :class="p.where.startsWith('Code') && 'font-mono text-sm'">{{ thing(m, p) }}</p>
                <p v-if="!k && m.lead" class="mt-1 text-base font-medium">{{ m.lead }}</p>
                <UTextarea v-if="ui.editing === m.id" v-model="texts[k]" :rows="2" autoresize size="lg" class="mt-2 w-full" :placeholder="p.optional ? 'Add a comment' : ''" :aria-label="`Your words on ${thing(m, p)}`" @keydown.enter.exact.prevent="save(m)" />
                <p v-else-if="p.text" class="mt-2 whitespace-pre-wrap break-words border-l-2 border-primary pl-3 text-base font-medium">{{ words(p) }}</p>
              </div>
              <div v-if="ui.editing === m.id" class="flex gap-2"><UButton type="submit" size="lg" label="Save" :disabled="empty" :loading="ui.busy" /><UButton size="lg" color="neutral" variant="ghost" label="Cancel" @click="stop" /></div>
            </form>
            <div v-if="s.id === 'queued' && ui.editing !== m.id" class="-ml-2.5 mt-2 flex gap-1">
              <template v-if="removing === m.id"><UButton color="error" variant="soft" label="Take it out" :loading="ui.busy" @click="drop(m)" /><UButton color="neutral" variant="ghost" label="Keep it" @click="removing = ''" /></template>
              <template v-else>
                <UButton v-if="m.parts" color="neutral" variant="ghost" icon="i-lucide-pencil" label="Edit" :aria-label="`Edit ${m.about ?? m.text}`" :disabled="!!ui.editing || ui.busy" @click="edit(m)" />
                <UButton v-if="m.loose" color="neutral" variant="ghost" icon="i-lucide-trash-2" label="Take out" :aria-label="`Take out ${m.about ?? m.text}`" :disabled="!!ui.editing" @click="removing = m.id" />
              </template>
            </div>
          </li>
        </ul>
      </section>
      <p v-if="!sections.length && !ui.notes.length" class="text-base text-muted">Nothing is waiting. What you send while Claude works shows up here.</p>
    </div>
  </aside>
</template>
