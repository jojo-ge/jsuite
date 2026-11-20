// The selected codebase's fleet — its local dev environments, live.
//
// `useFleet()` holds one EventSource on GET /api/fleet/watch for as long as
// the calling page is mounted: the server reads the codebase's state every few
// seconds for all open pages at once and pushes only when something changed,
// so nothing here polls. Actions are POSTs; what they change arrives back
// over the same stream.
//
// `useFleetSetup()` is the hand-off that writes a codebase's fleet record —
// AI, not mechanics, like the worktree kickoff: jTicket resolves the
// 'fleet:setup' prompt and hands it to herdr.
import type { Codebase } from '~/composables/useCodebase'
import type { FleetJob, FleetParamValues, FleetSnapshot } from '~/utils/fleet'

export function useFleet() {
  const toast = useToast()
  const { selectedPath } = useCodebase()
  const snapshot = ref<FleetSnapshot | null>(null)
  const live = ref<'connecting' | 'live' | 'offline'>('connecting')
  const busy = ref<string | null>(null)

  let es: EventSource | null = null
  function close() {
    es?.close()
    es = null
  }
  function connect() {
    close()
    snapshot.value = null
    live.value = 'connecting'
    const repo = selectedPath.value
    if (!repo || !import.meta.client) return
    es = new EventSource(`/api/fleet/watch?repo=${encodeURIComponent(repo)}`)
    es.onmessage = (e) => {
      const data = JSON.parse(e.data)
      if (data?.ping) return
      // A message for a codebase the page has since left is not this page's.
      if (data?.repo !== selectedPath.value) return
      snapshot.value = data as FleetSnapshot
      live.value = 'live'
    }
    es.onerror = () => {
      live.value = es?.readyState === EventSource.CLOSED ? 'offline' : 'connecting'
    }
  }
  onMounted(connect)
  onUnmounted(close)
  watch(selectedPath, connect)

  async function refresh() {
    if (!selectedPath.value) return
    snapshot.value = await $fetch<FleetSnapshot>('/api/fleet', { query: { repo: selectedPath.value, fresh: 1 } })
  }

  const errorText = (err: any) => err?.data?.statusMessage || err?.statusMessage || err?.message || 'Request failed'

  async function runAction(env: string, action: string, params: FleetParamValues = {}): Promise<FleetJob | null> {
    if (!selectedPath.value) return null
    busy.value = `${env}\n${action}`
    try {
      const res = await $fetch<{ job: FleetJob }>('/api/fleet/run', { method: 'POST', query: { repo: selectedPath.value }, body: { env, action, params } })
      // The stream brings the running job; this only covers a stream that is reconnecting.
      refresh().catch(() => {})
      return res.job
    } catch (err) {
      toast.add({ title: 'Could not run that', description: errorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
      return null
    } finally {
      busy.value = null
    }
  }

  async function stopJob(env: string) {
    if (!selectedPath.value) return
    try {
      await $fetch('/api/fleet/run', { method: 'DELETE', query: { repo: selectedPath.value, env } })
      await refresh().catch(() => {})
    } catch (err) {
      toast.add({ title: 'Could not stop it', description: errorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
    }
  }

  return { snapshot, live, busy, refresh, runAction, stopJob }
}

export function useFleetSetup() {
  const toast = useToast()
  const { refresh: refreshHerdr } = useHerdr()
  const { fleetSetupPrompt } = usePrompts()
  const { refreshCodebases, label } = useCodebase()

  const settingUp = useState<string | null>('jticket-fleet-setup', () => null)
  async function runSetup(codebase: Codebase) {
    settingUp.value = codebase.path
    try {
      const res = await $fetch<{ agent: string; workspace: string }>('/api/fleet/setup', {
        method: 'POST',
        query: { repo: codebase.path },
        body: { prompt: fleetSetupPrompt(codebase) },
      })
      toast.add({
        title: 'Fleet setup running in herdr',
        description: `Agent ${res.agent} in "${res.workspace}" › fleet setup — it asks you before it adds anything to the repo.`,
        icon: 'i-lucide-terminal',
        color: 'success',
      })
      refreshHerdr()
    } catch (err: any) {
      toast.add({ title: 'Could not start the fleet setup', description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
    } finally {
      settingUp.value = null
    }
  }

  async function copySetup(codebase: Codebase) {
    const text = fleetSetupPrompt(codebase)
    try {
      await navigator.clipboard.writeText(text)
      toast.add({ title: 'Fleet setup prompt copied', icon: 'i-lucide-clipboard-check', color: 'success' })
    } catch {
      toast.add({ title: 'Could not copy', description: text, icon: 'i-lucide-clipboard-x', color: 'warning' })
    }
  }

  async function clearRecord(codebase: Codebase) {
    if (!window.confirm(`Drop ${label(codebase)}'s fleet record? The Fleet page falls back to what jTicket can see by itself — worktrees and containers, no actions.`)) return
    await $fetch('/api/fleet/record', { method: 'DELETE', query: { repo: codebase.path } })
    await refreshCodebases()
  }

  return { settingUp, runSetup, copySetup, clearRecord }
}
