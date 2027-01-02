<script setup lang="ts">
// PROTOTYPE. The contract's examples, always in sight: one goes red the moment a rule stops keeping it.
import { P, RULES } from '~/composables/useFlowProto'
const { passes, open } = useFlowProto()
</script>

<template>
  <div class="flex flex-wrap gap-x-4 gap-y-1 border-t border-default px-3 py-2 text-xs">
    <button v-for="r in RULES" :key="r.id" class="flex items-center gap-1.5 hover:underline" :class="passes(r.id) ? 'text-muted' : 'text-error'" @click="open(P.rules, r.line)"><UIcon :name="passes(r.id) ? 'i-lucide-circle-check' : 'i-lucide-circle-x'" class="size-3.5" :class="passes(r.id) && 'text-success'" />{{ r.test }}</button>
  </div>
</template>
