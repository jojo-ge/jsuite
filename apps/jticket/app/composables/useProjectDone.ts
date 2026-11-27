// The project page's Done mark and retro, as actions: the header's Mark done
// button, the ⋯ menu's Reopen and the Retro tab all go through here, so each
// toasts and refreshes the same way. The rules are ~/utils/projectDone.ts;
// the server half is server/utils/projectRetro.ts.
import type { Project } from '~/composables/useTracker'
import type { OpenAtDone } from '~/utils/projectDone'

interface DoneResult {
  project: Project
  already: boolean
  retro: { started: boolean; why: string; agent: string; paneId: string }
  /** The tickets the project was closed over — what the confirmation warned about. */
  open: OpenAtDone[]
}

export function useProjectDone() {
  const { refresh } = useTracker()
  const toast = useToast()
  // Which action is in flight, across every caller on the page.
  const busy = useState<'' | 'done' | 'reopen' | 'retro' | 'cancel'>('project-done-busy', () => '')

  const fail = (title: string, err: any) =>
    toast.add({ title, description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error', icon: 'i-lucide-triangle-alert' })

  /** Mark done, launching the retro unless told not to. True when the mark landed. */
  async function markDone(project: Project, opts: { retro: boolean }): Promise<DoneResult | null> {
    busy.value = 'done'
    try {
      const res = await $fetch<DoneResult>(`/api/projects/${project.id}/done`, { method: 'POST', body: { retro: opts.retro } })
      if (res.retro.started) {
        toast.add({ title: `${project.key} marked done`, description: 'The retro is reading its sessions in herdr — findings land on the Retro tab.', icon: 'i-lucide-circle-check-big', color: 'success' })
      } else if (opts.retro) {
        toast.add({ title: `${project.key} marked done — the retro did not start`, description: res.retro.why, icon: 'i-lucide-triangle-alert', color: 'warning' })
      } else {
        toast.add({ title: `${project.key} marked done`, icon: 'i-lucide-circle-check-big', color: 'success' })
      }
      return res
    } catch (err) {
      fail(`Could not mark ${project.key} done`, err)
      return null
    } finally {
      busy.value = ''
      await refresh()
    }
  }

  async function reopen(project: Project) {
    busy.value = 'reopen'
    try {
      await $fetch(`/api/projects/${project.id}/done`, { method: 'DELETE' })
      toast.add({ title: `${project.key} reopened`, icon: 'i-lucide-rotate-ccw' })
    } catch (err) {
      fail(`Could not reopen ${project.key}`, err)
    } finally {
      busy.value = ''
      await refresh()
    }
  }

  async function runRetro(project: Project) {
    busy.value = 'retro'
    try {
      await $fetch(`/api/projects/${project.id}/retro`, { method: 'POST', body: {} })
      toast.add({ title: 'Retro', description: `A session is reading ${project.key}'s sessions in herdr — its findings land here when it reports back.`, icon: 'i-lucide-history' })
    } catch (err) {
      fail('Retro', err)
    } finally {
      busy.value = ''
      await refresh()
    }
  }

  async function cancelRetro(project: Project) {
    busy.value = 'cancel'
    try {
      await $fetch(`/api/projects/${project.id}/retro`, { method: 'DELETE' })
    } catch (err) {
      fail('Retro', err)
    } finally {
      busy.value = ''
      await refresh()
    }
  }

  return { busy, markDone, reopen, runRetro, cancelRetro }
}
