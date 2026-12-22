<script setup lang="ts">
import type { UINote } from '../../../../utils/types'
import { formatInstant } from '../../../../utils/date'

/**
 * One note in the list: its title, the start of its body and when it last
 * changed, as a link to the note. Pure UI — it takes a `UINote` and where it
 * leads, and fetches nothing (ADR-0004).
 */
const props = defineProps<{
  note: UINote
  /** Where the card leads: the note's own page. */
  to: string
}>()

const updated = computed(() => formatInstant(props.note.updatedAt))
</script>

<template>
  <NuxtLink
    :to="props.to"
    class="block rounded-lg border border-gray-200 bg-white px-4 py-3 shadow-sm transition hover:border-gray-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
    data-testid="note-card"
  >
    <h2 class="truncate font-medium text-gray-900">
      {{ props.note.title }}
    </h2>
    <p
      v-if="props.note.body"
      class="mt-1 line-clamp-2 text-sm text-gray-600"
    >
      {{ props.note.body }}
    </p>
    <p class="mt-2 text-xs text-gray-500">
      Updated <time :datetime="props.note.updatedAt">{{ updated }}</time>
    </p>
  </NuxtLink>
</template>
