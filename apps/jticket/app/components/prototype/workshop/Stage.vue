<script setup lang="ts">
// PROTOTYPE. The real app's reserved /jticket pages in iframes: one for every version or answer, so switching is at once.
// A design's versions are tabs and its states chips. With "Add notes" on, a click picks a part instead of using it, and takes a note.
import { screenOf, type WorkshopElement } from '~/utils/workshopTypes'
const { view, ui, items, item, option, isDesign, screen, openFile, goTo } = useWorkshop()
const wide = ref(false)
/** A design of this step opens with its versions and its Approve button; any other screen is only looked at. */
function see(id: string) { const d = items.value.find((i) => i.step === 'design' && i.page === id); if (d) goTo(d); else ui.page = id }
const W = computed(() => (wide.value ? 1280 : 390))
const H = computed(() => (wide.value ? 1600 : 844))
const src = (id: string) => view.value!.app + id
const mounted = computed(() => [...new Set([...(item.value?.options.map((o) => screenOf(item.value, o.id, ui.state)) ?? []), screen.value].filter(Boolean))])
const label = computed(() => view.value?.board.screens.find((s) => s.id === screen.value)?.label ?? 'The app')
const room = ref<HTMLElement | null>(null)
const box = useFlowBox(room)
const zoom = computed(() => Math.max(0.3, Math.min(1.5, (box.h - 24) / H.value, (box.w - 24) / W.value)))

const element = shallowRef<WorkshopElement | null>(null)
const draft = ref('')
const frames = new Map<string, HTMLIFrameElement>()
const hold = (id: string) => (el: unknown) => { if (el) frames.set(id, el as HTMLIFrameElement); else frames.delete(id) }
const tell = (id: string, f: HTMLIFrameElement) => f.contentWindow?.postMessage({ to: 'workshop', pick: ui.pick && !element.value, pins: [...ui.notes.flatMap((n, k) => (n.element.screen === id ? [{ n: k + 1, path: n.element.path }] : [])), ...(element.value?.screen === id ? [{ n: ui.notes.length + 1, path: element.value.path }] : [])] }, view.value!.app)
watch([() => ui.pick, () => ui.notes.length, element], () => frames.forEach((f, id) => tell(id, f)))
watch([screen, () => ui.pick], () => { element.value = null })
function hear(e: MessageEvent) {
  if (!view.value || e.origin !== new URL(view.value.app).origin || e.data?.from !== 'workshop') return
  const from = [...frames].find(([, f]) => f.contentWindow === e.source)
  if (!from) return
  if (e.data.type === 'ready') tell(...from)
  if (e.data.type === 'picked') { element.value = { ...(e.data.element as WorkshopElement), screen: from[0] }; draft.value = '' }
}
onMounted(() => window.addEventListener('message', hear))
onUnmounted(() => window.removeEventListener('message', hear))
const at = computed(() => {
  const b = element.value?.box
  if (!b) return {}
  const z = zoom.value
  const below = (b.y + b.h) * z + 180 < H.value * z
  return { left: `${Math.max(0, Math.min(W.value * z - 320, b.x * z))}px`, ...(below ? { top: `${Math.max(8, (b.y + b.h) * z + 10)}px` } : { bottom: `${Math.max(8, (H.value - b.y) * z + 10)}px` }) }
})
function add() {
  if (!draft.value.trim() || !element.value) return
  ui.notes.push({ text: draft.value.trim(), element: element.value, version: isDesign.value && !ui.page ? option.value?.id : undefined })
  element.value = null
}
function code() { const e = element.value!; if (e.files[0]) openFile(e.files[0], e.testid || e.text) }
const notesOn = (version: string) => ui.notes.filter((n) => n.version === version && n.element.screen.startsWith(`${item.value?.page}?`)).length
</script>

<template>
  <section class="flex min-h-0 min-w-0 flex-col border-l border-default bg-elevated/40">
    <div class="flex h-10 shrink-0 items-center gap-2 border-b border-default px-3 text-xs">
      <div v-if="isDesign && !ui.page" class="flex min-w-0 gap-1 overflow-x-auto" role="tablist" aria-label="Versions">
        <button v-for="o in item!.options" :key="o.id" role="tab" :aria-selected="o.id === option?.id" :title="o.label" class="relative h-7 min-w-8 shrink-0 rounded-md px-2 text-sm font-medium" :class="o.id === option?.id ? 'bg-inverted text-inverted' : 'text-muted hover:bg-elevated'" @click="ui.version = o.id">{{ o.id.toUpperCase() }}<span v-if="notesOn(o.id)" class="ml-1 text-xs text-info">{{ notesOn(o.id) }}</span></button>
      </div>
      <span v-else class="truncate" :class="ui.trying || ui.chosen ? 'text-info' : 'text-muted'">{{ (ui.trying || ui.chosen) && option ? `If you pick "${option.label}"` : screen ? label : 'The app' }}</span>
      <span class="ml-auto flex shrink-0 gap-1">
        <UButton size="xs" color="neutral" variant="ghost" :icon="wide ? 'i-lucide-monitor' : 'i-lucide-smartphone'" :aria-label="wide ? 'Show as a phone' : 'Show as a wide window'" :disabled="!screen" @click="wide = !wide" />
        <UButton v-if="screen" size="xs" color="neutral" variant="ghost" icon="i-lucide-external-link" aria-label="Open in a new tab" :to="src(screen)" target="_blank" />
        <UButton size="xs" color="neutral" :variant="ui.pick ? 'solid' : 'outline'" icon="i-lucide-message-square-plus" :label="ui.pick ? 'Click a part' : 'Add notes'" :aria-pressed="ui.pick" :disabled="!screen" @click="ui.pick = !ui.pick" />
      </span>
    </div>
    <div v-if="isDesign && !ui.page && item!.states?.length" class="flex shrink-0 flex-wrap gap-1 border-b border-default px-3 py-1.5" role="group" aria-label="States">
      <button v-for="(x, k) in item!.states" :key="x.id" class="rounded-full px-3 py-1 text-xs" :class="(ui.state || item!.states[0]!.id) === x.id ? 'bg-accented font-medium' : 'text-muted hover:bg-elevated'" @click="ui.state = k ? x.id : ''">{{ x.label }}</button>
    </div>
    <div ref="room" class="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
      <p v-if="view && !view.appUp" class="max-w-xs text-center text-sm text-muted">The app is not answering, so it can’t be shown.</p>
      <p v-else-if="!screen" class="text-sm text-muted">The first screen appears here.</p>
      <div v-else class="relative shrink-0" :style="{ width: `${W * zoom}px`, height: `${H * zoom}px` }">
        <div class="size-full overflow-hidden rounded-3xl bg-white ring-1 ring-accented" :class="ui.pick && 'ring-2 ring-info'">
          <iframe v-for="id in mounted" :key="id" :ref="hold(id)" :src="src(id)" :title="id" class="absolute left-0 top-0 origin-top-left rounded-3xl border-0" :class="id !== screen && 'invisible'" :style="{ width: `${W}px`, height: `${H}px`, transform: `scale(${zoom})` }" />
        </div>
        <form v-if="element" class="absolute z-20 w-80 space-y-2 rounded-lg border border-default bg-default p-3 shadow-lg" :style="at" @submit.prevent="add" @keydown.esc="element = null">
          <div class="flex items-center gap-2 text-sm"><b class="truncate font-medium">{{ element.text || element.label || element.testid || element.tag }}</b><UButton class="ml-auto" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Close" @click="element = null" /></div>
          <UTextarea v-model="draft" autofocus :rows="2" autoresize class="w-full" placeholder="What should change here?" aria-label="Your note" @keydown.enter.exact.prevent="add" />
          <div class="flex gap-2"><UButton type="submit" size="sm" label="Add note" :disabled="!draft.trim()" /><UButton size="sm" color="neutral" variant="ghost" icon="i-lucide-code" label="Show its code" :disabled="!element.files.length" @click="code" /></div>
        </form>
      </div>
    </div>
    <div v-if="view?.board.screens.length" class="flex shrink-0 gap-1 overflow-x-auto border-t border-default p-2">
      <button v-if="ui.page && item" class="shrink-0 rounded-md px-3 py-1.5 text-sm text-primary hover:bg-elevated" @click="ui.page = ''">Back to the {{ isDesign ? 'design' : 'question' }}</button>
      <button v-for="x in view.board.screens" :key="x.id" class="shrink-0 rounded-md px-3 py-1.5 text-sm" :class="screen.split('?')[0] === x.id ? 'bg-accented font-medium' : 'text-muted hover:bg-elevated'" :title="x.note" @click="see(x.id)">{{ x.label }}</button>
    </div>
  </section>
</template>
