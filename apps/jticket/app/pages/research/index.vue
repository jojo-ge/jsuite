<script setup lang="ts">
// Research: the codebase's research projects — each a set of research
// questions as tickets, answered with sources, ending in an outcome the
// operator chose up front (its outcome instruction). They live here, off the
// projects page, the home board and Today. See ~/utils/research.ts.
useHead({ title: 'Research' })

const { researchProjects, scopedTickets, selectedPath, current, label } = useCodebase()
const { openNewProject } = useTrackerModals()

const rows = computed(() => researchRows(researchProjects.value, scopedTickets.value, isFinished))
// The first line of the outcome instruction — the row's subtitle.
const outcomeLine = (p: { research?: { outcome: string } | null }) => researchOutcome(p).split('\n').find((l) => l.trim())?.trim() ?? ''
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-bold">Research</h1>
          <p class="max-w-2xl text-sm text-muted">
            Research projects: each ticket is a question answered with sources, and the project ends in the outcome its
            instruction asks for.
          </p>
        </div>
        <UButton v-if="selectedPath" icon="i-lucide-plus" size="sm" color="neutral" variant="soft" @click="openNewProject('research')">
          New research project
        </UButton>
      </div>

      <p v-if="!selectedPath" class="text-sm text-muted">Pick a codebase in the sidebar first.</p>

      <div v-else-if="!rows.length" class="flex flex-col items-center gap-3 rounded-lg border border-dashed border-default px-6 py-16 text-center">
        <UIcon name="i-lucide-telescope" class="size-10 text-muted" />
        <div class="max-w-xl">
          <p class="font-medium">No research projects in {{ label(current ?? { path: selectedPath }) }} yet</p>
          <p class="mt-1 text-sm text-muted">
            A research project holds a brief, the questions to answer as tickets, and an outcome instruction — what the
            research should end in, in your own words.
          </p>
        </div>
        <UButton icon="i-lucide-plus" @click="openNewProject('research')">New research project</UButton>
      </div>

      <ul v-else class="divide-y divide-default rounded-lg border border-default">
        <li v-for="row in rows" :key="row.project.id">
          <NuxtLink :to="`/projects/${row.project.key}`" class="flex items-start gap-4 px-4 py-3 hover:bg-elevated/50">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <span class="font-mono text-xs text-muted">{{ row.project.key }}</span>
                <span class="truncate font-medium">{{ row.project.title }}</span>
                <UBadge v-if="row.project.doneAt" color="success" variant="subtle" size="sm">Done</UBadge>
              </div>
              <p v-if="outcomeLine(row.project)" class="mt-0.5 truncate text-xs text-muted">
                <span class="font-medium">Outcome:</span> {{ outcomeLine(row.project) }}
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-3 text-xs text-muted" :aria-label="`${row.open} open, ${row.done} done of ${row.total} tickets`">
              <span><span class="font-medium text-default">{{ row.open }}</span> open</span>
              <span><span class="font-medium text-default">{{ row.done }}</span>/{{ row.total }} done</span>
            </div>
          </NuxtLink>
        </li>
      </ul>
    </UContainer>
  </div>
</template>
