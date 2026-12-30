<script setup lang="ts">
// What was said about a decision: the last thing in full, the rest on request.
import { talkOn, type ContractPageState, type ContractTalk } from '~/utils/contractPage'

const props = defineProps<{ page: ContractPageState; id: string }>()
const emit = defineEmits<{ go: [id: string] }>()

const all = computed(() => talkOn(props.page, props.id))
const earlier = ref(false)
const shown = computed(() => (earlier.value ? all.value : all.value.slice(-1)))
const titleOf = (id: string) => props.page.decisions.find((d) => d.id === id)?.title
const changes = (t: ContractTalk) => t.changed.filter((x) => x !== props.id && titleOf(x))
</script>

<template>
  <div v-if="all.length" class="talk" data-testid="contract-talk">
    <button v-if="all.length > 1" type="button" class="more" :aria-expanded="earlier" @click="earlier = !earlier">{{ earlier ? 'Hide what was said before' : `What was said before (${all.length - 1})` }}</button>
    <div v-for="t in shown" :key="t.id + t.decision" class="turn">
      <p class="you">You said<template v-if="t.decision !== id && titleOf(t.decision)"> on “{{ titleOf(t.decision) }}”</template>: “{{ t.you }}”</p>
      <p class="reply">{{ t.reply }} <span v-if="t.source" class="src">{{ t.source }}</span></p>
      <p v-for="x in changes(t)" :key="x" class="to"><button type="button" @click="emit('go', x)">Go to “{{ titleOf(x) }}”</button></p>
    </div>
  </div>
</template>

<style scoped>
.talk { margin-bottom: 18px; padding-bottom: 16px; border-bottom: 1px solid var(--ui-border); }
.turn + .turn { margin-top: 14px; }
.you { font-size: 14px; color: var(--ui-text-muted); overflow-wrap: anywhere; }
.reply { margin-top: 4px; font-size: 17px; color: var(--ui-text-highlighted); white-space: pre-line; text-wrap: pretty; }
.src { padding: 0 4px; border: 1px solid var(--ui-border-accented); border-radius: 3px; font-size: 12px; color: var(--ui-text-muted); }
button { cursor: pointer; font-size: 14px; text-decoration: underline; text-underline-offset: 3px; }
button:hover { color: var(--ui-text-highlighted); }
button:focus-visible { outline: 3px solid var(--ui-info); outline-offset: 2px; }
.more { margin-bottom: 10px; color: var(--ui-text-muted); }
.to { margin-top: 6px; }
</style>
