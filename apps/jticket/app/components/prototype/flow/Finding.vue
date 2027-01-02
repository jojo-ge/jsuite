<script setup lang="ts">
// PROTOTYPE. One weak spot of the architecture review, settled here: the code changes as it is picked.
import { FINDINGS } from '~/composables/useFlowProto'
const props = defineProps<{ id: string; large?: boolean }>()
const { s, settleFinding, open } = useFlowProto()
const f = computed(() => FINDINGS.find((x) => x.id === props.id)!)
</script>

<template>
  <div>
    <h3 class="font-semibold text-highlighted" :class="large ? 'text-3xl leading-tight' : 'text-base'">{{ f.title }}</h3>
    <p class="text-muted" :class="large ? 'mt-4 max-w-prose text-lg' : 'mt-1 text-sm'">{{ f.why }}</p>
    <UButton size="sm" color="neutral" variant="ghost" icon="i-lucide-code" label="Show the line" class="mt-2 -ml-2" @click="open(f.file, f.line)" />
    <div class="mt-2 grid gap-2">
      <button v-for="o in f.options" :key="o.id" :disabled="!!s.findings[id]" class="rounded-md border p-3 text-left text-sm disabled:cursor-default" :class="s.findings[id] === o.id ? 'border-primary bg-elevated' : s.findings[id] ? 'border-default opacity-50' : 'border-default hover:bg-elevated/50'" @click="settleFinding(id, o.id)">
        <span class="flex items-center gap-2 font-medium"><UIcon :name="s.findings[id] === o.id ? 'i-lucide-circle-check-big' : 'i-lucide-circle'" class="size-4 shrink-0" />{{ o.label }}<span v-if="o.rec" class="ml-auto shrink-0 text-xs font-normal text-muted">Recommended</span></span>
        <span class="mt-1 block pl-6 text-muted">{{ o.note }}</span>
      </button>
    </div>
  </div>
</template>
