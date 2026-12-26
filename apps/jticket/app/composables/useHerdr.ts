// Herdr's shape, shared by every page that shows dispatch/go-to buttons.
// One keyed fetch — every board reuses the same state, and the
// server holds its own ~5s cache over the (multi-call) CLI reads.
export interface HerdrTab {
  tabId: string
  label: string
  paneCount: number
  agentStatus: string | null
  focused: boolean
}
export interface HerdrWorkspace {
  workspaceId: string
  label: string
  focused: boolean
  agentStatus: string | null
  tabs: HerdrTab[]
}
/** A claude session jTicket tracks, live from the herdr bridge (DOC-92). */
export interface HerdrLiveSession {
  sessionId: string
  /** The herdr session (`jticket`, `default`, …). */
  session: string
  paneId: string
  workspaceId: string
  tabId: string
  agent: string
  status: 'idle' | 'working' | 'blocked' | 'done' | 'unknown'
  role: string
  ticketKey: string
  projectKey: string
  adopted: boolean
}
/** A claude pane in herdr that jTicket neither dispatched nor tracked. */
export interface HerdrUntrackedPane {
  session: string
  paneId: string
  workspaceId: string
  workspaceLabel: string
  tabLabel: string
  cwd: string
  title: string
  status: string
  sessionId: string
}
export interface HerdrClientState {
  available: boolean
  /** Which herdr the server drives: the `herdr` CLI or the Herdr desktop app (JTICKET_HERDR_BACKEND). */
  backend?: 'cli' | 'app'
  workspaces: HerdrWorkspace[]
  sessions?: HerdrLiveSession[]
  untracked?: HerdrUntrackedPane[]
  bridge?: Array<{ session: string; connected: boolean; since: string; error: string }>
}

export function useHerdr() {
  const { data, refresh } = useFetch<HerdrClientState>('/api/herdr', {
    key: 'herdr-state',
    lazy: true,
    server: false,
  })
  // The herdr bridge pushes a `herdr` message on the SSE stream whenever
  // herdr changes (useLiveTracker refreshes this fetch on it). This slow poll
  // only covers a bridge that is down — the server then falls back to CLI
  // reads behind a ~5s cache.
  if (import.meta.client) {
    const tick = setInterval(() => refresh(), 60_000)
    onScopeDispose(() => clearInterval(tick))
  }
  const available = computed(() => !!data.value?.available)
  function workspaceByLabel(label: string): HerdrWorkspace | null {
    return data.value?.workspaces.find((w) => w.label === label) ?? null
  }
  async function focus(target: { agent?: string; tab?: string; workspace?: string }) {
    await $fetch('/api/herdr/focus', { method: 'POST', body: target })
    refresh()
  }
  return { herdr: data, available, refresh, workspaceByLabel, focus }
}

export function herdrErrorText(err: any): string {
  return String(err?.data?.statusMessage ?? err?.statusMessage ?? err?.message ?? err)
}
