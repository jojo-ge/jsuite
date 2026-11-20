<script setup lang="ts">
// A project's variables as editable rows — name and value, both free text
// (~/utils/projectVars.ts). jTicket gives a variable no meaning; the codebase's
// worktree guide does. So the only help offered here is spelling: the names
// and values this codebase's other projects already use.
import type { ProjectVarRow } from '~/utils/projectVars'

const rows = defineModel<ProjectVarRow[]>({ required: true })
const props = defineProps<{
  /** Names (and the values seen) on the codebase's other projects. */
  known?: Array<{ key: string; values: string[] }>
  /** Why the rows can't be saved as they stand. */
  problems?: string[]
}>()

const used = computed(() => new Set(rows.value.map((r) => r.key.trim()).filter(Boolean)))
const unusedKnown = computed(() => (props.known ?? []).filter((k) => !used.value.has(k.key)))
function valuesFor(row: ProjectVarRow): string[] {
  return (props.known ?? []).find((k) => k.key === row.key.trim())?.values.filter((v) => v !== row.value.trim()) ?? []
}

function add(key = '') {
  rows.value = [...rows.value, { key, value: '' }]
}
function remove(index: number) {
  rows.value = rows.value.filter((_, i) => i !== index)
}
</script>

<template>
  <div class="space-y-2">
    <div v-for="(row, i) in rows" :key="i" class="space-y-1">
      <div class="flex items-center gap-2">
        <UInput v-model="row.key" placeholder="name, e.g. slot_environment" class="w-56 font-mono text-sm" :aria-label="`Variable ${i + 1} name`" />
        <span class="text-muted">=</span>
        <UInput v-model="row.value" placeholder="value" class="flex-1 font-mono text-sm" :aria-label="`Variable ${i + 1} value`" />
        <UButton icon="i-lucide-x" size="xs" color="neutral" variant="ghost" :aria-label="`Remove variable ${row.key || i + 1}`" @click="remove(i)" />
      </div>
      <div v-if="valuesFor(row).length" class="flex flex-wrap items-center gap-1.5 pl-1">
        <span class="text-xs text-muted">Used here</span>
        <button
          v-for="v in valuesFor(row)"
          :key="v"
          type="button"
          class="rounded-full border border-default bg-elevated/40 px-2 py-0.5 font-mono text-xs hover:bg-elevated"
          @click="row.value = v"
        >
          {{ v }}
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <UButton icon="i-lucide-plus" size="xs" color="neutral" variant="soft" @click="add()">Add variable</UButton>
      <template v-if="unusedKnown.length">
        <span class="ml-1 text-xs text-muted">In this codebase</span>
        <button
          v-for="k in unusedKnown"
          :key="k.key"
          type="button"
          class="rounded-full border border-default bg-elevated/40 px-2 py-0.5 font-mono text-xs hover:bg-elevated"
          @click="add(k.key)"
        >
          {{ k.key }}
        </button>
      </template>
    </div>

    <p v-for="problem in problems ?? []" :key="problem" class="flex items-center gap-1.5 text-xs text-error">
      <UIcon name="i-lucide-triangle-alert" class="size-3.5 shrink-0" />
      {{ problem }}
    </p>
  </div>
</template>
