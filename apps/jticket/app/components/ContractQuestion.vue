<script setup lang="ts">
// One decision: the question, where it comes from, one example, the card with
// the next step, and three quiet links. The panel beside it is ContractSide.
import { answerOf, conflictsOf, contractStep, pickOf, type ContractAct, type ContractPageState } from '~/utils/contractPage'

const props = defineProps<{ page: ContractPageState; id: string; projectId: string; busy: boolean; problem: string }>()
const emit = defineEmits<{ act: [act: ContractAct]; go: [id: string]; retry: [] }>()

const d = computed(() => props.page.decisions.find((x) => x.id === props.id)!)
const a = computed(() => answerOf(props.page, props.id))
const pick = computed(() => pickOf(props.page, props.id))
const step = computed(() => contractStep(props.page, props.id))
// An earlier decision that some answer goes against is seen before the question is answered — once: the block may show it already, and the card says it of the answer that is picked.
const conflicts = computed(() => (pick.value ? [] : conflictsOf(d.value).filter((c) => !(d.value.block?.kind === 'rule' && d.value.block.source === c.source))))

const open = ref<'' | 'sofar' | 'known' | 'note' | 'ask'>('')
const toggle = (x: typeof open.value) => (open.value = open.value === x ? '' : x)
const note = ref(a.value.note)
const saveNote = () => { if (note.value.trim() !== a.value.note) emit('act', { do: 'note', text: note.value.trim() }) }
// Where the card has the box, it takes questions too; past it, this does.
const canAsk = computed(() => !['answer', 'reading', 'leave'].includes(step.value))
const question = ref('')
const ask = () => { if (question.value.trim() && !props.busy) emit('act', { do: 'ask', text: question.value.trim() }) }
// Kept until it is with the agent.
watch(() => a.value.ask?.id, (id) => { if (id && a.value.ask!.text === question.value.trim()) { question.value = ''; open.value = '' } })
const seenGaps = computed(() => (pick.value?.gaps ?? []).filter((g) => a.value.gaps[g.id]?.ok || step.value === 'settled'))
</script>

<template>
  <article class="two">
    <div class="col">
      <h1 data-testid="contract-question">{{ d.question }}</h1>
      <p class="ctx">{{ d.context }}</p>
      <p class="ctx"><b>For example.</b> {{ d.story }}</p>
      <p v-for="c in conflicts" :key="c.text" class="before"><b>You decided before:</b> {{ c.text }} <span class="src">{{ c.source }}</span></p>

      <ContractCard :page="page" :id="id" :project-id="projectId" :busy="busy" :problem="problem" @act="emit('act', $event)" @go="emit('go', $event)" @retry="emit('retry')" />

      <footer>
        <p class="links">
          <button v-if="canAsk" type="button" :aria-expanded="open === 'ask'" data-testid="contract-ask" @click="toggle('ask')">Ask something, or say what is wrong</button>
          <button v-if="step !== 'answer'" type="button" :aria-expanded="open === 'sofar'" @click="toggle('sofar')">My answers so far</button>
          <button v-if="d.known.length" type="button" :aria-expanded="open === 'known'" @click="toggle('known')">Settled before this</button>
          <button type="button" :aria-expanded="open === 'note'" @click="toggle('note')">{{ a.note ? 'My note ✓' : 'Leave a note' }}</button>
        </p>
        <ul v-if="open === 'known'" class="known"><li v-for="k in d.known" :key="k.text">{{ k.text }} <span v-if="k.source" class="src">{{ k.source }}</span></li></ul>
        <form v-else-if="open === 'ask' && canAsk" @submit.prevent="ask">
          <textarea id="contract-aside" v-model="question" rows="2" maxlength="2000" aria-label="Your question, or what is wrong" placeholder="Your answer stays as it is meanwhile." @keydown.meta.enter="ask" @keydown.ctrl.enter="ask" />
          <button class="send" :disabled="busy || !question.trim()">Send <kbd>⌘ Enter</kbd></button>
        </form>
        <textarea v-else-if="open === 'note'" v-model="note" rows="2" maxlength="2000" aria-label="Note on this decision" placeholder="For the agents that write the contract. Nobody replies to it here." @blur="saveNote" />
        <dl v-else-if="open === 'sofar' && step !== 'answer'" class="sofar">
          <div><dt>Your words</dt><dd>{{ a.byAgent ? 'You let me choose' : a.text || 'You chose from the answers' }}</dd><button type="button" @click="emit('act', { do: 'edit' })">Change</button></div>
          <div v-if="pick && a.accepted"><dt>It means</dt><dd>{{ pick.name }}</dd></div>
          <div v-for="g in seenGaps" :key="g.id"><dt>{{ g.question }}</dt><dd>{{ a.gaps[g.id]?.value }}</dd><button type="button" @click="emit('act', { do: 'reopenGap', gap: g.id })">Change</button></div>
        </dl>
      </footer>
    </div>
    <ContractSide :page="page" :id="id" class="side" />
  </article>
</template>

<style scoped>
.two { display: grid; grid-template-columns: minmax(0, 640px); gap: 40px 72px; }
.side { border-top: 1px solid var(--ui-border); padding-top: 24px; }
@container contract (min-width: 1100px) {
  .two { grid-template-columns: minmax(0, 640px) minmax(0, 520px); }
  .side { border: 0; border-left: 1px solid var(--ui-border); padding: 0 0 0 40px; }
  .side :deep(.block) { position: sticky; top: 24px; }
}
.col { font-size: 17px; line-height: 1.6; color: var(--ui-text-toned); }
h1 { font-size: 32px; line-height: 1.2; letter-spacing: -.02em; font-weight: 700; color: var(--ui-text-highlighted); text-wrap: balance; }
.ctx { margin-top: 13px; text-wrap: pretty; }
b { font-weight: 600; color: var(--ui-text-highlighted); }
.before { margin-top: 13px; padding-left: 14px; border-left: 3px solid var(--ui-warning); }
.src { padding: 0 4px; border: 1px solid var(--ui-border-accented); border-radius: 3px; font-size: 12px; color: var(--ui-text-muted); }
footer { margin-top: 22px; font-size: 15px; line-height: 1.5; }
.links { display: flex; flex-wrap: wrap; gap: 6px 18px; }
button { cursor: pointer; }
.links button { padding: 2px 0; color: var(--ui-text-muted); border-bottom: 1px solid var(--ui-border); }
.links button:is(:hover, [aria-expanded='true']) { color: var(--ui-text-highlighted); border-color: currentColor; }
.known { margin-top: 16px; padding-left: 18px; list-style: disc; }
textarea { width: 100%; margin-top: 16px; padding: 9px 11px; border: 1px solid var(--ui-text-dimmed); border-radius: 4px; background: var(--ui-bg); color: var(--ui-text-highlighted); }
.send { margin-top: 8px; padding: 7px 14px; border-radius: 5px; background: var(--ui-text-highlighted); color: var(--ui-bg); font-weight: 600; }
.send:disabled { opacity: .45; cursor: not-allowed; }
kbd { margin-left: 8px; font: 500 12px var(--font-mono); opacity: .65; }
.sofar { margin-top: 16px; }
.sofar div { display: grid; grid-template-columns: minmax(90px, 38%) 1fr auto; gap: 12px; padding: 7px 0; border-bottom: 1px solid var(--ui-border); font-size: 14px; }
.sofar dt { color: var(--ui-text-muted); }
.sofar dd { color: var(--ui-text-highlighted); overflow-wrap: anywhere; }
.sofar button { align-self: start; font-size: 13px; color: var(--ui-text-muted); text-decoration: underline; }
:is(button, textarea):focus-visible { outline: 3px solid var(--ui-info); outline-offset: 2px; }
</style>
