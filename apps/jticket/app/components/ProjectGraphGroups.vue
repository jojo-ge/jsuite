<script setup lang="ts" generic="P extends { id: string }">
// A section of a project list, nested by graph (groupByGraph in
// ~/utils/projectOrder.ts): a header per graph — its key and name, linking to
// its page, with how far along the whole graph is — and that graph's projects
// beneath it, indented; then the projects in no graph, on their own at the
// bottom. Each project's row is the `row` slot, so a section keeps its own
// row (and Up next its drag wrapper).
import { groupByGraph } from '~/utils/projectOrder'
import { graphSummary, graphUrl, type GraphView } from '~/utils/graphs'

const props = defineProps<{
  projects: P[]
  graphOf: (p: P) => GraphView | null
}>()
defineSlots<{ row(props: { project: P }): any }>()

const grouped = computed(() => groupByGraph(props.projects, props.graphOf))
const summaries = computed(() => new Map(grouped.value.groups.map((g) => [g.graph.id, graphSummary(g.graph)])))
</script>

<template>
  <div class="flex flex-col border-t border-default">
    <div v-for="group in grouped.groups" :key="group.graph.id" class="border-b border-default">
      <NuxtLink
        :to="graphUrl(group.graph.key)"
        class="group flex items-center gap-2 bg-elevated/40 px-2 py-1.5 text-sm hover:bg-elevated/70"
        :title="`Open ${group.graph.key} — every project in this graph and how work passes between them`"
      >
        <UIcon name="i-lucide-waypoints" class="size-4 shrink-0 text-muted group-hover:text-primary" />
        <span class="font-mono text-xs text-muted">{{ group.graph.key }}</span>
        <span class="truncate font-medium group-hover:text-primary">{{ group.graph.name }}</span>
        <span v-if="summaries.get(group.graph.id)?.chainLabel" class="hidden truncate text-xs text-dimmed md:inline">
          {{ summaries.get(group.graph.id)!.chainLabel }}
        </span>
        <span class="ml-auto shrink-0 text-xs text-muted">
          {{ summaries.get(group.graph.id)!.finished }}/{{ summaries.get(group.graph.id)!.total }} finished<template v-if="summaries.get(group.graph.id)!.proposed"> · {{ summaries.get(group.graph.id)!.proposed }} proposed</template>
        </span>
      </NuxtLink>
      <div class="ml-3 flex flex-col border-l-2 border-default">
        <div v-for="(project, i) in group.projects" :key="project.id" :class="i > 0 ? 'border-t border-default' : ''">
          <slot name="row" :project="project" />
        </div>
      </div>
    </div>

    <p v-if="grouped.groups.length && grouped.loose.length" class="px-2 pt-3 pb-1 text-xs font-medium text-dimmed">Not in a graph</p>
    <div :class="grouped.groups.length && grouped.loose.length ? 'border-t border-default' : ''">
      <div v-for="project in grouped.loose" :key="project.id" class="border-b border-default">
        <slot name="row" :project="project" />
      </div>
    </div>
  </div>
</template>
