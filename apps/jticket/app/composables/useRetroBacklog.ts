// The retro backlog (~/utils/retroBacklog.ts), as the Retros page (a
// codebase's: the findings it owns, and those its own retros reported for
// others) and a project's Retro tab (a project's:
// every codebase's, since its retro reports for others too) use it: load the
// findings, file one or several as one ticket, dismiss or restore one, give one another owner. Every change arrives
// over the live stream too — a retro reporting, a ticket finishing — so callers
// refetch on useLiveStatus().revision.
import { keyList, type RetroFindingStatus, type RetroFindingView } from '~/utils/retroBacklog'

export interface RetroBacklog {
  repo: string
  findings: RetroFindingView[]
  counts: Record<RetroFindingStatus, number>
  /** A codebase's only: what its own retros reported that another codebase owns, every status. */
  reportedForOthers?: RetroFindingView[]
}

export function useRetroBacklog(scope: MaybeRefOrGetter<{ repo: string } | { project: string } | null>) {
  const toast = useToast()
  const { refresh: refreshTracker } = useTracker()

  const loaded = ref<RetroBacklog | null>(null)
  const error = ref('')
  /** `<action>:<key>` of the one button spinning. */
  const busy = ref('')

  /** Counts the loads: one overtaken by a later (another codebase picked meanwhile) is dropped. */
  let latest = 0
  async function refresh() {
    const of = toValue(scope)
    const load = ++latest
    if (!of) return void (loaded.value = null)
    try {
      // Every status: the callers filter, and the counts need the whole list anyway.
      const res = await $fetch<RetroBacklog>('/api/retros', { query: { ...of, all: 1 } })
      if (load !== latest) return
      loaded.value = res
      error.value = ''
    } catch (err) {
      if (load === latest) error.value = herdrErrorText(err)
    }
  }

  /** The loaded finding a retro report's finding links (`finding.backlog.id`). */
  const byId = (id: string) => loaded.value?.findings.find((f) => f.id === id) ?? null

  /** File findings — one, or several of one owner — as one ticket. */
  async function fileTicket(findings: Pick<RetroFindingView, 'key'>[], body: { project: string; agency: 'afk' | 'hitl' }) {
    const keys = findings.map((f) => f.key)
    busy.value = `file:${keys.join(',')}`
    try {
      const res = await $fetch<{ ticket: { key: string; projectKey: string } }>('/api/retros/ticket', { method: 'POST', body: { ...body, findings: keys } })
      toast.add({ title: `${keyList(keys)} filed as ${res.ticket.key}`, description: `On ${res.ticket.projectKey} — finishing it marks ${keys.length === 1 ? 'the finding' : 'all of them'} fixed.`, icon: 'i-lucide-ticket-plus', color: 'success' })
      return res
    } catch (err) {
      toast.add({ title: `Could not file ${keyList(keys)}`, description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
      return null
    } finally {
      busy.value = ''
      await Promise.all([refresh(), refreshTracker()])
    }
  }

  async function setDismissed(finding: Pick<RetroFindingView, 'key'>, dismissed: boolean) {
    busy.value = `dismiss:${finding.key}`
    try {
      await $fetch(`/api/retros/${finding.key}`, { method: 'PATCH', body: { dismissed } })
    } catch (err) {
      toast.add({ title: `Could not ${dismissed ? 'dismiss' : 'restore'} ${finding.key}`, description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
    } finally {
      busy.value = ''
      await refresh()
    }
  }

  /** Make `owner` (a codebase's path) the one that must fix it. */
  async function setOwner(finding: Pick<RetroFindingView, 'key'>, owner: string) {
    busy.value = `owner:${finding.key}`
    try {
      await $fetch(`/api/retros/${finding.key}`, { method: 'PATCH', body: { owner } })
      toast.add({ title: `${finding.key} has a new owner`, description: `It is on the Retros page of ${owner} now.`, icon: 'i-lucide-folder-git-2', color: 'success' })
    } catch (err) {
      toast.add({ title: `Could not change the owner of ${finding.key}`, description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
    } finally {
      busy.value = ''
      await refresh()
    }
  }

  return { loaded, error, busy, refresh, byId, fileTicket, setDismissed, setOwner }
}
