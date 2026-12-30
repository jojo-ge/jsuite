// A build's contract, from the page's side: its page read from the server and
// read again whenever something in the store moves, and the operator's acts on
// it. Every answer is on the server before the page shows it, so a reload or
// another device goes on where it was. The rules are ~/utils/contractPage.ts.
import type { Project } from '~/utils/tracker'
import type { ContractAct, ContractView } from '~/utils/contractPage'

export function useContract(project: () => Project) {
  const toast = useToast()
  const { refresh } = useTracker()
  const { revision } = useLiveStatus()
  const view = ref<ContractView | null>(null)
  const busy = ref('')
  const url = () => `/api/projects/${project().id}/contract`

  // A read that was asked for before a later one, or before an act, must not undo it.
  let turn = 0
  async function load() {
    const mine = ++turn
    const next = await $fetch<ContractView>(url()).catch(() => null)
    if (next && mine === turn) view.value = next
  }
  onMounted(load)
  watch([revision, () => project().id], load)

  async function run(what: string, title: string, call: () => Promise<unknown>): Promise<boolean> {
    if (busy.value) return false
    busy.value = what
    try {
      await call()
      return true
    } catch (err: any) {
      toast.add({ title, description: String(err?.data?.statusMessage ?? err?.message ?? err), icon: 'i-lucide-triangle-alert', color: 'error' })
      return false
    } finally {
      busy.value = ''
    }
  }
  const take = async (call: Promise<ContractView>) => {
    const next = await call
    turn++
    view.value = next
  }

  return {
    view,
    busy,
    act: (decision: string, act: ContractAct) => run('act', 'That could not be saved', () => take($fetch<ContractView>(`${url()}/act`, { method: 'POST', body: { decision, ...act } }))),
    prepare: () => run('prepare', 'The agent could not be sent', () => take($fetch<ContractView>(`${url()}/prepare`, { method: 'POST' }))),
    cancel: () => run('cancel', 'The agent could not be stopped', () => take($fetch<ContractView>(url(), { method: 'DELETE' }))),
    /** Closing its approval tickets is the approval: what waits for the contract starts. */
    approve: () => run('approve', 'The contract could not be approved', async () => {
      for (const key of view.value?.facts.approvals ?? []) await $fetch(`/api/tickets/${key}`, { method: 'PATCH', body: { status: 'done' } })
      await Promise.all([refresh(), load()])
    }),
    /** Have a changed answer written, when no run is on that takes it. */
    write: () => run('write', 'The change could not be started', async () => {
      await $fetch(`/api/projects/${project().id}/auto`, { method: 'POST', body: { enabled: true, once: true, tickets: view.value?.changes ?? [] } })
      await refresh()
    }),
  }
}
