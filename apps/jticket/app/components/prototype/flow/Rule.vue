<script setup lang="ts">
// PROTOTYPE. One rule: its value (the constant in rules.ts, both ways), its example, and whether the two agree.
import { P, RULES, type RuleId } from '~/composables/useFlowProto'
const props = defineProps<{ id: RuleId; large?: boolean }>()
const { s, ruleText, ruleValue, setRule, passes, open } = useFlowProto()
const r = computed(() => RULES.find((x) => x.id === props.id)!)
const ok = computed(() => passes(props.id))
const fixed = computed(() => !!s.done.lock)
</script>

<template>
  <div>
    <p class="text-xs text-muted">{{ r.title }}</p>
    <h3 class="font-semibold text-highlighted" :class="large ? 'mt-1 text-3xl leading-tight' : 'text-base'">{{ ruleText(id) }}</h3>
    <div v-if="!fixed" class="flex flex-wrap items-center gap-2" :class="large ? 'mt-5' : 'mt-2'">
      <template v-if="r.kind === 'number'">
        <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-minus" aria-label="Less" @click="setRule(id, Math.max(1, Number(ruleValue(id)) - 1))" />
        <span class="w-8 text-center font-mono text-lg tabular-nums">{{ ruleValue(id) }}</span>
        <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-plus" aria-label="More" @click="setRule(id, Number(ruleValue(id)) + 1)" />
      </template>
      <UButton v-else size="sm" color="neutral" variant="outline" icon="i-lucide-arrow-left-right" label="Switch the rule" @click="setRule(id, !ruleValue(id))" />
      <UButton size="sm" color="neutral" variant="ghost" icon="i-lucide-code" label="Show the line" @click="open(P.rules, r.line)" />
    </div>
    <div class="text-sm" :class="large ? 'mt-6 max-w-prose text-base' : 'mt-3'">
      <p class="text-muted">{{ r.example }}</p>
      <p class="mt-1 flex items-start gap-1.5" :class="ok ? 'text-success' : 'text-error'">
        <UIcon :name="ok ? 'i-lucide-circle-check' : 'i-lucide-circle-x'" class="mt-0.5 size-4 shrink-0" />
        <span>{{ r.expect }}<template v-if="!ok"> The rule no longer does this. Change the rule, or the example.</template></span>
      </p>
    </div>
    <UButton v-if="!fixed" :size="large ? 'lg' : 'sm'" :class="large ? 'mt-8' : 'mt-3'" :disabled="!ok" :variant="s.rules[id] ? 'soft' : 'solid'" :icon="s.rules[id] ? 'i-lucide-check' : undefined" :label="s.rules[id] ? 'Settled' : 'Settle this rule'" @click="s.rules[id] = !s.rules[id]" />
  </div>
</template>
