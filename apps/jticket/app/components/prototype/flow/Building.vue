<script setup lang="ts">
// PROTOTYPE. The build, and the one thing it may ask: a change to the contract.
const { s, decide } = useFlowProto()
const STAGES = [{ id: 'gaps', label: 'Fill the gaps' }, { id: 'review', label: 'Review against the contract' }, { id: 'gate', label: 'Full test gate' }, { id: 'shipped', label: 'Pull request open' }] as const
const at = computed(() => (s.phase === 'asking' ? 0 : STAGES.findIndex((x) => x.id === s.phase)))
</script>

<template>
  <div class="text-sm">
    <ol class="flex flex-wrap gap-x-6 gap-y-2">
      <li v-for="(x, i) in STAGES" :key="x.id" class="flex items-center gap-2" :class="i > at && 'text-dimmed'"><UIcon :name="i < at || s.phase === 'shipped' ? 'i-lucide-circle-check-big' : i === at ? (s.phase === 'asking' ? 'i-lucide-hand' : 'i-lucide-loader-circle') : 'i-lucide-circle'" class="size-4" :class="[i === at && s.phase !== 'shipped' && s.phase !== 'asking' && 'animate-spin', i === at && s.phase === 'asking' && 'text-warning']" />{{ x.label }}</li>
    </ol>
    <div v-if="s.phase === 'asking'" class="mt-5 rounded-md border border-warning bg-warning/5 p-4">
      <p class="font-semibold">The contract has no answer for this</p>
      <p class="mt-1 text-muted">Maya pauses on a train, and the reply is lost. Her phone sends the same pause again. By the contract she is refused with "already used", although she has the pause she asked for.</p>
      <p class="mt-3 font-medium">Proposed change: the same pause sent twice gets the same answer.</p>
      <div class="mt-3 flex flex-wrap gap-2"><UButton label="Change the contract" @click="decide('accepted')" /><UButton color="neutral" variant="outline" label="Keep it as it is" @click="decide('declined')" /></div>
    </div>
    <p v-else-if="s.phase === 'shipped'" class="mt-4">Every gap you picked is filled, {{ s.proposal === 'accepted' ? 'with one change to the contract that you approved' : 'and the contract is as you locked it' }}.</p>
    <p v-else class="mt-4 text-muted">Nothing needs you.</p>
  </div>
</template>
