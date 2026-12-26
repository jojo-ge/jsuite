// A codebase's Gate health (~/utils/gateIssues.ts, ~/utils/gateFigures.ts),
// as the page reads it: the issue list first — GET /api/gate-health with
// `figures=0`, cheap, straight off the store — and the figures apart
// (GET /api/gate-health/figures, which reads every session's transcript), so
// the list never waits on them. File as ticket and dismiss/restore act on one
// issue. Every change lands in the store, so callers refetch the list on
// useLiveStatus().revision; the figures are read again on their own, less
// often.
import type { GateIssueStatus, GateIssueView, GatePass, LOAD_THRESHOLDS } from '~/utils/gateIssues'
import type { DERIVED_THRESHOLDS, GateStats, RecentGateRun } from '~/utils/gateFigures'

export interface GateHealthList {
  repo: string
  issues: GateIssueView[]
  counts: Record<GateIssueStatus, number> & { unsolved: number }
  lastPass: GatePass | null
  thresholds: { load: typeof LOAD_THRESHOLDS; derived: typeof DERIVED_THRESHOLDS }
}

export interface GateHealthFigures {
  repo: string
  days: number
  from: string
  to: string
  gates: GateStats[]
  runs: RecentGateRun[]
  sessions: { read: number; missing: number }
  sweeps: number
}

export function useGateHealth(repo: MaybeRefOrGetter<string | null | undefined>) {
  const toast = useToast()
  const { refresh: refreshTracker } = useTracker()

  const list = ref<GateHealthList | null>(null)
  const listError = ref('')
  const figures = ref<GateHealthFigures | null>(null)
  const figuresError = ref('')
  const figuresLoading = ref(false)
  /** `<action>:<key>` of the one button spinning. */
  const busy = ref('')

  async function refresh() {
    const path = toValue(repo)
    if (!path) return void (list.value = null)
    try {
      // Every status: the page filters, and the counts need the whole list anyway.
      list.value = await $fetch<GateHealthList>('/api/gate-health', { query: { repo: path, all: 1, figures: 0 } })
      listError.value = ''
    } catch (err) {
      listError.value = herdrErrorText(err)
    }
  }

  let asked = 0
  async function refreshFigures(days: number) {
    const path = toValue(repo)
    if (!path) return void (figures.value = null)
    const mine = ++asked
    figuresLoading.value = true
    try {
      const res = await $fetch<GateHealthFigures>('/api/gate-health/figures', { query: { repo: path, days } })
      // A later ask (another window, another codebase) wins.
      if (mine === asked) {
        figures.value = res
        figuresError.value = ''
      }
    } catch (err) {
      if (mine === asked) figuresError.value = herdrErrorText(err)
    } finally {
      if (mine === asked) figuresLoading.value = false
    }
  }

  async function fileTicket(issue: Pick<GateIssueView, 'key'>, body: { project: string; agency: 'afk' | 'hitl' }) {
    busy.value = `file:${issue.key}`
    try {
      const res = await $fetch<{ ticket: { key: string; projectKey: string } }>(`/api/gate-health/issues/${issue.key}/ticket`, { method: 'POST', body })
      toast.add({ title: `${issue.key} filed as ${res.ticket.key}`, description: `On ${res.ticket.projectKey} — finishing it marks the issue fixed.`, icon: 'i-lucide-ticket-plus', color: 'success' })
      return res
    } catch (err) {
      toast.add({ title: `Could not file ${issue.key}`, description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
      return null
    } finally {
      busy.value = ''
      await Promise.all([refresh(), refreshTracker()])
    }
  }

  async function setDismissed(issue: Pick<GateIssueView, 'key'>, dismissed: boolean) {
    busy.value = `dismiss:${issue.key}`
    try {
      await $fetch(`/api/gate-health/issues/${issue.key}`, { method: 'PATCH', body: { dismissed } })
    } catch (err) {
      toast.add({ title: `Could not ${dismissed ? 'dismiss' : 'restore'} ${issue.key}`, description: herdrErrorText(err), icon: 'i-lucide-triangle-alert', color: 'error' })
    } finally {
      busy.value = ''
      await refresh()
    }
  }

  return { list, listError, figures, figuresError, figuresLoading, busy, refresh, refreshFigures, fileTicket, setDismissed }
}

/**
 * The sidebar's number: the codebase's unsolved gate issues (open or filed —
 * GET /api/gate-health?counts=1), following the store live. Nothing else is
 * pushed at the operator; zero shows no badge. Read at most every two
 * seconds however fast the store moves.
 */
export function useGateHealthCount() {
  const { selectedPath } = useCodebase()
  const { revision } = useLiveStatus()
  const unsolved = useState<number>('jticket-gate-unsolved', () => 0)
  let timer: ReturnType<typeof setTimeout> | undefined
  async function load() {
    timer = undefined
    const repo = selectedPath.value
    if (!repo) return void (unsolved.value = 0)
    try {
      const res = await $fetch<{ repo: string; counts: { unsolved: number } }>('/api/gate-health', { query: { repo, counts: 1 } })
      if (res.repo === selectedPath.value) unsolved.value = res.counts.unsolved
    } catch {
      /* the badge keeps its last number */
    }
  }
  const soon = () => {
    if (!timer) timer = setTimeout(load, 2_000)
  }
  onMounted(load)
  onUnmounted(() => timer && clearTimeout(timer))
  watch(selectedPath, load)
  watch(revision, soon)
  return { unsolved }
}
