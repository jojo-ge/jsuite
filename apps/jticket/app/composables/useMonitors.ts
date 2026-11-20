// The selected codebase's monitors, and what the Monitors page, codebase
// settings and Today do with them: create one (a draft its setup session
// fills), dispatch setup or discovery, run one, some or all, cancel, delete.
//
// Every dispatch is AI, not mechanics: jTicket resolves the prompt on the
// server (the `monitor:*` kinds) and hands it to herdr. What a session writes
// back — a recipe, a run's report — lands in the store and arrives over the
// live stream: `refresh` on useLiveStatus().revision. See ~/utils/monitors.ts.
import type { MonitorRunSummary, MonitorView } from '~/utils/monitors'

type Loaded = { repo: string; monitors: MonitorView[] }

export function useMonitors() {
  const toast = useToast()
  const { selectedPath } = useCodebase()
  const { refresh: refreshHerdr } = useHerdr()
  const { refresh: refreshTracker } = useTracker()

  const loaded = useState<Loaded | null>('jticket-monitors', () => null)
  // The list is one codebase's: a switch shows nothing until its own answer is in.
  const monitors = computed(() => (loaded.value && loaded.value.repo === selectedPath.value ? loaded.value.monitors : []))
  const ready = computed(() => !!loaded.value && loaded.value.repo === selectedPath.value)

  async function refresh() {
    const repo = selectedPath.value
    if (!repo) return void (loaded.value = null)
    try {
      loaded.value = await $fetch<Loaded>('/api/monitors', { query: { repo } })
    } catch {
      // A failed refetch keeps what was on screen; the next revision tries again.
    }
  }

  /** What is in flight, as `<action>:<key>` — one button spins at a time. */
  const busy = useState<string>('jticket-monitors-busy', () => '')
  const fail = (title: string, err: unknown) =>
    toast.add({ title, description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })

  async function act<T>(tag: string, failTitle: string, fn: () => Promise<T>): Promise<T | null> {
    busy.value = tag
    try {
      return await fn()
    } catch (err) {
      fail(failTitle, err)
      return null
    } finally {
      busy.value = ''
      refresh()
    }
  }

  /** Dispatch a monitor's setup session — for a draft, or to bring a recipe up to date. */
  function setup(monitor: Pick<MonitorView, 'key' | 'name'>) {
    return act(`setup:${monitor.key}`, `Could not start ${monitor.key}'s setup`, async () => {
      const res = await $fetch<{ agent: string; workspace: string }>(`/api/monitors/${monitor.key}/setup`, { method: 'POST' })
      toast.add({
        title: `Setting up ${monitor.key} in herdr`,
        description: `Agent ${res.agent} in "${res.workspace}" › ${monitor.key} · setup — it will ask you what the repo can't tell it.`,
        icon: 'i-lucide-terminal',
        color: 'success',
      })
      refreshHerdr()
      return res
    })
  }

  /** Make a monitor from what it should watch; `dispatch` also starts its setup session. */
  function create(input: { purpose: string; name?: string }, dispatch: boolean) {
    return act('create', 'Could not create the monitor', async () => {
      const made = await $fetch<MonitorView>('/api/monitors', { method: 'POST', body: { repo: selectedPath.value, ...input } })
      if (!dispatch) toast.add({ title: `${made.key} created as a draft`, description: 'Set it up when herdr is running.', icon: 'i-lucide-radar', color: 'success' })
      return made
    }).then(async (made) => {
      if (made && dispatch) await setup(made)
      return made
    })
  }

  function cancelSetup(monitor: Pick<MonitorView, 'key'>) {
    return act(`setup:${monitor.key}`, `Could not cancel ${monitor.key}'s setup`, () => $fetch(`/api/monitors/${monitor.key}/setup`, { method: 'DELETE' }))
  }

  /** Dispatch the discovery session: it proposes monitors in its pane and sets up the ones picked. */
  function discover() {
    return act('discover', 'Could not start the discovery', async () => {
      const res = await $fetch<{ agent: string; workspace: string }>('/api/monitors/discover', { method: 'POST', body: { repo: selectedPath.value } })
      toast.add({
        title: 'Monitor discovery running in herdr',
        description: `Agent ${res.agent} in "${res.workspace}" › monitors · discover — it proposes monitors there and waits for your pick.`,
        icon: 'i-lucide-terminal',
        color: 'success',
      })
      refreshHerdr()
      return res
    })
  }

  async function startRun(monitor: Pick<MonitorView, 'key'>) {
    const res = await $fetch<{ project: { key: string }; agent: string }>(`/api/monitors/${monitor.key}/runs`, { method: 'POST' })
    return res
  }

  /** Run one monitor: a new monitor project is the run's record. */
  function run(monitor: Pick<MonitorView, 'key' | 'name'>) {
    return act(`run:${monitor.key}`, `Could not run ${monitor.key}`, async () => {
      const res = await startRun(monitor)
      toast.add({ title: `${monitor.key} is running`, description: `${res.project.key} is this run's record — its findings land there when the session reports.`, icon: 'i-lucide-radar', color: 'success' })
      refreshHerdr()
      refreshTracker().catch(() => {})
      return res
    })
  }

  /**
   * Run several monitors, one dispatch after another: the ones named by key
   * (Run selected), or left out every monitor that can run (Run all). Either
   * way only those that can run now — see monitorsToRun.
   */
  function runMany(keys: string[] = []) {
    const runnable = monitorsToRun(monitors.value, keys).monitors
    return act('run:many', 'Could not run those monitors', async () => {
      const started: string[] = []
      const failed: string[] = []
      for (const m of runnable) {
        try {
          await startRun(m)
          started.push(m.key)
        } catch (err) {
          failed.push(`${m.key}: ${herdrErrorText(err)}`)
        }
      }
      toast.add({
        title: started.length ? `${started.length} monitor${started.length === 1 ? '' : 's'} running` : 'No monitor started',
        description: failed.length ? failed.join(' · ') : started.join(', '),
        icon: 'i-lucide-radar',
        color: failed.length ? 'warning' : 'success',
      })
      refreshHerdr()
      refreshTracker().catch(() => {})
      return started
    })
  }

  function cancelRun(run: Pick<MonitorRunSummary, 'project'>) {
    return act(`cancel:${run.project}`, `Could not cancel ${run.project}`, async () => {
      const res = await $fetch(`/api/projects/${run.project}/monitor-run`, { method: 'DELETE' })
      refreshTracker().catch(() => {})
      return res
    })
  }

  /** Delete a monitor and every run of it — asked first. */
  async function remove(monitor: Pick<MonitorView, 'key' | 'name' | 'runCount'>) {
    const runs = monitor.runCount ? ` and its ${monitor.runCount} run${monitor.runCount === 1 ? '' : 's'} (their projects and finding tickets)` : ''
    if (!window.confirm(`Delete ${monitor.key} "${monitor.name}"${runs}? This cannot be undone.`)) return null
    return act(`delete:${monitor.key}`, `Could not delete ${monitor.key}`, async () => {
      const res = await $fetch(`/api/monitors/${monitor.key}`, { method: 'DELETE' })
      refreshTracker().catch(() => {})
      return res
    })
  }

  return { monitors, ready, refresh, busy, create, setup, cancelSetup, discover, run, runMany, cancelRun, remove }
}
