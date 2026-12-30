<script setup lang="ts">
// The contract so far: the code the answers write, what the agent chose
// without asking, and the tickets that wait — then, once agents have written
// it, the real code, and Approve.
import type { Project } from '~/utils/tracker'
import { agentChoices, contractFiles, contractTickets, type ContractView } from '~/utils/contractPage'

const props = defineProps<{ view: ContractView; project: Project; busy: string }>()
const emit = defineEmits<{ go: [id: string]; approve: []; write: []; bringBack: [id: string] }>()

const page = computed(() => props.view.page)
const phase = computed(() => props.view.phase)
const real = computed(() => props.view.facts.started && !!props.view.branch)
const files = computed(() => (page.value ? contractFiles(page.value) : []))
const chosen = computed(() => (page.value ? agentChoices(page.value) : []))
const tickets = computed(() => (page.value ? contractTickets(page.value) : []))
const ticketOf = (key: string) => props.view.tickets.find((t) => t.key === key)
const titleOf = (id: string) => page.value?.decisions.find((d) => d.id === id)?.title ?? id
const left = computed(() => (props.view.summary ? props.view.summary.total - props.view.summary.settled : 0))
const laneNames = computed(() => props.view.lanes.map((l) => l.title).join(' and '))
const runs = computed(() => !!props.project.auto?.enabled)
const pending = computed(() => props.view.changes.length > 0)
</script>

<template>
  <article class="space-y-10" data-testid="contract-result">
    <header class="max-w-[680px] space-y-4 text-[17px] leading-relaxed text-toned">
      <h1 class="text-3xl font-bold tracking-tight text-highlighted text-balance">{{ phase === 'approve' ? 'Read the contract, then approve it' : phase === 'approved' ? 'The contract is approved' : 'The contract so far' }}</h1>
      <p v-if="phase === 'deciding' || phase === 'problem'">{{ left ? `${left === view.summary!.total ? `${left} decisions to make` : `${left} of ${view.summary!.total} decisions left`}. What they change is dashed below.` : 'Every decision is settled.' }}</p>
      <p v-else-if="pending">You changed an answer. {{ runs ? 'An agent changes the code now, and then you approve it again.' : `The code still has to follow (${view.changes.join(', ')}).` }}</p>
      <p v-else-if="phase === 'writing'">Every decision is settled. {{ view.facts.started ? 'Agents are writing the code now.' : runs ? 'The run writes the code next.' : 'Nothing is running: start the build, or its graph, and agents write the code from your answers.' }} You are told when there is something to approve.</p>
      <p v-else-if="phase === 'approve'">The code is written. {{ laneNames ? `When you approve it, work starts on ${laneNames}.` : 'When you approve it, the work that waits for it starts.' }} Is something wrong? Change the answer on the left, and the code follows.</p>
      <p v-else-if="phase === 'approved'">{{ laneNames ? `${laneNames} can start from it.` : 'What waits for it can start.' }} You can still change an answer: the code follows, and you approve it again.</p>

      <UButton v-if="pending && !runs" size="xl" block icon="i-lucide-play" :loading="busy === 'write'" data-testid="contract-write" @click="emit('write')">Have an agent change the code</UButton>
      <UButton v-else-if="phase === 'approve' && view.facts.approvals.length" size="xl" block icon="i-lucide-check" :loading="busy === 'approve'" data-testid="contract-approve" @click="emit('approve')">Approve the contract</UButton>
      <UButton v-else-if="phase === 'deciding' && left" size="xl" block trailing-icon="i-lucide-arrow-right" @click="emit('go', '')">Go to the next decision</UButton>
    </header>

    <section v-if="chosen.length" class="max-w-[680px]">
      <h2 class="mb-2 text-lg font-semibold text-highlighted">What the agent chose without you</h2>
      <ul class="divide-y divide-default border-y border-default">
        <li v-for="(c, i) in chosen" :key="i" class="py-2.5 text-[15px]">
          <p class="text-muted">{{ c.question }}</p>
          <p class="flex items-baseline gap-3"><span class="font-medium text-highlighted">{{ c.value }}</span><button type="button" class="ml-auto shrink-0 cursor-pointer text-sm text-muted underline underline-offset-3 hover:text-highlighted" @click="emit('go', c.decision)">{{ c.title }}</button></p>
        </li>
      </ul>
    </section>

    <section v-if="page?.leftOut.length" class="max-w-[680px]" data-testid="contract-left-out">
      <h2 class="mb-2 text-lg font-semibold text-highlighted">Questions you left out</h2>
      <ul class="divide-y divide-default border-y border-default">
        <li v-for="x in page.leftOut" :key="x.decision.id" class="py-2.5 text-[15px]">
          <p class="flex items-baseline gap-3"><span class="font-medium text-highlighted">{{ x.decision.question }}</span><button type="button" class="ml-auto shrink-0 cursor-pointer text-sm text-muted underline underline-offset-3 hover:text-highlighted" @click="emit('bringBack', x.decision.id)">Ask it after all</button></p>
          <p class="text-muted">{{ x.why }}</p>
        </li>
      </ul>
    </section>

    <section v-if="tickets.length && !view.facts.written" class="max-w-[680px]">
      <h2 class="mb-2 text-lg font-semibold text-highlighted">Who builds it</h2>
      <ul class="divide-y divide-default border-y border-default text-[15px]">
        <li v-for="t in tickets" :key="t.key" class="flex items-baseline gap-3 py-2.5">
          <span class="shrink-0 font-mono text-xs text-muted">{{ t.key }}</span>
          <span class="min-w-0 flex-1">{{ ticketOf(t.key)?.title }}</span>
          <span class="shrink-0 text-sm text-muted">{{ t.waits.length > 1 ? `waits for ${t.waits.length} decisions` : t.waits.length ? `waits for “${titleOf(t.waits[0]!)}”` : 'has its answers' }}</span>
        </li>
      </ul>
    </section>

    <section v-if="real">
      <h2 class="mb-3 text-lg font-semibold text-highlighted">The code</h2>
      <ProjectDiff :project="project" />
    </section>
    <section v-else-if="files.length" class="max-w-[860px]">
      <h2 class="mb-1 text-lg font-semibold text-highlighted">What your answers write</h2>
      <p class="mb-4 text-sm text-muted">The shape of it. Agents write the real code from your answers.</p>
      <div v-for="f in files" :key="f.file" class="mb-5">
        <p class="font-mono text-[13px] font-semibold text-highlighted break-all">{{ f.file }}</p>
        <template v-for="(p, i) in f.parts" :key="i">
          <pre v-if="p.text" class="mt-1 whitespace-pre-wrap break-words border-l-2 border-default pl-3 font-mono text-[13px] leading-relaxed">{{ p.text }}</pre>
          <button v-else type="button" class="mt-1 block w-full cursor-pointer border-l-2 border-dashed border-accented pl-3 text-left text-sm text-muted hover:text-highlighted" @click="emit('go', p.decision)">Still open: {{ p.title }}</button>
        </template>
      </div>
    </section>
  </article>
</template>
