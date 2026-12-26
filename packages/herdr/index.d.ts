/**
 * Error with an HTTP-ish statusCode, throwable straight into an h3 handler.
 * `code` is herdr's error code when it gave one (agent_not_ready,
 * agent_prompt_stalled, …) or ours (cli_timeout, lock_busy,
 * agent_start_timeout) — match on it, not on the message.
 */
export class HerdrError extends Error {
  statusCode: number
  code?: string
  constructor(message: string, statusCode?: number, code?: string)
}

/** Which herdr jTicket drives: the `herdr` CLI, or the Herdr desktop app (herdr-core). */
export type HerdrBackend = 'cli' | 'app'
export const HERDR_BACKENDS: readonly HerdrBackend[]
export const HERDR_BACKEND_DEFAULT: 'cli'
/**
 * The backend in use — JTICKET_HERDR_BACKEND (`cli` or `app`), else `cli`; an
 * unknown value is `cli`, warned about once. Read on every call.
 *
 * `app` drives the Herdr desktop app: a workspace is a space in its window,
 * tabs and panes are its own, and claude is started, typed into and read
 * through herdr-core (`hc`). Every function here keeps its meaning. What the
 * app lacks: pane geometry (packing follows split order), sessions (it lists
 * only the spaces jTicket made, recorded in .data/herdr/app-spaces.json) and
 * the socket API below — herdrRequest and subscribeHerdr reject 503
 * `backend_app`. Making a pane needs the Herdr window open; reading agents
 * does not.
 */
export function herdrBackend(): HerdrBackend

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
export interface HerdrState {
  available: boolean
  workspaces: HerdrWorkspace[]
}

/**
 * Run a herdr CLI command and parse its JSON answer. Throws HerdrError
 * (503 not installed, 504 `cli_timeout` after `opts.timeoutMs` — default
 * 30s — or 502 with herdr's error `code`). With the app backend the command
 * is answered by the Herdr app in the CLI's shape (`opts` is not used there);
 * one it has no word for is 502 `unsupported`.
 */
export function herdrJson<T = any>(args: string[], opts?: { timeoutMs?: number; session?: string }): Promise<T>

/**
 * Run `fn` holding the suite-wide herdr dispatch lock — one dispatch at a
 * time across every jSuite process (lock file in .data/herdr/). Re-entrant:
 * the topology helpers and startClaudeIn take it themselves, so wrap a whole
 * workspace → pane → claude sequence in it to make the sequence atomic.
 * Throws HerdrError 503 `lock_busy` after waiting 5 minutes.
 */
export function withHerdrLock<T>(fn: () => Promise<T>): Promise<T>

/** The herdr session jTicket's panes live in when HERDR_SESSION is unset: `jticket`. */
export const HERDR_SESSION_DEFAULT: 'jticket'
/** The herdr session this process dispatches into — HERDR_SESSION, else `jticket`. Every herdr call passes it. */
export function herdrSessionName(): string
/** Whether a `ps` command line is a herdr client attached to `session` (`herdr session attach <session>` / `herdr --session <session>`). */
export function isHerdrClientFor(command: string, session: string): boolean

/** Workspaces + tabs, cached ~5s (the reads are one CLI call per workspace). */
export function herdrState(force?: boolean): Promise<HerdrState>
export function invalidateHerdrState(): void

/**
 * The workspace for a unit of work, by label, created --no-focus if missing.
 * A fresh workspace's root tab + pane come back as freshTab so the first
 * dispatch reuses them instead of leaving an orphan "1" tab.
 */
export function ensureHerdrWorkspace(
  label: string,
  cwd: string,
): Promise<{ workspaceId: string; freshTab: { tabId: string; paneId: string } | null }>

/**
 * A shell pane packed toward a 2×2 grid in tabs labelled `baseLabel`
 * ('LABEL', 'LABEL · 2', …); a fresh tab when they're all full.
 */
export function acquirePackedPane(
  workspaceId: string,
  baseLabel: string,
  cwd: string,
  freshTab: { tabId: string; paneId: string } | null,
): Promise<{ tabId: string; paneId: string }>

/**
 * Label a pane after the work running in it, so a packed 2×2 tab reads as four
 * named jobs. Best-effort and cosmetic — resolves false if herdr refuses.
 * Labels longer than 48 chars are trimmed.
 */
export function renamePane(paneId: string, label: string): Promise<boolean>

/** A fresh single-pane tab for a one-off job. */
export function createJobTab(
  workspaceId: string,
  baseLabel: string,
  cwd: string,
): Promise<{ tabId: string; paneId: string }>

/** Bring the terminal window hosting the herdr client — or, with the app backend, the Herdr app — to the macOS front. Best-effort. */
export function focusHerdrWindow(): Promise<boolean>

/**
 * Start claude in a shell pane under `name` (suffixed until free — live agent
 * names must be unique), submit the prompt, and confirm claude started on it.
 * Returns the name that stuck. Accepts the folder-trust dialog; any other
 * startup screen, or a prompt that never starts, throws HerdrError with the
 * pane's screen in the message. Blocks for seconds (up to a couple of minutes
 * worst case) — a slow button, not fire-and-forget. `opts.args` are extra CLI
 * args for the claude binary itself (e.g. ['--model', 'claude-opus-5-5']).
 */
export function startClaudeIn(
  paneId: string,
  name: string,
  prompt: string,
  opts?: { args?: string[] },
): Promise<string>

/**
 * Submit a prompt to a live agent and confirm claude started on it (working or
 * blocked): on a stall it presses Enter on text left in the input, resubmits
 * only when the input is empty and the prompt is nowhere on screen, and
 * otherwise throws HerdrError `agent_prompt_stalled`. Takes the dispatch lock.
 */
export function submitPrompt(agentName: string, prompt: string): Promise<void>

/**
 * Split a claude screen into the text above its input box and the text in the
 * box ('' when empty; null when no input box is on screen).
 */
export function readInputBox(screen: string): { input: string | null; before: string }

/** The keys that accept claude's folder-trust dialog, or null when the screen isn't it. */
export function trustDialogKeys(screen: string): string[] | null

/**
 * A yes/no question a shell's startup asked in a fresh pane (oh-my-zsh's
 * "Would you like to update? [Y/n]"), which swallows the launch command:
 * 'pending' when it is the screen's last line, 'passed' when it is among the
 * last lines but the shell has moved on, null when there is none.
 * startClaudeIn answers a pending one with "n" and launches once more.
 */
export function shellQuestion(screen: string): 'pending' | 'passed' | null

// ── The socket API ──────────────────────────────────────────────────────────
/** herdr's config directory (HERDR_CONFIG_DIR, else ~/.config/herdr). */
export function herdrConfigDir(): string
/** The socket a herdr session listens on (`default` = herdr's own default session). */
export function herdrSocketPath(session: string): string
/** The session a socket path belongs to, or null. */
export function herdrSessionForSocket(socketPath: string): string | null
/**
 * One socket request on its own connection (herdr answers one request per
 * connection). Rejects HerdrError: 502 with herdr's `code`, 503
 * `server_not_running`, 504 `socket_timeout` — and 503 `backend_app` with the
 * app backend, which has no socket API.
 */
export function herdrRequest<T = any>(session: string, method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T>
export interface HerdrPushedEvent { event: string; data: any }
/**
 * Subscribe to herdr's pushed events. Resolves once acknowledged; `onClose`
 * fires once with `events_lost`, `closed` or an error code.
 */
export function subscribeHerdr(
  session: string,
  subscriptions: Array<Record<string, unknown>>,
  onEvent: (e: HerdrPushedEvent) => void,
  onClose?: (reason: string) => void,
  opts?: { timeoutMs?: number },
): Promise<{ close(): void }>
