<script setup lang="ts">
// An environment's actions as buttons: the first few in the open, the rest —
// and everything that destroys something — behind a menu. What the buttons
// are is the codebase's to say (its fleet state lists only the actions valid
// right now); this only lays them out and reports the one pressed.
import type { FleetAction } from '~/utils/fleet'

const props = withDefaults(defineProps<{ actions: FleetAction[]; disabled?: boolean; busy?: string | null; open?: number; size?: 'xs' | 'sm' }>(), {
  disabled: false,
  busy: null,
  open: 3,
  size: 'xs',
})
const emit = defineEmits<{ run: [action: FleetAction] }>()

const shown = computed(() => props.actions.filter((a) => !a.danger).slice(0, props.open))
const menu = computed(() => {
  const rest = props.actions.filter((a) => !shown.value.includes(a))
  const item = (a: FleetAction) => ({
    label: a.label,
    disabled: props.disabled,
    ...(a.danger ? { color: 'error' as const, icon: 'i-lucide-trash-2' } : {}),
    onSelect: () => emit('run', a),
  })
  return [rest.filter((a) => !a.danger).map(item), rest.filter((a) => a.danger).map(item)].filter((group) => group.length)
})
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5">
    <UButton
      v-for="a in shown"
      :key="a.id"
      :size="size"
      color="neutral"
      variant="soft"
      :disabled="disabled"
      :loading="busy === a.id"
      @click="emit('run', a)"
    >
      {{ a.label }}
    </UButton>
    <UDropdownMenu v-if="menu.length" :items="menu" :content="{ align: 'end' }">
      <UButton :size="size" color="neutral" variant="ghost" icon="i-lucide-ellipsis" aria-label="More actions" />
    </UDropdownMenu>
  </div>
</template>
