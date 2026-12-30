<script setup lang="ts">
// The one thing a decision asks for now, with one filled button. Which thing
// that is: contractStep (~/utils/contractPage.ts). Number keys choose, Enter
// presses the filled button; neither while you type.
import { bigGaps, clashOn, contractStep, nextDecision, openGap, pickOf, answerOf, smallGaps, type ContractAct, type ContractPageState } from '~/utils/contractPage'

const props = defineProps<{ page: ContractPageState; id: string; projectId: string; busy: boolean; problem: string }>()
const emit = defineEmits<{ act: [act: ContractAct]; go: [id: string]; retry: [] }>()

const d = computed(() => props.page.decisions.find((x) => x.id === props.id)!)
const a = computed(() => answerOf(props.page, props.id))
const step = computed(() => contractStep(props.page, props.id))
const pick = computed(() => pickOf(props.page, props.id))
const gap = computed(() => openGap(props.page, props.id))
/** Their own words for it came back with something to agree to. */
const readGap = computed(() => (gap.value ? a.value.gaps[gap.value.id] : undefined))
// An answer, a question or an objection: the box takes each, and the agent tells which.
const asks = computed(() => words.value.trim().endsWith('?'))
const pending = computed(() => a.value.ask)
const leaveSaid = computed(() => props.page.talk.findLast((t) => t.reply === a.value.leave)?.you)
const big = computed(() => bigGaps(props.page, props.id))
const clash = computed(() => clashOn(props.page, props.id))
const next = computed(() => nextDecision(props.page, props.id))
const titleOf = (id: string) => props.page.decisions.find((x) => x.id === id)?.title ?? id

// What you typed and haven't sent stays in this browser.
const draftKey = computed(() => `jticket-contract-draft:${props.projectId}:${props.id}`)
const words = ref('')
const listed = ref(false)
const other = ref(false)
const own = ref<string | null>(null)
const small = ref<Record<string, string>>({})
const card = ref<HTMLElement | null>(null)
const ownInput = ref<HTMLInputElement | null>(null)

const draw = () => { words.value = localStorage.getItem(draftKey.value) ?? a.value.text }
onMounted(draw)
// Sent: no longer a draft. Back at the box: empty when it was a question, their words when it was an answer.
watch(() => pending.value?.id, (id) => { if (id && pending.value!.text === words.value.trim()) localStorage.removeItem(draftKey.value) })
watch(step, (now, was) => { if (now === 'answer' && was === 'reading') draw() })
watch(words, (v) => (v.trim() && v !== a.value.text ? localStorage.setItem(draftKey.value, v) : localStorage.removeItem(draftKey.value)))
watch([step, () => gap.value?.id], () => {
  listed.value = false
  other.value = false
  own.value = null
  small.value = Object.fromEntries(smallGaps(props.page, props.id).map((g) => [g.id, a.value.gaps[g.id]?.value ?? g.value]))
  nextTick(() => card.value?.scrollIntoView({ block: 'nearest' }))
}, { immediate: import.meta.client })

const act = (x: ContractAct) => { if (!props.busy) emit('act', x) }
const say = () => { if (words.value.trim()) act({ do: 'say', text: words.value.trim() }) }
const setGap = (value: string) => act({ do: 'gap', gap: gap.value!.id, value })
const writeOwn = async () => { own.value = ''; await nextTick(); ownInput.value?.focus() }
const others = computed(() => (other.value ? d.value.picks.filter((p) => p.id !== a.value.pick) : d.value.picks))

function onKey(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || el?.closest('input,textarea,select,button,summary,a,[role=dialog],[role=tab],[role=menu]')) return
  const button = e.key === 'Enter'
    ? card.value?.querySelector<HTMLButtonElement>('[data-main]')
    : /^[1-9]$/.test(e.key) ? card.value?.querySelectorAll<HTMLButtonElement>('[data-pick]')[Number(e.key) - 1] : null
  if (!button || button.disabled) return
  e.preventDefault()
  button.click()
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))

// Their words are out with the agent for longer than a moment: offer the ready answers meanwhile.
const slow = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
watch(step, (s) => {
  clearTimeout(timer)
  slow.value = false
  if (s === 'reading' && import.meta.client) timer = setTimeout(() => (slow.value = true), 10_000)
}, { immediate: true })
onUnmounted(() => clearTimeout(timer))
</script>

<template>
  <section ref="card" class="now" :class="step" aria-live="polite" data-testid="contract-card" :data-step="step">
    <ContractTalk v-if="step !== 'reading' && step !== 'leave'" :page="page" :id="id" @go="emit('go', $event)" />

    <template v-if="step === 'answer'">
      <h2><label for="contract-answer">What do you want to happen?</label></h2>
      <textarea id="contract-answer" v-model="words" rows="2" maxlength="2000" placeholder="Half a sentence is enough. You can also ask something, or say that the question is wrong." @keydown.meta.enter="say" @keydown.ctrl.enter="say" />
      <button type="button" class="main" data-main :disabled="busy || !words.trim()" @click="say">{{ asks ? 'Ask' : 'Check my answer' }} <kbd>⌘ Enter</kbd></button>
      <p class="side">
        <button type="button" :aria-expanded="listed" @click="listed = !listed">{{ listed ? 'Hide the suggestions' : 'Show me suggestions' }}</button>
        <button type="button" @click="act({ do: 'choose' })">You choose for me</button>
      </p>
    </template>

    <template v-else-if="step === 'reading' && pending">
      <template v-if="problem">
        <h2>Nobody has read what you typed</h2>
        <p>{{ problem }}</p>
        <button type="button" class="main" data-main :disabled="busy" @click="emit('retry')">Send another agent</button>
      </template>
      <template v-else>
        <h2 class="busy"><i />{{ pending.about === 'answer' && !pending.text.endsWith('?') ? 'Reading your answer' : pending.about === 'gap' ? 'Checking what you typed' : 'Looking into it' }}</h2>
        <p class="say">“{{ pending.text }}”</p>
        <p v-if="slow">This takes a moment. You can go to another decision and come back.</p>
      </template>
      <p class="side">
        <template v-if="pending.about === 'answer'">
          <button v-if="slow || problem" type="button" :aria-expanded="listed" @click="listed = !listed">{{ listed ? 'Hide the answers' : 'Choose from the ready answers' }}</button>
          <button type="button" @click="act({ do: 'edit' })">Change my words</button>
        </template>
        <button v-else type="button" @click="act({ do: 'unsay' })">Never mind</button>
      </p>
    </template>

    <template v-else-if="step === 'leave'">
      <p v-if="leaveSaid" class="eyebrow">You said: “{{ leaveSaid }}”</p>
      <h2>Leave this question out?</h2>
      <p class="say">{{ a.leave }}</p>
      <button type="button" class="main" data-main :disabled="busy" @click="act({ do: 'leave' })">Yes, leave it out <kbd>Enter</kbd></button>
      <p class="side"><button type="button" @click="act({ do: 'stay' })">No, keep the question</button></p>
    </template>

    <template v-else-if="step === 'closest'">
      <h2>Which one is closest to what you mean?</h2>
      <p>{{ a.unsure }}</p>
    </template>

    <template v-else-if="step === 'check' && !other && pick">
      <h2>{{ a.byAgent ? 'I chose this. Is it what you want?' : 'Is this what you mean?' }}</h2>
      <p class="say">{{ pick.say }}</p>
      <dl>
        <dt>For {{ d.who }}</dt><dd>{{ pick.ending }}</dd>
        <template v-if="pick.catch"><dt class="catch">The catch</dt><dd>{{ pick.catch }}</dd></template>
        <template v-if="pick.conflict"><dt class="catch">You decided</dt><dd>{{ pick.conflict.text }} <span class="src">{{ pick.conflict.source }}</span></dd></template>
      </dl>
      <button type="button" class="main" data-main :disabled="busy" @click="act({ do: 'accept' })">
        {{ pick.conflict ? 'Yes, and change what I decided' : pick.catch ? 'Yes, and I accept the catch' : 'Yes, that is it' }} <kbd>Enter</kbd>
      </button>
      <p class="side">
        <button type="button" @click="other = true">No, show me the other endings</button>
        <button type="button" @click="act({ do: 'edit' })">Change my words</button>
      </p>
    </template>
    <h2 v-else-if="step === 'check'">How should it end for {{ d.who }}?</h2>

    <template v-else-if="step === 'clash' && clash">
      <h2>Two of your answers don't fit together</h2>
      <p>{{ clash.text }}</p>
      <button type="button" class="pick" data-pick :disabled="busy" @click="act({ do: 'edit' })"><kbd>1</kbd><b>Change this answer</b></button>
      <button v-for="(k, i) in Object.keys(clash.when).filter((k) => k !== id)" :key="k" type="button" class="pick" data-pick @click="emit('go', k)"><kbd>{{ i + 2 }}</kbd><b>Go to “{{ titleOf(k) }}”</b></button>
      <button type="button" class="pick" data-pick :disabled="busy" @click="act({ do: 'keepClash', clash: clash.id })"><kbd>{{ Object.keys(clash.when).length + 1 }}</kbd><b>Keep both, I accept it</b></button>
    </template>

    <template v-else-if="step === 'gap' && gap && readGap?.said">
      <p class="eyebrow">{{ gap.question }}</p>
      <h2>Is this what you mean?</h2>
      <p class="say">{{ readGap.value }}</p>
      <dl>
        <dt>You typed</dt><dd>{{ readGap.said }}</dd>
        <template v-if="readGap.catch"><dt class="catch">The catch</dt><dd>{{ readGap.catch }}</dd></template>
      </dl>
      <button type="button" class="main" data-main :disabled="busy" @click="act({ do: 'acceptGap', gap: gap.id })">{{ readGap.catch ? 'Yes, and I accept the catch' : 'Yes, that is it' }} <kbd>Enter</kbd></button>
      <p class="side"><button type="button" @click="act({ do: 'reopenGap', gap: gap.id })">No, let me choose again</button></p>
    </template>

    <template v-else-if="step === 'gap' && gap">
      <p class="eyebrow">{{ big.length > 1 ? `Gap ${big.indexOf(gap) + 1} of ${big.length}` : 'One gap to fill' }}</p>
      <h2>{{ gap.question }}</h2>
      <p v-if="gap.why">{{ gap.why }}</p>
      <button v-for="(v, i) in [gap.value, ...gap.alternatives]" :key="gap.id + v" type="button" class="pick" data-pick :disabled="busy" @click="setGap(v)"><kbd>{{ i + 1 }}</kbd><b>{{ v }}</b><small v-if="!i">My suggestion</small></button>
      <p v-if="own === null" class="side"><button type="button" @click="writeOwn">Something else</button></p>
      <form v-else @submit.prevent="own.trim() && setGap(own.trim())">
        <input ref="ownInput" v-model="own" aria-label="Your own choice">
        <button class="main" :disabled="busy || !own.trim()">Check it</button>
      </form>
    </template>

    <template v-else-if="step === 'ready' && pick">
      <h2>Ready to settle</h2>
      <p class="say">{{ pick.say }}</p>
      <template v-if="smallGaps(page, id).length">
        <p class="filled">I filled in {{ smallGaps(page, id).length === 1 ? 'one small thing. Change it' : `${smallGaps(page, id).length} small things. Change them` }} if you want.</p>
        <label v-for="g in smallGaps(page, id)" :key="g.id" class="tiny">{{ g.question }}<input v-model="small[g.id]"></label>
      </template>
      <button type="button" class="main" data-main :disabled="busy" @click="act({ do: 'settle', small })">
        {{ next === id ? 'Settle the last decision' : 'Settle, and go to the next decision' }} <kbd>Enter</kbd>
      </button>
    </template>

    <template v-else-if="step === 'settled' && pick">
      <h2>✓ Settled</h2>
      <p class="say">{{ pick.say }}</p>
      <button v-if="next" type="button" class="main" data-main @click="emit('go', next)">Go to the next decision <kbd>Enter</kbd></button>
      <button v-else type="button" class="main" data-main @click="emit('go', 'result')">See the contract <kbd>Enter</kbd></button>
      <p class="side"><button type="button" :aria-expanded="other" @click="other = !other">{{ other ? 'Keep my answer' : 'Change my answer' }}</button></p>
    </template>

    <!-- The answers as a list: asked for, or the only way on -->
    <template v-if="step === 'closest' || ((step === 'check' || step === 'settled') && other) || ((step === 'answer' || (step === 'reading' && pending?.about === 'answer')) && listed)">
      <button v-for="(p, i) in others" :key="p.id" type="button" class="pick" data-pick :disabled="busy" @click="act({ do: 'pick', pick: p.id })"><kbd>{{ i + 1 }}</kbd><b>{{ p.name }}</b><span>{{ p.ending }}</span></button>
      <p v-if="step !== 'answer' && step !== 'reading'" class="side">
        <button v-if="step === 'check'" type="button" @click="other = false">Back</button>
        <button type="button" @click="act({ do: 'edit' })">{{ step === 'closest' ? 'Change my words' : 'None of these: change my words' }}</button>
      </p>
    </template>
  </section>
</template>

<style scoped>
.now { margin-top: 28px; padding: 18px 20px 20px; border: 2px solid var(--ui-text-highlighted); border-radius: 6px; background: var(--ui-bg); box-shadow: 0 6px 24px #0000001a; font-size: 16px; line-height: 1.5; color: var(--ui-text-toned); }
.now.clash { border-color: var(--ui-warning); }
.now.settled { border-color: var(--ui-success); box-shadow: none; }
h2 { margin-bottom: 8px; font-size: 19px; line-height: 1.3; font-weight: 600; color: var(--ui-text-highlighted); text-wrap: balance; }
.say { font-size: 17px; color: var(--ui-text-highlighted); }
.eyebrow { font-size: 13px; color: var(--ui-text-muted); }
.filled { margin-top: 12px; }
dl { display: grid; grid-template-columns: 96px 1fr; gap: 8px 12px; margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--ui-border); }
dt { font-size: 14px; font-weight: 600; line-height: 24px; }
.catch { color: var(--jt-mark); }
.src { padding: 0 4px; border: 1px solid var(--ui-border-accented); border-radius: 3px; font-size: 12px; color: var(--ui-text-muted); }
textarea, input { width: 100%; padding: 9px 11px; border: 1px solid var(--ui-text-dimmed); border-radius: 4px; background: var(--ui-bg); color: var(--ui-text-highlighted); font-size: 16px; }
textarea { font-size: 17px; resize: vertical; }
form { margin-top: 12px; }
.tiny { display: block; margin-top: 10px; font-size: 14px; }
.tiny input { margin-top: 3px; }
button { cursor: pointer; }
button:disabled { opacity: .45; cursor: not-allowed; }
:is(button, input, textarea):focus-visible { outline: 3px solid var(--ui-info); outline-offset: 2px; }
.main { display: flex; justify-content: center; align-items: center; gap: 12px; width: 100%; margin-top: 16px; padding: 13px 16px; border-radius: 5px; background: var(--ui-text-highlighted); color: var(--ui-bg); font-size: 16px; font-weight: 600; }
.main:hover:not(:disabled) { opacity: .88; }
kbd { padding: 0 6px; border: 1px solid; border-radius: 4px; font: 500 12px/1.6 var(--font-mono); opacity: .65; }
.pick { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 0 12px; width: 100%; margin-top: 10px; padding: 12px 14px; border: 1.5px solid var(--ui-text-dimmed); border-radius: 5px; text-align: left; color: var(--ui-text-highlighted); }
.pick:hover:not(:disabled) { border-color: var(--ui-text-highlighted); background: var(--ui-bg-elevated); }
.pick b { font-weight: 600; }
.pick span { grid-column: 2 / -1; font-size: 14px; color: var(--ui-text-toned); }
.pick small { font-size: 13px; color: var(--ui-text-muted); }
.side { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 18px; margin-top: 12px; }
.side button { padding: 4px; font-size: 14px; text-decoration: underline; text-underline-offset: 3px; }
.side button:hover { color: var(--ui-text-highlighted); }
.busy { display: flex; align-items: center; gap: 10px; }
.busy i { width: 16px; height: 16px; border: 2px solid var(--ui-border-accented); border-top-color: var(--ui-text-highlighted); border-radius: 50%; animation: turn .8s linear infinite; }
@keyframes turn { to { rotate: 1turn; } }
@media (prefers-reduced-motion: reduce) { .busy i { animation-duration: 4s; } }
</style>
