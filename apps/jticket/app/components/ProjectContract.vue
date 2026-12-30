<script setup lang="ts">
// The Contract tab of a contract build: why the contract is needed, each
// decision, and the contract so far. An agent prepares it when a run gets
// there; the operator settles it here, never in a terminal. `at` in the
// address is where you are: `why`, a decision, or `result`.
import type { Project } from '~/utils/tracker'
import { contractStep, decisionMark, nextDecision, type ContractAct } from '~/utils/contractPage'

const props = defineProps<{ project: Project }>()
const { view, busy, act, prepare, cancel, approve, write } = useContract(() => props.project)
const { focus } = useHerdr()
const route = useRoute()
const router = useRouter()

const page = computed(() => view.value?.page ?? null)
const groups = computed(() => {
  const out: Array<{ name: string; decisions: NonNullable<typeof page.value>['decisions'] }> = []
  for (const d of page.value?.decisions ?? []) {
    const g = out.find((x) => x.name === d.group)
    if (g) g.decisions.push(d)
    else out.push({ name: d.group, decisions: [d] })
  }
  return out
})
const MARK = { open: { sign: '', say: 'Open' }, started: { sign: '◐', say: 'Started' }, clash: { sign: '!', say: 'Does not fit with another answer' }, settled: { sign: '✓', say: 'Settled' } } as const

const started = computed(() => !!page.value?.decisions.some((d) => decisionMark(page.value!, d.id) !== 'open'))
const done = computed(() => !!view.value?.summary?.settledAt)
const at = computed(() => {
  const asked = String(route.query.at ?? '')
  if (!page.value) return view.value?.facts.started ? 'result' : ''
  if (asked === 'why' || asked === 'result' || page.value.decisions.some((d) => d.id === asked)) return asked
  // Where it goes on: the reason first, then the next open decision, then the contract.
  return done.value || !page.value.decisions.length ? 'result' : started.value ? (nextDecision(page.value) ?? 'result') : 'why'
})
const work = ref<HTMLElement | null>(null)
async function go(to: string) {
  await router.replace({ query: { ...route.query, at: to || (page.value && nextDecision(page.value)) || 'result' } })
  work.value?.scrollIntoView({ block: 'start' })
}

async function onAct(x: ContractAct) {
  const id = at.value
  if (!(await act(id, x)) || !page.value) return
  if (x.do === 'leave') return go(nextDecision(page.value) ?? 'result')
  // One that clashes, or has words with the agent, stays: it has something left to say.
  if (x.do === 'settle' && contractStep(page.value, id) === 'settled') await go(nextDecision(page.value, id) ?? 'result')
}

async function bringBack(id: string) {
  if (await act(id, { do: 'bringBack' })) await go(id)
}

const session = computed(() => view.value?.summary?.session ?? null)
const problem = computed(() => view.value?.summary?.problem ?? '')
const settled = computed(() => view.value?.summary?.settled ?? 0)
const total = computed(() => view.value?.summary?.total ?? 0)
</script>

<template>
  <div v-if="!view" class="py-16 text-center text-sm text-muted">Loading the contract</div>

  <!-- Not prepared: who is on it, or how to send one -->
  <section v-else-if="!page && !view.facts.started" class="mx-auto max-w-xl space-y-4 py-12 text-center" data-testid="contract-empty" :data-phase="view.phase">
    <template v-if="view.phase === 'preparing'">
      <UIcon name="i-lucide-loader-circle" class="mx-auto size-8 animate-spin text-info" />
      <h1 class="text-2xl font-bold">An agent is preparing the decisions</h1>
      <p class="text-toned">It reads the plan, the tickets and the code. You don't have to wait here: you are told when it is ready for you.</p>
      <div class="flex justify-center gap-2">
        <UButton v-if="session" color="neutral" variant="ghost" size="sm" icon="i-lucide-square-terminal" @click="focus({ agent: session.agent }).catch(() => {})">Watch it work</UButton>
        <UButton color="neutral" variant="ghost" size="sm" icon="i-lucide-x" :loading="busy === 'cancel'" @click="cancel">Stop it</UButton>
      </div>
    </template>
    <template v-else>
      <h1 class="text-2xl font-bold">{{ problem ? 'The decisions are not ready' : 'What this contract settles is still open' }}</h1>
      <p v-if="problem" class="text-toned">{{ problem }}</p>
      <p v-else class="text-toned">When a run gets here, an agent prepares the decisions by itself. You can also have them prepared now. Then you walk through them on this page.</p>
      <UButton size="xl" icon="i-lucide-wand-sparkles" :disabled="!!view.blocked" :loading="busy === 'prepare'" data-testid="contract-prepare" @click="prepare">{{ problem ? 'Send another agent' : 'Prepare the decisions now' }}</UButton>
      <p v-if="view.blocked" class="text-sm text-muted">Not now: {{ view.blocked }}.</p>
    </template>
  </section>

  <div v-else class="contract">
    <nav v-if="page" aria-label="The contract">
      <button type="button" :class="{ on: at === 'why' }" :aria-current="at === 'why' || undefined" @click="go('why')"><b>Why this contract</b></button>
      <template v-for="g in groups" :key="g.name">
        <h3>{{ g.name }}</h3>
        <button v-for="d in g.decisions" :key="d.id" type="button" :class="{ on: at === d.id }" :aria-current="at === d.id || undefined" data-testid="contract-nav" @click="go(d.id)">
          <span class="dot" :class="decisionMark(page, d.id)" :title="MARK[decisionMark(page, d.id)].say">{{ MARK[decisionMark(page, d.id)].sign }}</span>
          <b>{{ d.title }}</b><span class="sr-only">, {{ MARK[decisionMark(page, d.id)].say }}</span>
        </button>
      </template>
      <h3>Result</h3>
      <button type="button" :class="{ on: at === 'result' }" :aria-current="at === 'result' || undefined" @click="go('result')"><b>The contract so far</b></button>
      <p v-if="total" class="count" data-testid="contract-count">{{ settled }} of {{ total }} settled</p>
    </nav>

    <div ref="work" class="work">
      <ContractReason v-if="page && at === 'why'" :why="page.why" :decisions="page.decisions.length" :started="started" :done="done" @go="go('')" />
      <ContractResult v-else-if="at === 'result' || !page" :view="view" :project="project" :busy="busy" @go="go" @approve="approve" @write="write" @bring-back="bringBack" />
      <ContractQuestion v-else :id="at" :key="at" :page="page" :project-id="project.id" :busy="!!busy" :problem="problem" @act="onAct" @go="go" @retry="prepare" />
    </div>
  </div>
</template>

<style scoped>
.contract { display: grid; grid-template-columns: minmax(0, 1fr); gap: 32px 48px; }
.work { min-width: 0; container: contract / inline-size; scroll-margin-top: 24px; padding-bottom: 80px; }
nav { display: flex; flex-direction: column; align-self: start; font-size: 15px; line-height: 1.4; }
@media (min-width: 1024px) {
  .contract { grid-template-columns: 230px minmax(0, 1fr); }
  nav { position: sticky; top: 24px; }
}
h3 { margin: 16px 8px 4px; font-size: 13px; font-weight: 600; color: var(--ui-text-muted); }
nav button { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 7px 8px; border-radius: 4px; text-align: left; cursor: pointer; }
nav button:is(:hover, .on) { background: var(--ui-bg-elevated); }
nav b { font-weight: 500; }
nav .on b { font-weight: 700; }
.dot { flex: none; width: 18px; height: 18px; margin-top: 1px; border: 1.5px solid var(--ui-text-dimmed); border-radius: 50%; font-size: 11px; line-height: 15px; text-align: center; font-weight: 700; }
.dot.started { border-color: var(--ui-text-highlighted); }
.dot.settled { border-color: var(--ui-success); background: var(--ui-success); color: var(--ui-bg); }
.dot.clash { border-color: var(--ui-warning); background: var(--ui-warning); color: var(--ui-bg); }
.count { margin: 16px 8px 0; font-size: 13px; color: var(--ui-text-muted); font-variant-numeric: tabular-nums; }
</style>
