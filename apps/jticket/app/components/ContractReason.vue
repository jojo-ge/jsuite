<script setup lang="ts">
// Why this contract: the problem in real terms, read down the page, before the first decision.
import type { ContractWhy } from '~/utils/contractPage'

defineProps<{ why: ContractWhy; decisions: number; started: boolean; done: boolean }>()
const emit = defineEmits<{ go: [] }>()
</script>

<template>
  <article class="read" data-testid="contract-why">
    <h1>{{ why.title }}</h1>
    <p class="lead">{{ why.lead }}</p>

    <h2>The problem</h2>
    <p v-for="x in why.problem" :key="x.head"><b>{{ x.head }}.</b> {{ x.text }} <span v-if="x.source" class="src">{{ x.source }}</span></p>
    <p v-if="why.pull" class="pull">{{ why.pull }}</p>

    <template v-for="(x, i) in why.examples" :key="x.who">
      <h2>{{ i ? 'And for' : 'What it is like for' }} {{ x.who }}</h2>
      <p>{{ x.story }}</p>
      <p><b>Today.</b> {{ x.today }}</p>
      <p><b>After this.</b> {{ x.after }}</p>
    </template>

    <h2>Why it is settled first</h2>
    <p>{{ why.shared }}</p>
    <p v-for="x in why.risks" :key="x.head"><b>{{ x.head }}.</b> {{ x.text }} <span v-if="x.source" class="src">{{ x.source }}</span></p>
    <p v-if="why.not" class="not">{{ why.not }}</p>

    <UButton v-if="decisions" size="xl" block class="mt-8" trailing-icon="i-lucide-arrow-right" data-testid="contract-start" @click="emit('go')">
      {{ done ? 'See the contract' : started ? 'Go on where you were' : decisions === 1 ? 'Go to the decision' : `Start with the first of ${decisions} decisions` }}
    </UButton>
  </article>
</template>

<style scoped>
.read { max-width: 680px; font-size: 18px; line-height: 1.65; color: var(--ui-text-toned); }
h1 { font-size: 42px; line-height: 1.1; letter-spacing: -.025em; font-weight: 700; color: var(--ui-text-highlighted); text-wrap: balance; }
.lead { margin-top: 14px; font-size: 22px; line-height: 1.45; }
h2 { margin: 48px 0 12px; font-size: 26px; line-height: 1.2; letter-spacing: -.015em; font-weight: 700; color: var(--ui-text-highlighted); }
p { text-wrap: pretty; }
p + p { margin-top: 16px; }
b { font-weight: 600; color: var(--ui-text-highlighted); }
.pull { margin: 32px 0; font-size: 26px; line-height: 1.35; font-weight: 500; color: var(--jt-mark); text-wrap: balance; }
.not { margin-top: 24px; font-size: 16px; color: var(--ui-text-muted); }
.src { padding: 0 4px; border: 1px solid var(--ui-border-accented); border-radius: 3px; font-size: 12px; color: var(--ui-text-muted); }
</style>
