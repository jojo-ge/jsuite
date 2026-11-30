<script setup lang="ts">
// The project page's Docs tab: the project's documents in a sidebar — grouped
// by kind, narrowed by a kind and a text selector — beside the selected one,
// read inline with the reader's own article and notes rail
// (<DocumentArticle>, the component /e/<key> renders), so a note written here
// is the reader's note and the other way round. The selection rides in
// `?doc=DOC-n`; with none, the first document opens. On a narrow window the
// sidebar collapses to the selectors and a document picker.
// Logic: app/utils/projectDocSidebar.ts.
import type { Doc, Project } from '~/composables/useTracker'
import type { Explainer, ExplainerMeta } from '@jsuite/documents/types'

const props = defineProps<{ project: Project; docs: Doc[] }>()

const route = useRoute()
const router = useRouter()

// The pool's metadata, for each document's kind (its first tag). Lazy: the
// sidebar lists the docs at once and files them by kind when it lands.
const { data: pool, status: poolStatus } = useLazyFetch<ExplainerMeta[]>('/api/documents', { default: () => [] })
const poolSettled = computed(() => poolStatus.value === 'success' || poolStatus.value === 'error')
const rows = computed(() => sidebarDocs(props.docs, pool.value ?? []))

// ── the selectors ──
const ALL = '__all'
const kind = ref<string>(ALL)
const query = ref('')
const kindItems = computed(() => [
  { value: ALL, label: `All kinds (${rows.value.length})` },
  ...sidebarKindItems(rows.value).map((k) => ({ value: k.value, label: `${k.label} (${k.count})` })),
])
// A kind that is no longer among the project's docs falls back to all of them.
watch(kindItems, (items) => {
  if (!items.some((i) => i.value === kind.value)) kind.value = ALL
})
const visible = computed(() => filterSidebarDocs(rows.value, { kind: kind.value === ALL ? null : kind.value, query: query.value }))
const groups = computed(() => groupSidebarDocs(visible.value))

// ── the selection ──
// The first document is first in kind order, which needs the pool: until it
// lands, only a document `?doc=` names opens — otherwise the pick would jump.
const selected = computed(() =>
  poolSettled.value ? selectSidebarDoc(rows.value, route.query.doc) : namedSidebarDoc(rows.value, route.query.doc),
)
function choose(key: string) {
  if (key === selected.value?.key) return
  router.replace({ query: { ...route.query, doc: key } })
}
// The narrow picker: the documents the selectors leave, plus the open one.
const pickerItems = computed(() => {
  const list = visible.value.some((d) => d.key === selected.value?.key) || !selected.value ? visible.value : [selected.value, ...visible.value]
  return list.map((d) => ({ value: d.key, label: `${d.key} — ${d.title}` }))
})

// Keyed by the pool key, so choosing another document fetches it (and coming
// back to one reads it from the cache).
const { data: fetched, status: contentStatus } = useLazyAsyncData<Explainer | null>(
  () => `project-doc:${selected.value?.documentKey ?? ''}`,
  () => (selected.value?.documentKey ? $fetch<Explainer>(`/api/documents/${encodeURIComponent(selected.value.documentKey)}`).catch(() => null) : Promise.resolve(null)),
)
// Only the selected document's content — never the last one's while the next loads.
const content = computed(() => (fetched.value && fetched.value.key === selected.value?.documentKey ? fetched.value : null))
const loading = computed(() => !!selected.value?.documentKey && (contentStatus.value === 'pending' || contentStatus.value === 'idle' || (!!fetched.value && !content.value)))

// The notes rail: DocumentArticle opens it when the document has notes; a
// newly chosen document starts closed until its own notes say otherwise.
const railOpen = ref(false)
watch(() => selected.value?.documentKey, () => (railOpen.value = false))
const article = ref<{ writtenCount: number } | null>(null)
const writtenCount = computed(() => article.value?.writtenCount ?? 0)
</script>

<template>
  <section>
    <div v-if="!docs.length" class="flex flex-col items-center gap-3 rounded-lg border border-dashed border-default py-10 text-center">
      <p class="text-sm text-muted">No documents in {{ project.key }} yet.</p>
      <UButton icon="i-lucide-file-plus" size="sm" variant="soft" :to="`/docs/new?project=${project.id}`">New doc</UButton>
    </div>

    <div v-else class="flex flex-col gap-3 md:h-[calc(100vh-15rem)] md:min-h-[480px] md:flex-row">
      <!-- The sidebar: selectors over the documents, grouped by kind -->
      <aside class="flex min-w-0 flex-col gap-2 md:w-64 md:shrink-0">
        <div class="flex gap-2 md:flex-col">
          <UInput
            v-model="query"
            icon="i-lucide-search"
            size="sm"
            placeholder="Filter documents"
            aria-label="Filter documents by text"
            class="min-w-0 flex-1 md:flex-none"
          />
          <div class="flex min-w-0 flex-1 gap-2 md:flex-none">
            <USelect v-model="kind" :items="kindItems" value-key="value" size="sm" class="min-w-0 flex-1" aria-label="Filter documents by kind" />
            <UButton icon="i-lucide-file-plus" size="sm" color="neutral" variant="soft" class="shrink-0" :to="`/docs/new?project=${project.id}`">
              New doc
            </UButton>
          </div>
        </div>

        <!-- Narrow window: the list collapses into a picker -->
        <USelect
          :model-value="selected?.key"
          :items="pickerItems"
          value-key="value"
          size="sm"
          class="w-full md:hidden"
          aria-label="Document"
          @update:model-value="choose(String($event))"
        />

        <nav class="scroll-thin hidden min-h-0 flex-1 overflow-y-auto rounded-lg border border-default md:block" aria-label="Documents">
          <p v-if="!groups.length" class="px-3 py-4 text-center text-xs text-muted">No documents match.</p>
          <div v-for="g in groups" :key="g.kind ?? ''" class="border-b border-default/60 last:border-0">
            <div class="flex items-center gap-1.5 px-3 pb-1 pt-2">
              <DocumentKindIcon :kind="g.kind" size="xs" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-muted">{{ g.label }}</span>
              <span class="text-[11px] text-dimmed">{{ g.docs.length }}</span>
            </div>
            <button
              v-for="d in g.docs"
              :key="d.id"
              type="button"
              class="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-elevated/50"
              :class="d.key === selected?.key ? 'bg-elevated' : ''"
              :aria-current="d.key === selected?.key ? 'page' : undefined"
              @click="choose(d.key)"
            >
              <span class="line-clamp-2 text-sm" :class="d.key === selected?.key ? 'font-medium' : ''">{{ d.title }}</span>
              <span class="flex items-center gap-2">
                <DocumentKindIcon :kind="d.kind" size="xs" />
                <span class="font-mono text-[11px] text-dimmed">{{ d.key }}</span>
                <UBadge :color="DOC_STATUS_META[d.status].color" variant="subtle" size="xs" class="ml-auto">
                  {{ DOC_STATUS_META[d.status].label }}
                </UBadge>
              </span>
            </button>
          </div>
        </nav>
      </aside>

      <!-- The selected document, read inline -->
      <div v-if="!selected" class="flex h-[75vh] min-h-[420px] min-w-0 flex-1 items-center justify-center rounded-lg border border-default text-sm text-muted md:h-auto md:min-h-0">
        Loading…
      </div>
      <div v-else class="flex h-[75vh] min-h-[420px] min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-default md:h-auto md:min-h-0">
        <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-default px-3 py-1.5">
          <span class="font-mono text-xs text-muted">{{ selected.key }}</span>
          <span class="min-w-0 flex-1 truncate text-sm font-medium">{{ selected.title }}</span>
          <DocumentKindIcon :kind="selected.kind" size="xs" />
          <UBadge :color="DOC_STATUS_META[selected.status].color" variant="subtle" size="sm">
            {{ DOC_STATUS_META[selected.status].label }}
          </UBadge>
          <UButton
            v-if="content"
            :icon="railOpen ? 'i-lucide-panel-right-close' : 'i-lucide-message-square'"
            size="xs"
            color="neutral"
            variant="ghost"
            :label="writtenCount ? String(writtenCount) : 'Notes'"
            :aria-label="writtenCount ? `${writtenCount} notes written` : 'Notes'"
            @click="railOpen = !railOpen"
          />
          <UButton
            v-if="selected.documentKey"
            icon="i-lucide-book-open"
            size="xs"
            color="neutral"
            variant="ghost"
            label="Open in reader"
            :to="readerPath(selected.documentKey)"
          />
          <UButton icon="i-lucide-pencil" size="xs" color="neutral" variant="ghost" label="Edit" :to="`/docs/${selected.key}?edit=1`" />
        </div>

        <div class="flex min-h-0 flex-1 flex-col">
          <div v-if="loading" class="py-16 text-center text-sm text-muted">Loading…</div>
          <DocumentArticle
            v-else-if="content"
            ref="article"
            :key="content.key"
            v-model:rail-open="railOpen"
            :doc="content"
          />
          <p v-else class="py-16 text-center text-sm text-muted">No content yet for this document.</p>
        </div>
      </div>
    </div>
  </section>
</template>
