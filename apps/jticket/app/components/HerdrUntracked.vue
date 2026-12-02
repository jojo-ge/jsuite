<script setup lang="ts">
// Claude sessions in herdr that jTicket neither dispatched nor tracked
// (DOC-92) — in the selected codebase, grouped by herdr workspace. Nothing is
// adopted by itself: Make project turns a workspace's sessions into a new
// project (POST /api/herdr/track), Ignore stops offering one, Go to brings
// its pane to the front. The herdr plugin's track popup does the same from
// inside herdr.
import type { HerdrUntrackedPane } from '~/composables/useHerdr'
import { projectTypeLabel } from '~/utils/projectType'

const { herdr, refresh } = useHerdr()
const { selectedPath } = useCodebase()
const toast = useToast()

const inCodebase = (cwd: string) => {
  const root = (selectedPath.value ?? '').replace(/\/+$/, '')
  return !!root && (cwd === root || cwd.startsWith(root + '/'))
}

/** Untracked panes in this codebase, one group per herdr workspace. */
const groups = computed(() => {
  const by = new Map<string, { key: string; session: string; label: string; panes: HerdrUntrackedPane[] }>()
  for (const u of herdr.value?.untracked ?? []) {
    if (!inCodebase(u.cwd)) continue
    const key = `${u.session}/${u.workspaceId}`
    const g = by.get(key) ?? { key, session: u.session, label: u.workspaceLabel || u.workspaceId, panes: [] }
    g.panes.push(u)
    by.set(key, g)
  }
  return [...by.values()]
})

const MODES = ['standard', 'plan', 'research', 'predeploy'].map((id) => ({ label: projectTypeLabel(id), value: id }))
const making = ref<string | null>(null)
const form = reactive({ title: '', mode: 'standard' })
const busy = ref('')

function startMaking(g: { key: string; label: string; panes: HerdrUntrackedPane[] }) {
  making.value = g.key
  const t = g.panes[0]?.title ?? ''
  form.title = (t && !/^[\w.-]+@[\w.-]+:/.test(t) ? t : '') || g.label
  form.mode = 'standard'
}

async function track(u: HerdrUntrackedPane, body: Record<string, unknown>, what: string) {
  busy.value = `${u.session}/${u.paneId}`
  try {
    const r = await $fetch<{ message: string }>('/api/herdr/track', { method: 'POST', body: { session: u.session, pane: u.paneId, ...body } })
    toast.add({ title: what, description: r.message, color: 'success' })
    making.value = null
    await refresh()
  } catch (err: any) {
    toast.add({ title: `Could not ${what.toLowerCase()}`, description: err?.data?.statusMessage ?? err?.message, color: 'error' })
  } finally {
    busy.value = ''
  }
}

async function goTo(u: HerdrUntrackedPane) {
  try {
    await $fetch('/api/herdr/focus', { method: 'POST', body: { session: u.session, agent: u.paneId, workspace: u.workspaceId } })
  } catch (err: any) {
    toast.add({ title: 'Could not focus it', description: err?.data?.statusMessage ?? err?.message, color: 'error' })
  }
}

const dot = (status: string) => (status === 'blocked' ? 'bg-warning' : status === 'working' ? 'bg-info' : 'bg-success')
</script>

<template>
  <section v-if="groups.length" class="mt-8">
    <div class="mb-2 flex items-baseline gap-2">
      <h2 class="text-sm font-semibold">In herdr, not in jTicket</h2>
      <span class="text-xs text-muted">claude sessions you started by hand in this codebase — track them to count them here</span>
    </div>
    <div class="flex flex-col gap-2">
      <div v-for="g in groups" :key="g.key" class="rounded-lg border border-default p-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-app-window" class="size-4 text-muted" />
          <span class="font-medium">{{ g.label }}</span>
          <span class="text-xs text-muted">herdr · {{ g.session }}</span>
          <div class="ml-auto flex gap-1">
            <UButton size="xs" variant="soft" icon="i-lucide-folder-plus" @click="startMaking(g)">Make project</UButton>
          </div>
        </div>
        <ul class="mt-2 flex flex-col gap-1">
          <li v-for="u in g.panes" :key="u.paneId" class="flex items-center gap-2 text-sm">
            <span class="inline-flex size-2 rounded-full" :class="dot(u.status)" />
            <span class="truncate">{{ u.title || u.paneId }}</span>
            <span class="text-xs text-muted">{{ u.status === 'blocked' ? 'asking you' : u.status }}</span>
            <span v-if="!u.sessionId" class="text-xs text-dimmed">no session id</span>
            <div class="ml-auto flex gap-1">
              <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-arrow-up-right" @click="goTo(u)">Go to</UButton>
              <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-eye-off" :loading="busy === `${u.session}/${u.paneId}`" @click="track(u, { as: 'ignore' }, 'Ignored')">Ignore</UButton>
            </div>
          </li>
        </ul>
        <div v-if="making === g.key" class="mt-3 flex flex-wrap items-center gap-2 border-t border-default pt-3">
          <UInput v-model="form.title" size="sm" class="min-w-64 flex-1" placeholder="Project title" />
          <USelect v-model="form.mode" :items="MODES" size="sm" class="w-36" />
          <UButton
            size="sm"
            :disabled="!form.title.trim()"
            :loading="!!busy"
            @click="track(g.panes[0]!, { as: 'project', title: form.title, mode: form.mode, repo: selectedPath, scope: 'workspace' }, 'Tracked')"
          >
            Track {{ g.panes.length }} session{{ g.panes.length === 1 ? '' : 's' }} as a project
          </UButton>
          <UButton size="sm" variant="ghost" color="neutral" @click="making = null">Cancel</UButton>
        </div>
      </div>
    </div>
  </section>
</template>
