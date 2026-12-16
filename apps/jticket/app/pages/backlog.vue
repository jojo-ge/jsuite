<script setup lang="ts">
// Backlog: what there is to do, written down before it has a project type.
// Each item is a title and an overview (a project of mode 'backlog'). Copy
// takes one to a chat outside jTicket; saying "promote this to a build
// project" there makes the real project and moves the item to Done, as it was
// first written. Nothing on this page starts a session. ~/utils/backlog.ts.
useHead({ title: 'Backlog' })

const { scopedProjects, selectedPath } = useCodebase()
const { add } = useBacklog()

const open = computed(() => openBacklog(scopedProjects.value))
const done = computed(() => doneBacklog(scopedProjects.value))
const showDone = ref(false)

const form = reactive({ title: '', description: '' })
const adding = ref(false)
async function submit() {
  if (!form.title.trim() || !selectedPath.value || adding.value) return
  adding.value = true
  if (await add({ ...form, repo: selectedPath.value })) Object.assign(form, { title: '', description: '' })
  adding.value = false
}
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="mb-6">
        <h1 class="text-2xl font-bold">Backlog</h1>
        <p class="max-w-2xl text-sm text-muted">
          Write down what needs doing and worry about the shape later. Copy an item into any chat to talk it through, then say
          “promote this to a build project” (or plan, or research) and it becomes one.
        </p>
      </div>

      <p v-if="!selectedPath" class="text-sm text-muted">Pick a codebase in the sidebar first.</p>

      <template v-else>
        <form
          class="mb-8 space-y-3 rounded-lg border border-default p-4"
          aria-label="Add to the backlog"
          @submit.prevent="submit"
          @keydown.meta.enter.prevent="submit"
          @keydown.ctrl.enter.prevent="submit"
        >
          <UInput v-model="form.title" placeholder="What needs doing?" aria-label="Title" class="w-full" />
          <UTextarea v-model="form.description" placeholder="Everything you know about it so far. Rough is fine." aria-label="Overview" :rows="4" autoresize class="w-full" />
          <div class="flex justify-end">
            <UButton type="submit" icon="i-lucide-plus" :loading="adding" :disabled="!form.title.trim()">Add to backlog</UButton>
          </div>
        </form>

        <div v-if="open.length" class="space-y-3">
          <BacklogItem v-for="item in open" :key="item.id" :item="item" />
        </div>
        <p v-else class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">
          Nothing in the backlog.
        </p>

        <section v-if="done.length" class="mt-8">
          <UButton
            :icon="showDone ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            variant="ghost"
            color="neutral"
            size="sm"
            :aria-expanded="showDone"
            @click="showDone = !showDone"
          >
            Done · {{ done.length }}
          </UButton>
          <span class="ml-2 text-xs text-dimmed">promoted, kept as first written</span>
          <div v-if="showDone" class="mt-2 space-y-3">
            <BacklogItem v-for="item in done" :key="item.id" :item="item" />
          </div>
        </section>
      </template>
    </UContainer>
  </div>
</template>
