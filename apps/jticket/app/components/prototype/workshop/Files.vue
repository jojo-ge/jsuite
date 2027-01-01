<script setup lang="ts">
// PROTOTYPE. The code this feature touches, by layer, with what changed in it; and a search over the whole codebase.
const { view, ui, open, openFile } = useWorkshop()
const find = ref('')
const all = shallowRef<string[]>([])
watch(() => [view.value?.touched.length, !!find.value], async () => { if (find.value || !all.value.length) all.value = await $fetch<string[]>('/api/prototype/workshop/files').catch(() => all.value) }, { immediate: true })
const base = (f: string) => f.split('/').pop()!
const change = (f: string) => view.value?.touched.find((t) => t.path === f)
const groups = computed(() => {
  const named = view.value?.board.files ?? []
  const out = new Map<string, string[]>()
  for (const f of named) out.set(f.layer, [...(out.get(f.layer) ?? []), f.path])
  const rest = (view.value?.touched ?? []).filter((t) => !named.some((f) => f.path === t.path)).map((t) => t.path)
  return [...out].map(([name, files]) => ({ name, files })).concat(rest.length ? [{ name: 'Also changed', files: rest }] : [])
})
const hits = computed(() => {
  const words = find.value.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length ? all.value.filter((f) => words.every((w) => f.toLowerCase().includes(w))).sort((a, b) => a.length - b.length).slice(0, 60) : []
})
const waiting = (f: string) => open.value.filter((i) => i.file === f).length
const why = (f: string) => view.value?.board.files.find((x) => x.path === f)?.why
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <div class="shrink-0 p-2"><UInput v-model="find" size="sm" icon="i-lucide-search" class="w-full" placeholder="Find any file" aria-label="Find any file" /></div>
    <div class="min-h-0 flex-1 overflow-y-auto pb-3">
      <template v-if="find.trim()">
        <button v-for="f in hits" :key="f" class="block w-full px-3 py-1 text-left font-mono text-[13px] hover:bg-elevated" :class="ui.file === f ? 'bg-elevated text-highlighted' : 'text-muted'" :title="f" @click="openFile(f)"><span class="block truncate">{{ base(f) }}</span><span class="block truncate text-[11px] text-dimmed">{{ f.slice(0, -base(f).length - 1) }}</span></button>
        <p v-if="!hits.length" class="px-3 text-xs text-muted">No file has that name.</p>
      </template>
      <div v-for="g in groups" v-else :key="g.name" class="mb-3">
        <p class="px-3 py-1 text-xs text-muted">{{ g.name }}</p>
        <button v-for="f in g.files" :key="f" class="flex w-full items-center gap-2 px-3 py-1 text-left font-mono text-[13px]" :class="ui.file === f ? 'bg-elevated text-highlighted' : 'text-muted hover:bg-elevated/50'" :title="why(f) ? `${f}\n${why(f)}` : f" @click="openFile(f)">
          <span class="truncate">{{ base(f) }}</span>
          <span v-if="waiting(f)" class="ml-auto grid size-4 shrink-0 place-items-center rounded-full bg-warning/20 font-sans text-[11px] text-warning" :title="`${waiting(f)} to settle here`">{{ waiting(f) }}</span>
          <span v-if="change(f)" class="shrink-0 text-xs" :class="!waiting(f) && 'ml-auto'"><span class="text-success">+{{ change(f)!.plus }}</span> <span v-if="change(f)!.minus" class="text-error">−{{ change(f)!.minus }}</span></span>
        </button>
      </div>
      <p v-if="!find.trim() && !groups.length" class="px-3 text-xs text-muted">The files this feature touches are listed here.</p>
    </div>
  </div>
</template>
