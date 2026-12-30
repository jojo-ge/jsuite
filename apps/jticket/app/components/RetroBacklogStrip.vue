<script setup lang="ts">
// One retro backlog finding's standing, as a strip under the finding: its
// RF key and status, the codebase that must fix it when that isn't the one
// being looked at (`codebase`), linked to its place on that codebase's Retros
// page, each fix that did not hold (its ticket, when it finished), the projects whose retros reported it, the ticket that holds it, and
// File as ticket / Dismiss — with `movable`, Change owner too, but not while
// its ticket is open. Used by the Retros page and a project's Retro tab. See ~/utils/retroBacklog.ts.
import { RETRO_STATUS_META, type RetroFindingView } from '~/utils/retroBacklog'

const props = defineProps<{ finding: RetroFindingView; busy?: string; currentProject?: string; codebase?: string; movable?: boolean }>()
const emit = defineEmits<{ file: []; dismiss: [dismissed: boolean]; owner: [path: string] }>()

const meta = computed(() => RETRO_STATUS_META[props.finding.status])
const { codebases, label } = useCodebase()
/** The owner's row — none for a codebase jTicket has forgotten: it has no page to link. */
const ownerRow = computed(() => codebases.value.find((c) => c.path === props.finding.owner))
const owner = computed(() => (props.codebase && props.finding.owner !== props.codebase ? label(ownerRow.value ?? { path: props.finding.owner }) : ''))
/** The fixes it came back after, each ticket once, the latest first. */
const failedFixes = computed(() => [...new Map(props.finding.cameBack.map((c) => [c.ticketKey, c])).values()].reverse())
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const otherOwners = computed(() =>
  codebases.value.filter((c) => c.path !== props.finding.owner).map((c) => ({ label: label(c), icon: 'i-lucide-folder-git-2', onSelect: () => emit('owner', c.path) })),
)
</script>

<template>
  <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
    <UBadge :color="meta.color" variant="subtle" size="sm" :icon="meta.icon">{{ finding.key }} · {{ meta.label }}</UBadge>
    <UTooltip v-if="owner" :text="`The change goes in ${finding.owner}: it is on that codebase's Retros page`">
      <NuxtLink v-if="ownerRow" :to="{ path: '/retros', query: { repo: finding.owner, finding: finding.key } }">
        <UBadge color="neutral" variant="outline" size="sm" icon="i-lucide-folder-git-2" class="hover:bg-elevated">For {{ owner }} to fix</UBadge>
      </NuxtLink>
      <UBadge v-else color="neutral" variant="outline" size="sm" icon="i-lucide-folder-git-2">For {{ owner }} to fix</UBadge>
    </UTooltip>
    <template v-for="c in failedFixes" :key="c.ticketKey">
      <UTooltip :text="`Seen again in ${c.projectKey}, by a session that started ${day(c.sessionAt)}, after the fix`">
        <UBadge color="error" variant="subtle" size="sm" icon="i-lucide-rotate-ccw">Came back</UBadge>
      </UTooltip>
      <span class="text-muted">
        fixed by <NuxtLink :to="`/tickets/${c.ticketKey}`" class="font-mono hover:text-highlighted hover:underline">{{ c.ticketKey }}</NuxtLink> on {{ day(c.fixedAt) }} ·
      </span>
    </template>
    <span class="text-muted">Seen in {{ finding.projects }} project{{ finding.projects === 1 ? '' : 's' }}:</span>
    <template v-for="s in finding.sightings" :key="s.projectId">
      <span v-if="s.projectKey === currentProject" class="font-mono font-medium">{{ s.projectKey }}</span>
      <NuxtLink v-else :to="`/projects/${s.projectKey}?tab=retro`" class="font-mono text-muted hover:text-highlighted hover:underline">{{ s.projectKey }}</NuxtLink>
    </template>
    <template v-if="finding.ticketNow">
      <span class="text-muted">· ticket</span>
      <NuxtLink :to="`/tickets/${finding.ticketNow.key}`" class="font-mono hover:underline">{{ finding.ticketNow.key }}</NuxtLink>
      <span class="text-muted">on {{ finding.ticketNow.projectKey }} ({{ finding.ticketNow.status.replace('_', ' ') }})</span>
    </template>
    <span class="flex-1" />
    <UDropdownMenu v-if="movable && finding.status !== 'filed' && otherOwners.length" :items="otherOwners" :content="{ align: 'end' }">
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-folder-git-2" trailing-icon="i-lucide-chevron-down" :loading="busy === `owner:${finding.key}`" :disabled="!!busy">Change owner</UButton>
    </UDropdownMenu>
    <template v-if="finding.status === 'open'">
      <UButton size="xs" color="primary" variant="soft" icon="i-lucide-ticket-plus" :loading="busy === `file:${finding.key}`" :disabled="!!busy" @click="$emit('file')">File as ticket</UButton>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-archive-x" :loading="busy === `dismiss:${finding.key}`" :disabled="!!busy" @click="$emit('dismiss', true)">Dismiss</UButton>
    </template>
    <UButton
      v-else-if="finding.status === 'dismissed'"
      size="xs"
      color="neutral"
      variant="ghost"
      icon="i-lucide-undo-2"
      :loading="busy === `dismiss:${finding.key}`"
      :disabled="!!busy"
      @click="$emit('dismiss', false)"
    >Restore</UButton>
  </div>
</template>
