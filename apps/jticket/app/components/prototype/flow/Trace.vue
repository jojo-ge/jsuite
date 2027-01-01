<script setup lang="ts">
// PROTOTYPE. One action through the code, screen to storage. Selecting a stop opens its line.
import { TRACE } from '~/composables/useFlowProto'
const props = defineProps<{ across?: boolean }>()
const { s, open } = useFlowProto()
const at = computed(() => TRACE.findIndex((t) => t.file === s.open && t.line === s.reveal))
function go(i: number) {
  const t = TRACE[i]!
  s.traced[t.id] = true
  open(t.file, t.line)
}
defineExpose({ go })
</script>

<template>
  <ol :class="props.across ? 'flex items-stretch overflow-x-auto' : ''">
    <li v-for="(t, i) in TRACE" :key="t.id" :class="props.across ? 'flex min-w-48 flex-1 items-center' : 'relative pb-2'">
      <UIcon v-if="props.across && i" name="i-lucide-arrow-right" class="mx-1 size-4 shrink-0 text-dimmed" />
      <button class="w-full rounded-md border p-3 text-left text-sm" :class="[at === i ? 'border-primary bg-elevated' : 'border-default hover:bg-elevated/50', props.across && 'h-full min-w-0']" @click="go(i)">
        <span class="flex items-center gap-1.5 text-xs text-muted">{{ t.layer }}<UIcon v-if="s.traced[t.id]" name="i-lucide-check" class="size-3.5" /></span>
        <span class="block truncate font-mono text-[13px] font-medium">{{ t.label }}</span>
        <span class="mt-1 block text-muted">{{ t.does }}</span>
        <span v-if="at === i" class="mt-2 block border-t border-default pt-2"><b class="font-medium">Owns:</b> {{ t.own }}</span>
      </button>
    </li>
  </ol>
</template>
