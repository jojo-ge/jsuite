<script setup lang="ts">
// PROTOTYPE. A file you read and edit in the page: highlighted text under a see-through textarea.
// A line number asks the agent about that line.
import { SRC } from '~/composables/useFlowProto'
// `from` and `to` show a part of the file, and `flow` lets it grow instead of scrolling: two of them make room between lines.
const props = withDefaults(defineProps<{ file: string; reveal?: string; head?: boolean; from?: number; to?: number; flow?: boolean }>(), { reveal: '', head: true, from: 0, to: undefined, flow: false })
const { s, locked, askLine } = useFlowProto()
const { tokenise, theme } = useShiki()
const all = computed(() => (s.files[props.file] ?? '').split('\n'))
const lines = computed(() => all.value.slice(props.from, props.to))
const text = computed({ get: () => lines.value.join('\n'), set: (v: string) => { s.files[props.file] = [...all.value.slice(0, props.from), v, ...(props.to === undefined ? [] : all.value.slice(props.to))].join('\n') } })
const tokens = shallowRef<{ tokens: { content: string; color?: string }[] }[]>([])
const lang = computed(() => props.file.split('.').pop())
let turn = 0
watch([all, theme, lang], async () => {
  const mine = ++turn
  const t = await tokenise(all.value.join('\n'), lang.value)
  if (mine === turn) tokens.value = t
}, { immediate: true })
const shown = computed(() => lines.value.map((l, i) => {
  const t = tokens.value[i + props.from]
  return t && t.tokens.map((x) => x.content).join('') === l ? t.tokens : [{ content: l, color: undefined }]
}))
const isLocked = computed(() => locked(props.file))
const marked = computed(() => (props.reveal ? lines.value.findIndex((l) => l.includes(props.reveal)) : -1))
// Green: what the last answer, or the one pointed at, wrote. Blue: the part of the app under the pointer.
const added = computed(() => { const was = s.was?.[props.file]?.split('\n'); return was ? lines.value.map((l) => !!l.trim() && !was.includes(l)) : [] })
const pointed = computed(() => { const x = SRC[s.point]; return x?.file === props.file ? lines.value.findIndex((l) => l.includes(x.line)) : -1 })
function over(e: MouseEvent) {
  const l = lines.value[Math.floor((e.offsetY) / H)] ?? ''
  s.point = Object.entries(SRC).find(([, x]) => x.file === props.file && l.includes(x.line))?.[0] ?? ''
}
const box = ref<HTMLElement | null>(null)
const H = 21
watch([() => props.file, () => props.reveal], async () => {
  asking.value = 0
  await nextTick()
  if (box.value) box.value.scrollTop = marked.value < 0 ? 0 : Math.max(0, marked.value * H - box.value.clientHeight / 2)
})
onMounted(() => { if (box.value && marked.value > 0) box.value.scrollTop = Math.max(0, marked.value * H - box.value.clientHeight / 2) })
const asking = ref(0)
const q = ref('')
const notes = computed(() => s.notes.filter((n) => n.file === props.file))
const here = computed(() => notes.value.filter((n) => n.line === asking.value))
function send() {
  if (!q.value.trim()) return
  askLine(props.file, asking.value, q.value.trim())
  q.value = ''
}
function tab(e: KeyboardEvent) {
  const el = e.target as HTMLTextAreaElement
  const at = el.selectionStart
  text.value = `${text.value.slice(0, at)}  ${text.value.slice(el.selectionEnd)}`
  nextTick(() => el.setSelectionRange(at + 2, at + 2))
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-col bg-default">
    <div v-if="head" class="flex shrink-0 items-center gap-2 border-b border-default px-3 py-1.5 text-xs">
      <span class="truncate font-mono text-muted" :title="file">{{ file }}</span>
      <span class="ml-auto flex shrink-0 items-center gap-1 text-muted">
        <UIcon :name="isLocked ? 'i-lucide-lock' : 'i-lucide-pencil'" class="size-3.5" />{{ isLocked ? 'Locked' : 'Editable' }}
      </span>
    </div>
    <div ref="box" class="relative font-mono text-[13px]" :class="flow ? (asking ? 'z-30' : 'overflow-x-auto overflow-y-hidden') : 'min-h-0 flex-1 overflow-auto'" :style="{ lineHeight: `${H}px` }">
      <div class="flex w-max min-w-full" :class="!flow && 'py-2'">
        <div class="sticky left-0 z-10 shrink-0 select-none bg-default pr-2">
          <button
            v-for="(_, i) in lines"
            :key="i"
            class="group flex w-12 items-center justify-end gap-1 pl-1 text-xs text-dimmed hover:text-highlighted"
            :style="{ height: `${H}px` }"
            :aria-label="`Ask about line ${from + i + 1}`"
            @click="asking = asking === from + i + 1 ? 0 : from + i + 1"
          >
            <UIcon name="i-lucide-message-circle" class="size-3 opacity-0 group-hover:opacity-100" :class="notes.some((n) => n.line === from + i + 1) && 'text-info opacity-100'" />{{ from + i + 1 }}
          </button>
        </div>
        <div class="relative min-w-0 flex-1 pr-6">
          <div aria-hidden="true">
            <div v-for="(l, i) in shown" :key="i" class="whitespace-pre" :class="i === pointed ? 'bg-info/20' : added[i] ? 'bg-success/15' : i === marked && 'bg-amber-400/20'" :style="{ height: `${H}px` }"><span v-for="(t, j) in l" :key="j" :style="{ color: t.color }">{{ t.content }}</span></div>
          </div>
          <textarea
            v-model="text"
            :readonly="isLocked"
            :aria-label="`Edit ${file}`"
            spellcheck="false"
            wrap="off"
            class="absolute inset-0 size-full resize-none overflow-hidden whitespace-pre bg-transparent p-0 text-transparent caret-neutral-900 outline-none selection:bg-info/25 dark:caret-white"
            :style="{ lineHeight: `${H}px` }"
            @keydown.tab.prevent="tab"
            @mousemove="over"
            @mouseleave="s.point = ''"
          />
          <div v-if="asking" class="absolute left-2 z-20 w-96 max-w-[90%] space-y-2 rounded-md border border-default bg-elevated p-3 font-sans text-sm leading-normal shadow-lg" :style="{ top: `${(asking - from) * H + 2}px` }">
            <div v-for="(n, i) in here" :key="i"><p class="font-medium">{{ n.q }}</p><p class="text-muted">{{ n.a }}</p></div>
            <form class="flex gap-2" @submit.prevent="send">
              <UInput v-model="q" autofocus size="sm" class="flex-1" :placeholder="`Ask about line ${asking}`" />
              <UButton type="submit" size="sm" label="Ask" />
              <UButton size="sm" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="Close" @click="asking = 0" />
            </form>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
