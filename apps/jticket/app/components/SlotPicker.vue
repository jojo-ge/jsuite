<script setup lang="ts">
// Pick one of the codebase's slots: every slot as a line with its state and
// why, the ones that can be had first. A taken one may still be picked — the
// caption under it says what that means; a reserved one can't. `extras` are
// the choices that name no slot (Automatic, Don't use one), listed on top.
// The rules behind each state are ~/utils/fleetSlots.ts.
import type { SlotCandidate, SlotState } from '~/utils/fleetSlots'

const props = defineProps<{
  slots: SlotCandidate[]
  extras?: Array<{ value: string; label: string; hint?: string }>
  /** A slot that can't be picked here because it is the other pick. */
  except?: string
  label?: string
}>()
const model = defineModel<string>({ required: true })

const DOT: Record<SlotState, string> = { free: 'bg-success', idle: 'bg-success', held: 'bg-warning', reserved: 'bg-neutral-400 dark:bg-neutral-500' }
const WORD: Record<SlotState, string> = { free: 'available', idle: 'available', held: 'in use', reserved: 'reserved' }
const why = (s: SlotCandidate) => s.why.replace(/^(free|idle|reserved): /, '').replace(/^reserved$/, 'marked on the Fleet page')
/** What picking a taken slot does. */
const consequence = (s: SlotCandidate) =>
  s.dirty ? 'Nothing is switched over uncommitted changes: clear them first.'
  : s.block === 'run' || s.block === 'graph' ? 'It waits for that run to end, then starts by itself.'
  : s.block === 'claim' || s.block === 'branch' || s.block === 'sandboxes' ? 'It is switched away from that; the branch itself is kept.'
  : ''
const disabled = (s: SlotCandidate) => s.state === 'reserved' || (!!props.except && s.value === props.except)
</script>

<template>
  <div role="radiogroup" :aria-label="label ?? 'Slot'" class="divide-y divide-default overflow-hidden rounded-lg border border-default">
    <label v-for="e in extras ?? []" :key="e.value" class="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-sm" :class="model === e.value ? 'bg-primary/5' : 'hover:bg-elevated/50'">
      <input v-model="model" type="radio" :value="e.value" class="mt-1 accent-(--ui-primary)">
      <span class="min-w-0">
        <span class="font-medium">{{ e.label }}</span>
        <span v-if="e.hint" class="block text-xs text-muted">{{ e.hint }}</span>
      </span>
    </label>
    <label
      v-for="s in slots"
      :key="s.env"
      class="flex items-start gap-2.5 px-3 py-2 text-sm"
      :class="[disabled(s) ? 'cursor-not-allowed opacity-60' : 'cursor-pointer', model === s.value ? 'bg-primary/5' : disabled(s) ? '' : 'hover:bg-elevated/50']"
    >
      <input v-model="model" type="radio" :value="s.value" :disabled="disabled(s)" class="mt-1 accent-(--ui-primary)">
      <span class="min-w-0 flex-1">
        <span class="flex flex-wrap items-center gap-x-2">
          <span class="font-medium">{{ s.name }}</span>
          <span class="flex items-center gap-1 text-xs text-muted"><span class="size-1.5 rounded-full" :class="DOT[s.state]" />{{ WORD[s.state] }}</span>
        </span>
        <span class="block break-words text-xs text-muted">{{ why(s) }}</span>
        <span v-if="model === s.value && consequence(s)" class="block text-xs text-warning">{{ consequence(s) }}</span>
      </span>
    </label>
  </div>
</template>
