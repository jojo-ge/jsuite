<script setup lang="ts">
// The one panel beside a decision: the block the agent picked for it, then
// how each answer ends, then the code the answer writes (panelFor).
import { CONTRACT_BLOCKS, answerOf, contractStep, panelFor, pickOf, type ContractPageState } from '~/utils/contractPage'

const props = defineProps<{ page: ContractPageState; id: string }>()
const d = computed(() => props.page.decisions.find((x) => x.id === props.id)!)
const step = computed(() => contractStep(props.page, props.id))
const pick = computed(() => pickOf(props.page, props.id))
const chosen = computed(() => answerOf(props.page, props.id).pick)
const block = computed(() => d.value.block)
const shows = computed(() => {
  const panel = panelFor(step.value)
  return panel === 'block' && !block.value ? null : panel === 'code' && !pick.value?.code.length ? 'endings' : panel
})
</script>

<template>
  <aside v-if="shows" data-testid="contract-side" :data-shows="shows">
    <div class="block">
      <template v-if="shows === 'endings'">
        <h3>Every ending</h3>
        <dl class="ends">
          <template v-for="p in d.picks" :key="p.id">
            <dt :class="{ mine: p.id === chosen }">{{ p.name }}<em v-if="p.id === chosen">Your answer</em></dt>
            <dd>{{ p.ending }}</dd>
          </template>
        </dl>
      </template>
      <template v-else-if="shows === 'code'">
        <h3>What it writes</h3>
        <div v-for="(c, i) in pick!.code" :key="i"><p class="file">{{ c.file }}</p><pre>{{ c.text }}</pre></div>
      </template>
      <template v-else-if="block">
        <h3>{{ CONTRACT_BLOCKS[block.kind].name }}</h3>
        <template v-if="block.kind === 'rule'">
          <p class="said">{{ block.text }} <span class="src">{{ block.source }}</span></p>
          <p>{{ block.so }}</p>
        </template>
        <dl v-else-if="block.kind === 'stakes'" class="stakes">
          <dt>The worst case</dt><dd>{{ block.worst }}</dd>
          <dt>Can it change later?</dt><dd>{{ block.later }}</dd>
        </dl>
        <table v-else :class="block.kind">
          <thead><tr><td /><th v-for="c in block.columns" :key="c" scope="col">{{ c }}</th></tr></thead>
          <tbody>
            <tr v-for="(row, i) in block.rows" :key="i" :class="{ hot: i === block.hot }"><th scope="row">{{ row[0] }}</th><td v-for="(cell, n) in row.slice(1)" :key="n" :class="{ q: cell.endsWith('?') }">{{ cell }}</td></tr>
          </tbody>
        </table>
      </template>
    </div>
  </aside>
</template>

<style scoped>
aside { font-size: 16px; line-height: 1.5; color: var(--ui-text-toned); }
h3 { margin-bottom: 10px; font-size: 15px; font-weight: 600; color: var(--jt-mark); }
table { width: 100%; table-layout: fixed; border-collapse: collapse; text-align: left; }
th, td { padding: 8px 16px 8px 0; vertical-align: top; font-weight: 400; border-bottom: 1px solid var(--ui-border); overflow-wrap: break-word; }
thead :is(th, td) { padding-top: 0; font-size: 14px; color: var(--ui-text-muted); }
thead td { width: 26%; }
.clocks thead td { width: 48%; }
.clocks td { font-variant-numeric: tabular-nums; }
tbody th { font-weight: 600; color: var(--ui-text-highlighted); }
tr:last-child > * { border-bottom: 0; }
.q, .hot > * { font-weight: 600; color: var(--jt-mark); }
.said { margin-bottom: 6px; font-size: 17px; color: var(--ui-text-highlighted); }
.src { padding: 0 4px; border: 1px solid var(--ui-border-accented); border-radius: 3px; font-size: 12px; color: var(--ui-text-muted); }
dt { color: var(--ui-text-muted); }
dd { color: var(--ui-text-highlighted); }
.stakes { display: grid; grid-template-columns: auto 1fr; gap: 6px 20px; }
.ends dt { margin-top: 14px; font-size: 15px; }
.ends dt:first-child { margin-top: 0; }
.mine { font-weight: 600; color: var(--jt-mark); }
em { margin-left: 8px; padding: 0 6px; border: 1px solid; border-radius: 4px; font-size: 13px; font-style: normal; }
.file { margin-top: 12px; font: 600 13px/1.6 var(--font-mono); color: var(--ui-text-highlighted); overflow-wrap: anywhere; }
pre { margin-top: 4px; font: 13px/1.6 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ui-text-highlighted); }
</style>
