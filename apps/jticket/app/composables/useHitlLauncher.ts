// The human's side of a run that is waiting on them. An auto-mode run never
// dispatches a HITL ticket — it waits on one that holds AFK work (humanWait,
// ~/utils/autoLoop.ts; the rule is ~/utils/hitlHold.ts) — so
// the strip (<AutoLoopPanel>) and the Run setup tab both need to say so
// loudly and offer the way on: launch the ticket into a herdr tab of its own
// (POST …/auto/hitl — the run's own hand-off), go to the tab once it has one,
// or unpause a ticket that is only paused. Call it once per component and
// give each row to a <HitlLaunchButton>.
import type { MaybeRefOrGetter } from 'vue'
import type { Project, Ticket } from '~/composables/useTracker'
import type { HerdrTab } from '~/composables/useHerdr'
import { humanWait } from '~/utils/autoLoop'
import { holdTickets } from '~/utils/hitlHold'

export interface HitlWaitRow {
  ticket: Ticket
  /** Paused by hand and not HITL: the run dispatches it itself once unpaused. */
  pausedOnly: boolean
  /** Its own herdr tab ('PROJ-n · TICK-m'), when it has been launched and the tab is still open. */
  tab: HerdrTab | null
}

export function useHitlLauncher(project: MaybeRefOrGetter<Project>, tickets: MaybeRefOrGetter<Ticket[]>) {
  const toast = useToast()
  const { herdr, available: herdrUp, refresh: refreshHerdr, workspaceByLabel, focus } = useHerdr()
  // Known to be down — not merely unread yet (herdr's state is fetched on the client, after first paint).
  const herdrDown = computed(() => !!herdr.value && !herdr.value.available)
  const { refresh, togglePaused, tickets: allTickets } = useTracker()
  // '' | 'all' | a ticket key — shared, so the strip and the tab show one launch as busy.
  const launching = useState<string>('jticket-hitl-launching', () => '')

  const wait = computed(() => {
    const p = toValue(project)
    return humanWait(p.auto, holdTickets(p.mode, toValue(tickets), allTickets.value))
  })
  const rows = computed<HitlWaitRow[]>(() => {
    const p = toValue(project)
    const byKey = new Map(toValue(tickets).map((t) => [t.key, t]))
    const tabs = workspaceByLabel(p.title)?.tabs ?? []
    return (wait.value?.tickets ?? []).flatMap((k) => {
      const ticket = byKey.get(k)
      if (!ticket) return []
      return [{ ticket, pausedOnly: !waitsOnHuman(p.mode, ticket), tab: tabs.find((t) => t.label === `${p.key} · ${k}`) ?? null }]
    })
  })
  const rowOf = (key: string) => rows.value.find((r) => r.ticket.key === key) ?? null
  /** HITL tickets with no tab yet — what "Launch all" would start. */
  const unlaunched = computed(() => rows.value.filter((r) => !r.pausedOnly && !r.tab).map((r) => r.ticket.key))

  async function launch(keys: string[] = unlaunched.value) {
    if (!keys.length || launching.value) return
    const p = toValue(project)
    launching.value = keys.length === 1 ? keys[0]! : 'all'
    try {
      const res = await $fetch<{ launched: Array<{ ticket: string; agent: string }>; failed: Array<{ ticket: string; error: string }> }>(
        `/api/projects/${p.id}/auto/hitl`,
        { method: 'POST', body: { tickets: keys } },
      )
      const started = res.launched.map((l) => l.ticket)
      toast.add({
        title: `${started.join(', ')} running in herdr`,
        description: res.failed.length
          ? `Could not launch ${res.failed.map((f) => `${f.ticket} (${f.error})`).join(', ')}.`
          : `${started.length === 1 ? 'It has' : 'Each has'} a tab of its own — it will stop and ask you there. The run carries on when ${started.length === 1 ? 'the ticket is' : 'they are'} done.`,
        icon: res.failed.length ? 'i-lucide-triangle-alert' : 'i-lucide-terminal',
        color: res.failed.length ? 'warning' : 'success',
      })
    } catch (err: any) {
      toast.add({ title: `Could not launch ${keys.join(', ')}`, description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
    } finally {
      launching.value = ''
      refreshHerdr()
      await refresh()
    }
  }

  async function focusTab(tab: HerdrTab) {
    try {
      await focus({ tab: tab.tabId })
    } catch (err: any) {
      toast.add({ title: 'Could not focus herdr', description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
    }
  }

  return { wait, rows, rowOf, unlaunched, herdrUp, herdrDown, launching, launch, focusTab, unpause: (t: Ticket) => togglePaused(t) }
}
