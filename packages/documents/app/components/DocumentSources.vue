<script setup lang="ts">
// The Sources section at the foot of a document: what its content rests on —
// web pages as links, places in code as `path:line @ commit` — or, with none,
// the reason it gives for having none. A document with neither renders
// nothing. It prints with the article (Export PDF), a link's URL spelled out.
import type { Explainer } from '../../types'
import { codeSourceLabel, wellFormedSources } from '../../sources'

const props = defineProps<{ doc: Pick<Explainer, 'sources' | 'noSourcesReason'> }>()

const sources = computed(() => wellFormedSources(props.doc))
const reason = computed(() => (sources.value.length ? '' : (props.doc.noSourcesReason ?? '').trim()))
</script>

<template>
  <section v-if="sources.length || reason" id="sources" data-block="sources" class="jx-sources mt-12 border-t border-default pt-6">
    <h2 class="mb-3 text-[15px] font-semibold uppercase tracking-wide">Sources</h2>
    <ol v-if="sources.length" class="list-decimal space-y-2 pl-5 text-[14px] leading-relaxed">
      <li v-for="(s, i) in sources" :key="i" class="pl-1">
        <template v-if="s.kind === 'web'">
          <a :href="s.url" target="_blank" rel="noopener noreferrer" class="text-primary underline-offset-2 hover:underline">{{ s.title }}</a>
          <span class="hidden break-all text-dimmed print:inline"> — {{ s.url }}</span>
        </template>
        <code v-else class="rounded bg-elevated px-1.5 py-0.5 font-mono text-[13px]" :title="s.commit">{{ codeSourceLabel(s) }}</code>
        <span v-if="s.note" class="text-muted"> — {{ s.note }}</span>
      </li>
    </ol>
    <p v-else class="text-[14px] leading-relaxed text-muted">
      <span class="font-medium text-default">No sources.</span> {{ reason }}
    </p>
  </section>
</template>
