<script setup lang="ts">
// A project's environment, on the project page: the fleet environment that
// holds its integration branch — how it stands, what was made inside it — as
// one line linking to the Fleet page. Read once after the page is up (the
// fleet is the codebase's to report, and that takes a moment), so it never
// holds the page back. Renders nothing for a project no environment holds.
import { FLEET_STATUS_META, fleetEnvOfProject, type FleetSnapshot } from '~/utils/fleet'
import type { Project } from '~/composables/useTracker'

const props = defineProps<{ project: Project }>()

const fleet = ref<FleetSnapshot | null>(null)
async function load() {
  const repo = props.project.repoPath
  if (!repo || !props.project.integrationBranch) return (fleet.value = null)
  fleet.value = await $fetch<FleetSnapshot>('/api/fleet', { query: { repo } }).catch(() => null)
}
onMounted(load)
watch(() => [props.project.id, props.project.integrationBranch], load)

const env = computed(() => (fleet.value ? fleetEnvOfProject(fleet.value.environments, props.project.key) : null))
const leftovers = computed(() => env.value?.children.filter((c) => c.flags.length).length ?? 0)
</script>

<template>
  <NuxtLink
    v-if="env"
    :to="{ path: '/fleet', query: { env: env.id } }"
    class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-default bg-elevated/30 px-3 py-2 text-xs text-muted hover:bg-elevated"
  >
    <UIcon name="i-lucide-server" class="size-4" />
    <span class="flex items-center gap-1.5 text-sm font-medium text-default">
      <span class="size-2 rounded-full" :class="FLEET_STATUS_META[env.status].dot" />{{ env.name }}
    </span>
    <span v-if="FLEET_STATUS_META[env.status].label">{{ FLEET_STATUS_META[env.status].label }}</span>
    <span v-if="env.summary">{{ env.summary }}</span>
    <span v-if="env.dirty" class="text-warning">{{ env.dirty }} uncommitted</span>
    <span v-if="env.children.length">{{ env.children.length }} worktree{{ env.children.length === 1 ? '' : 's' }} inside</span>
    <span v-if="leftovers" class="text-warning">{{ leftovers }} leftover{{ leftovers === 1 ? '' : 's' }}</span>
    <span class="ml-auto flex items-center gap-1 text-primary">Fleet <UIcon name="i-lucide-arrow-right" class="size-3.5" /></span>
  </NuxtLink>
</template>
