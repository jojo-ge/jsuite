<script setup lang="ts">
// One backlog item: its title and overview, Copy, and rewording it in place.
// A promoted one is a record — what was first written, and the project it
// became — with nothing left to edit. On the Backlog page and on the item's
// own page (/projects/KEY).
import type { Project } from '~/composables/useTracker'

const props = defineProps<{ item: Project }>()
const emit = defineEmits<{ deleted: [] }>()

const { projects } = useTracker()
const { reword, remove, copy } = useBacklog()
const { render } = useMarkdown()

const overview = computed(() => (props.item.description ? render(props.item.description) : ''))
// The project it became — null when that has been deleted since.
const became = computed(() => projects.value.find((p) => p.id === props.item.promotedTo?.projectId) ?? null)
const promotable = computed(() => !props.item.doneAt || !became.value)

const editing = ref(false)
const saving = ref(false)
const words = reactive({ title: '', description: '' })
function edit() {
  Object.assign(words, { title: props.item.title, description: props.item.description })
  editing.value = true
}
async function save() {
  if (!words.title.trim() || saving.value) return
  saving.value = true
  if (await reword(props.item, { ...words })) editing.value = false
  saving.value = false
}
async function onRemove() {
  if (await remove(props.item)) emit('deleted')
}
</script>

<template>
  <article class="rounded-lg border border-default bg-elevated/30 p-4">
    <form v-if="editing" class="space-y-3" @submit.prevent="save" @keydown.meta.enter.prevent="save" @keydown.ctrl.enter.prevent="save">
      <UInput v-model="words.title" aria-label="Title" class="w-full" autofocus />
      <UTextarea v-model="words.description" aria-label="Overview" :rows="6" autoresize class="w-full" />
      <div class="flex justify-end gap-2">
        <UButton color="neutral" variant="ghost" size="sm" @click="editing = false">Cancel</UButton>
        <UButton type="submit" size="sm" :loading="saving" :disabled="!words.title.trim()">Save</UButton>
      </div>
    </form>

    <template v-else>
      <div class="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div class="min-w-0 flex-1 basis-64">
          <div class="flex flex-wrap items-center gap-2 text-xs text-muted">
            <NuxtLink :to="`/projects/${item.key}`" class="font-mono hover:underline">{{ item.key }}</NuxtLink>
            <span>written {{ item.createdAt.slice(0, 10) }}</span>
          </div>
          <h3 class="mt-0.5 font-semibold text-balance">{{ item.title }}</h3>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UButton v-if="promotable" icon="i-lucide-clipboard" size="sm" variant="soft" @click="copy(item)">Copy</UButton>
          <UButton v-if="!item.doneAt" icon="i-lucide-pencil" size="sm" color="neutral" variant="ghost" :aria-label="`Edit ${item.key}`" @click="edit" />
          <UButton icon="i-lucide-trash-2" size="sm" color="error" variant="ghost" :aria-label="`Delete ${item.key}`" @click="onRemove" />
        </div>
      </div>

      <p v-if="item.promotedTo" class="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <UIcon name="i-lucide-arrow-up-right" class="size-4 shrink-0 text-success" />
        <span class="text-muted">Promoted {{ item.promotedTo.at.slice(0, 10) }} to</span>
        <template v-if="became">
          <UBadge color="neutral" variant="subtle" size="sm">{{ projectTypeLabel(became.mode) }}</UBadge>
          <NuxtLink :to="`/projects/${became.key}?tab=overview`" class="font-medium hover:underline">
            <span class="font-mono text-xs">{{ became.key }}</span> {{ became.title }}
          </NuxtLink>
        </template>
        <span v-else class="text-muted">{{ item.promotedTo.key }}, deleted since. It can be promoted again.</span>
      </p>

      <div v-if="overview" class="jx-prose mt-2 max-w-3xl text-sm" v-html="overview" />
      <p v-else class="mt-2 text-sm text-dimmed">No overview.</p>
    </template>
  </article>
</template>
