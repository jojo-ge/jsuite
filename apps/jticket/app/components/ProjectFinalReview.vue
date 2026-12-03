<script setup lang="ts">
// A build's final review, on its Overview tab (~/utils/finalReview.ts): the
// one review of its work whole — when it ran, the head it read, the verdict,
// the findings still open (each linked), and a warning when the branch has
// moved on since (reviewed at an older head). Read from
// GET /api/projects/:id/final-review; refreshed on every live change.
import { FINAL_VERDICT_LABEL, finalReviewChip, shortSha, staleSentence, type FinalReviewFact } from '~/utils/finalReview'
import type { Project } from '~/composables/useTracker'

const props = defineProps<{ project: Project }>()

const { revision } = useLiveStatus()
const { data, refresh } = await useAsyncData(
  `project-final-review-${props.project.id}`,
  () => $fetch<{ finalReview: FinalReviewFact | null }>(`/api/projects/${props.project.id}/final-review`).catch(() => ({ finalReview: null })),
  { watch: [() => props.project.id] },
)
watch(revision, () => refresh())

const fact = computed(() => data.value?.finalReview ?? null)
const last = computed(() => fact.value?.last ?? null)
const chip = computed(() => finalReviewChip(fact.value))
const stale = computed(() => (fact.value ? staleSentence(fact.value) : ''))
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const BADGE = { clean: 'success', fixed: 'success', 'findings-open': 'warning' } as const
</script>

<template>
  <div v-if="fact" class="max-w-3xl space-y-3">
    <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Final review</h2>
    <div v-if="fact.running" class="flex items-center gap-2 rounded-lg border border-default bg-elevated/30 px-4 py-3 text-sm">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-primary" />
      <span>The final review is running now — the whole branch against its base.</span>
    </div>
    <p v-if="!last && !fact.running" class="text-sm text-muted">None yet — when a run finishes the build, it reviews the whole branch against its base before it pushes, and the verdict is kept here.</p>
    <article v-if="last" class="space-y-2 rounded-lg border border-default px-4 py-3 text-sm">
      <div class="flex flex-wrap items-center gap-2">
        <UBadge :color="BADGE[last.verdict]" variant="subtle" size="sm">{{ FINAL_VERDICT_LABEL[last.verdict] }}</UBadge>
        <span class="text-xs text-muted">{{ when(last.endedAt) }}</span>
        <span v-if="last.head || last.tip" class="font-mono text-xs text-muted" :title="chip?.title">read {{ shortSha(last.head || last.tip) }}</span>
        <span class="ml-auto flex gap-2 text-xs">
          <NuxtLink v-if="last.archReviewKey" :to="`/reviews/${last.archReviewKey}`" class="text-muted hover:underline">architecture pass</NuxtLink>
          <NuxtLink v-if="last.reviewKey" :to="`/reviews/${last.reviewKey}`" class="text-muted hover:underline">review room</NuxtLink>
        </span>
      </div>
      <p v-if="last.verdict === 'clean'" class="text-muted">The reviewers agreed on no findings.</p>
      <p v-else-if="last.verdict === 'fixed'" class="text-muted">All {{ last.findings }} finding{{ last.findings === 1 ? '' : 's' }} it filed {{ last.findings === 1 ? 'is' : 'are' }} finished.</p>
      <p v-else>
        {{ last.openFindings.length }} of {{ last.findings }} finding{{ last.findings === 1 ? '' : 's' }} still open:
        <template v-for="(k, i) in last.openFindings" :key="k"><span v-if="i">, </span><NuxtLink :to="`/tickets/${k}`" class="font-mono text-xs text-primary hover:underline">{{ k }}</NuxtLink></template>
      </p>
      <p v-if="stale" class="flex items-center gap-1.5 text-warning">
        <UIcon name="i-lucide-triangle-alert" class="size-3.5 shrink-0" />
        <span>{{ stale }}</span>
      </p>
    </article>
  </div>
</template>
