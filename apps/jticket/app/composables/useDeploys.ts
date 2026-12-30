// A codebase's deploys (~/utils/deploys.ts), as the Deploys page reads them:
// GET /api/deploys — the two standing projects, every deploy record, whether
// an audit can start, the old projects still to fold in — and the actions on
// them: make the standing projects, answer a deploy (it went out, or it
// didn't), re-run or cancel its inspection and its release notes, fold the old
// projects in. Every change lands in the store, so callers refetch on
// useLiveStatus().revision.
import type { DeployView, DeploysSnapshot, FoldResult } from '~/utils/deploys'

interface Started {
  started: boolean
  why: string
}
interface Answer {
  deploy: DeployView
  due: Array<{ key: string }>
  openPredeploy: Array<{ key: string }>
  inspection: Started
  releaseNotes: Started
}

const errorText = (err: any) => String(err?.data?.statusMessage ?? err?.statusMessage ?? err?.message ?? err)

export function useDeploys(repo: MaybeRefOrGetter<string | null | undefined>) {
  const toast = useToast()
  const { refresh: refreshTracker } = useTracker()

  const snapshot = ref<DeploysSnapshot | null>(null)
  const error = ref('')
  /** `<action>:<key>` of the one button spinning. */
  const busy = ref('')

  async function refresh() {
    const path = toValue(repo)
    if (!path) return void (snapshot.value = null)
    try {
      snapshot.value = await $fetch<DeploysSnapshot>('/api/deploys', { query: { repo: path } })
      error.value = ''
    } catch (err) {
      error.value = errorText(err)
    }
  }

  /** Runs `action` under `tag`; false, with the reason in a toast, when it was refused. */
  async function attempt<T>(tag: string, what: string, action: () => Promise<T>): Promise<T | false> {
    busy.value = tag
    try {
      const res = await action()
      await Promise.all([refresh(), refreshTracker()])
      return res
    } catch (err) {
      toast.add({ title: what, description: errorText(err), color: 'error', icon: 'i-lucide-triangle-alert' })
      return false
    } finally {
      busy.value = ''
    }
  }

  const makeProjects = () =>
    attempt('projects', 'Could not make the standing projects', () => $fetch('/api/projects/standing', { method: 'POST', body: { repo: toValue(repo) } }))

  async function mark(deploy: Pick<DeployView, 'key'>, body: { deployed: boolean; head?: string; note?: string; inspect?: boolean; notes?: boolean }) {
    const res = await attempt(`mark:${deploy.key}`, `Could not answer ${deploy.key}`, () => $fetch<Answer>(`/api/deploys/${deploy.key}/mark`, { method: 'POST', body }))
    if (!res) return false
    if (!body.deployed) {
      toast.add({ title: `${deploy.key} did not ship`, description: 'Nothing became due. The next audit starts from the same base.', icon: 'i-lucide-circle-slash', color: 'neutral' })
      return res
    }
    const notStarted = [
      !res.inspection.started && res.inspection.why !== 'not asked for' ? `inspection: ${res.inspection.why}` : '',
      !res.releaseNotes.started && res.releaseNotes.why !== 'not asked for' ? `release notes: ${res.releaseNotes.why}` : '',
    ].filter(Boolean)
    toast.add({
      title: `${deploy.key} marked as gone out`,
      description: `${res.due.length} post-deploy ticket${res.due.length === 1 ? ' is' : 's are'} now due.${notStarted.length ? ` Not started — ${notStarted.join('; ')}.` : ''}`,
      icon: 'i-lucide-rocket',
      color: notStarted.length ? 'warning' : 'success',
    })
    return res
  }

  const startInspection = (deploy: Pick<DeployView, 'key'>) =>
    attempt(`inspect:${deploy.key}`, `Could not start ${deploy.key}'s inspection`, () => $fetch(`/api/deploys/${deploy.key}/inspection`, { method: 'POST' }))
  const cancelInspection = (deploy: Pick<DeployView, 'key'>) =>
    attempt(`inspect:${deploy.key}`, `Could not cancel ${deploy.key}'s inspection`, () => $fetch(`/api/deploys/${deploy.key}/inspection`, { method: 'DELETE' }))
  const startNotes = (deploy: Pick<DeployView, 'key'>) =>
    attempt(`notes:${deploy.key}`, `Could not start ${deploy.key}'s release notes`, () => $fetch(`/api/deploys/${deploy.key}/release-notes`, { method: 'POST' }))
  const cancelNotes = (deploy: Pick<DeployView, 'key'>) =>
    attempt(`notes:${deploy.key}`, `Could not cancel ${deploy.key}'s release notes`, () => $fetch(`/api/deploys/${deploy.key}/release-notes`, { method: 'DELETE' }))

  async function remove(deploy: Pick<DeployView, 'key'>) {
    if (!confirm(`Delete ${deploy.key}? Its tickets, the audit's report and any release notes stay.`)) return false
    return attempt(`delete:${deploy.key}`, `Could not delete ${deploy.key}`, () => $fetch<{ ok: boolean }>(`/api/deploys/${deploy.key}`, { method: 'DELETE' }))
  }

  async function foldIn() {
    const res = await attempt('fold', 'Could not fold the old projects in', () => $fetch<FoldResult>('/api/deploys/fold-in', { method: 'POST', body: { repo: toValue(repo) } }))
    if (!res) return false
    const moved = res.folded.reduce((n, f) => n + f.moved.length, 0)
    toast.add({
      title: `Folded ${res.folded.length} project${res.folded.length === 1 ? '' : 's'} in`,
      description: `${moved} open ticket${moved === 1 ? '' : 's'} moved.${res.skipped.length ? ` Left alone: ${res.skipped.map((s) => `${s.project} (${s.why})`).join('; ')}.` : ''}`,
      icon: 'i-lucide-combine',
      color: res.skipped.length ? 'warning' : 'success',
    })
    return res
  }

  return { snapshot, error, busy, refresh, makeProjects, mark, startInspection, cancelInspection, startNotes, cancelNotes, remove, foldIn }
}

/**
 * The sidebar's number for Deploys: 1 while a deploy is audited and not
 * answered — the one thing here that waits on the operator and nobody else —
 * following the store live. Zero shows no badge. Read at most every two
 * seconds however fast the store moves.
 */
export function useDeploysCount() {
  const { selectedPath } = useCodebase()
  const { revision } = useLiveStatus()
  const waiting = useState<number>('jticket-deploys-waiting', () => 0)
  let timer: ReturnType<typeof setTimeout> | undefined
  async function load() {
    timer = undefined
    const repo = selectedPath.value
    if (!repo) return void (waiting.value = 0)
    try {
      const res = await $fetch<DeploysSnapshot>('/api/deploys', { query: { repo } })
      if (res.repo === selectedPath.value) waiting.value = res.pending ? 1 : 0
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
  return { waiting }
}
