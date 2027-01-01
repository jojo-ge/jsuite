<script setup lang="ts">
// PROTOTYPE. The open file: read it, edit it, ask about a line. Pointing at an answer shows what it would write.
const { view, ui, option, send, call } = useWorkshop()
const { tokenise, theme } = useShiki()
const H = 21
const file = shallowRef<{ path: string; text: string; added: number[]; last: number[] } | null>(null)
const draft = ref<string | null>(null)
const missing = ref('')
const sig = computed(() => JSON.stringify([ui.file, view.value?.changes[0]?.commit, view.value?.changes.map((c) => c.undone), view.value?.touched.find((t) => t.path === ui.file)]))
let turn = 0
watch(sig, async () => {
  if (!ui.file) return
  const mine = ++turn
  const path = ui.file
  const was = file.value?.path
  try {
    const f = await $fetch<NonNullable<typeof file.value>>('/api/prototype/workshop/file', { query: { path } })
    if (mine !== turn) return
    if (was !== path) { draft.value = null; asking.value = 0 }
    file.value = f
    missing.value = ''
  } catch { if (mine === turn) { file.value = null; missing.value = path } }
}, { immediate: true })
// What the answer pointed at would write, shown over the file it writes to.
const edit = computed(() => (ui.trying || ui.chosen ? option.value?.edit : undefined))
watch(edit, (e) => { if (e && e.file !== ui.file) { ui.file = e.file; ui.reveal = e.find.split('\n')[0]! } })
const preview = computed(() => {
  const e = edit.value
  const t = file.value?.text
  if (!e || !t || e.file !== file.value!.path || !t.includes(e.find)) return null
  const at = t.indexOf(e.find)
  const from = t.slice(0, at).split('\n').length
  return { text: t.slice(0, at) + e.replace + t.slice(at + e.find.length), from, to: from + e.replace.split('\n').length - 1, was: e.find.split('\n') }
})
const text = computed({ get: () => preview.value?.text ?? draft.value ?? file.value?.text ?? '', set: (v: string) => { if (!preview.value) draft.value = v === file.value?.text ? null : v } })
const lines = computed(() => text.value.split('\n'))
const tokens = shallowRef<{ tokens: { content: string; color?: string }[] }[]>([])
let paint = 0
watch([text, theme], async () => { const mine = ++paint; const t = await tokenise(text.value, file.value?.path.split('.').pop()); if (mine === paint) tokens.value = t }, { immediate: true })
const shown = computed(() => lines.value.map((l, i) => { const t = tokens.value[i]; return t && t.tokens.map((x) => x.content).join('') === l ? t.tokens : [{ content: l, color: undefined }] }))
const reveal = computed(() => (ui.reveal ? lines.value.findIndex((l) => l.includes(ui.reveal.split('\n')[0]!)) : -1))
const tone = (i: number) => {
  if (preview.value) return i + 1 >= preview.value.from && i + 1 <= preview.value.to ? 'bg-info/20' : ''
  if (i === reveal.value) return 'bg-amber-400/20'
  if (draft.value !== null) return ''
  return file.value?.last.includes(i + 1) ? 'bg-success/20' : file.value?.added.includes(i + 1) ? 'bg-success/10' : ''
}
const box = ref<HTMLElement | null>(null)
watch([() => file.value?.path, () => ui.reveal, () => preview.value?.from], async () => {
  await nextTick()
  const at = preview.value ? preview.value.from - 1 : reveal.value
  if (box.value) box.value.scrollTop = at < 0 ? 0 : Math.max(0, at * H - box.value.clientHeight / 3)
})
const asking = ref(0)
const q = ref('')
async function ask() { if (q.value.trim() && (await send({ text: q.value, file: ui.file, line: asking.value }))) { q.value = ''; asking.value = 0 } }
async function store() { if (draft.value !== null && (await call('file', { path: ui.file, text: draft.value }, 'PUT'))) draft.value = null }
function tab(e: KeyboardEvent) { const el = e.target as HTMLTextAreaElement; const at = el.selectionStart; text.value = `${text.value.slice(0, at)}  ${text.value.slice(el.selectionEnd)}`; nextTick(() => el.setSelectionRange(at + 2, at + 2)) }
const newest = computed(() => view.value?.changes.find((c) => !c.undone))
const canUndo = computed(() => !['working', 'starting'].includes(view.value?.session?.status ?? ''))
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-default">
    <div class="flex h-10 shrink-0 items-center gap-2 border-b border-default px-3 text-xs">
      <span class="truncate font-mono text-muted" :title="ui.file">{{ ui.file || 'No file open' }}</span>
      <span v-if="preview" class="ml-auto shrink-0 text-info">What this answer writes</span>
      <span v-else-if="draft !== null" class="ml-auto flex shrink-0 gap-1"><UButton size="xs" label="Save and tell Claude" :loading="ui.busy" :disabled="!view?.session" @click="store" /><UButton size="xs" color="neutral" variant="ghost" label="Discard" @click="draft = null" /></span>
    </div>
    <p v-if="missing" class="p-4 text-sm text-muted">{{ missing }} is not there any more.</p>
    <div v-else ref="box" class="relative min-h-0 flex-1 overflow-auto font-mono text-[13px]" :style="{ lineHeight: `${H}px` }">
      <div v-if="file" class="flex w-max min-w-full py-2">
        <div class="sticky left-0 z-10 shrink-0 select-none bg-default pr-2">
          <button v-for="(_, i) in lines" :key="i" class="group flex w-14 items-center justify-end gap-1 pl-1 text-xs text-dimmed hover:text-highlighted" :style="{ height: `${H}px` }" :aria-label="`Ask about line ${i + 1}`" @click="asking = asking === i + 1 ? 0 : i + 1"><UIcon name="i-lucide-message-circle" class="size-3 opacity-0 group-hover:opacity-100" />{{ i + 1 }}</button>
        </div>
        <div class="relative min-w-0 flex-1 pr-6">
          <div aria-hidden="true"><div v-for="(l, i) in shown" :key="i" class="whitespace-pre" :class="tone(i)" :style="{ height: `${H}px` }"><span v-for="(t, j) in l" :key="j" :style="{ color: t.color }">{{ t.content }}</span></div></div>
          <textarea v-model="text" :readonly="!!preview" :aria-label="`Edit ${ui.file}`" spellcheck="false" wrap="off" class="absolute inset-0 size-full resize-none overflow-hidden whitespace-pre bg-transparent p-0 text-transparent caret-neutral-900 outline-none selection:bg-info/25 dark:caret-white" :style="{ lineHeight: `${H}px` }" @keydown.tab.prevent="tab" @keydown.meta.s.prevent="store" />
          <form v-if="asking" class="absolute left-2 z-20 flex w-96 max-w-[90%] gap-2 rounded-md border border-default bg-elevated p-3 font-sans shadow-lg" :style="{ top: `${asking * H + 2}px` }" @submit.prevent="ask" @keydown.esc="asking = 0">
            <UInput v-model="q" autofocus size="sm" class="flex-1" :placeholder="`Ask or change line ${asking}`" /><UButton type="submit" size="sm" label="Send" :disabled="!view?.session" /><UButton size="sm" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="Close" @click="asking = 0" />
          </form>
        </div>
      </div>
    </div>
    <div v-if="newest" class="flex shrink-0 items-center gap-2 border-t border-default px-3 py-2 text-sm">
      <UIcon name="i-lucide-git-commit-horizontal" class="size-4 shrink-0 text-muted" />
      <span class="truncate" :title="newest.files.map((f) => f.path).join('\n')">{{ newest.title }}</span>
      <UButton class="ml-auto shrink-0" size="xs" color="neutral" variant="outline" icon="i-lucide-undo-2" label="Undo" :disabled="!canUndo || ui.busy" :title="canUndo ? 'Take this change back' : 'Claude is still working'" @click="call('undo')" />
    </div>
  </div>
</template>
