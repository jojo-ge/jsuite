// System notifications, delivered: the store's save path hands every save
// here (notifyStoreSave), the notifications plugin hands over the herdr agents
// that sit blocked (notifyAgents), and this file batches, filters by the
// human's settings and posts — through the notifier app (notifierApp.ts:
// jTicket's name and icon, a click goes somewhere), or through osascript when
// the app can't be built or isn't allowed.
//
// What is worth a notification is app/utils/notifications.ts (pure).
//
// Called from saveStore (store.ts), so — like the run journal — this module
// must not import the store (a cycle), and must never throw: a notification
// that can't be sent is logged and the save goes ahead.
//
// Only the live jTicket notifies: never a sandbox, a test run, or an instance
// over some other data directory (the two-instance harness).
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { appDataFile, dataRoot, suiteRoot } from '@jsuite/data'
import {
  agentNotice,
  agentWaits,
  cleanNotificationSettings,
  noticeSnapshot,
  noticesFor,
  storeEvents,
  type AgentSeen,
  type AgentWatch,
  type Notice,
  type NoticeEvent,
  type NoticeSnapshot,
  type NotificationSettings,
  type SnapshotProjectInput,
  type SnapshotTicketInput,
} from '../../app/utils/notifications'
import { notifierApp } from './notifierApp'
import { IN_SANDBOX, JTICKET_BASE, JTICKET_PUBLIC } from './sandbox'

const run = promisify(execFile)

/** How long events are held so the ones that belong together arrive as one notification. */
const BATCH_MS = 2_500

// ── Whether this jTicket notifies at all ────────────────────────────────────

/** '' when this jTicket sends notifications, else why it doesn't. */
export function notificationsOff(): string {
  if (process.platform !== 'darwin') return 'system notifications are macOS-only'
  if (IN_SANDBOX) return 'a sandbox jTicket sends no notifications'
  if (process.env.VITEST) return 'a test run sends no notifications'
  if (process.env.JTICKET_NOTIFY === 'off') return 'JTICKET_NOTIFY=off'
  try {
    if (resolve(dataRoot()) !== join(suiteRoot(), '.data')) return 'only the jTicket over the suite\'s own .data sends notifications'
  } catch {
    return 'the suite root could not be found'
  }
  return ''
}

// ── Settings ────────────────────────────────────────────────────────────────

const settingsFile = () => appDataFile('jticket', 'notifications.json')

/** Read fresh every time: it is a small file, and a change should land without a restart. */
export function readNotificationSettings(): NotificationSettings {
  try {
    return cleanNotificationSettings(JSON.parse(readFileSync(settingsFile(), 'utf8')))
  } catch {
    return cleanNotificationSettings(null)
  }
}

export function writeNotificationSettings(patch: unknown): NotificationSettings {
  const next = cleanNotificationSettings(patch, readNotificationSettings())
  writeFileSync(settingsFile(), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

// ── Delivery ────────────────────────────────────────────────────────────────

export interface Delivery {
  ok: boolean
  /** `app` = the notifier app; `osascript` = the fallback (Script Editor's name and icon, no click). */
  via: 'app' | 'osascript' | 'none'
  /** Why the app wasn't used, or why nothing was sent. */
  why: string
}

function appArgs(n: Notice, sound: boolean, waitSeconds: number): string[] {
  const args = ['--title', n.title, '--group', n.group, '--wait', String(waitSeconds)]
  if (n.subtitle) args.push('--subtitle', n.subtitle)
  if (n.body) args.push('--body', n.body)
  if (sound) args.push('--sound')
  if (n.click && 'path' in n.click) {
    args.push('--url', `${JTICKET_PUBLIC}${n.click.path}`)
    // The app shows it in a jTicket tab that is already open — one on the bare host port counts too.
    if (JTICKET_BASE !== JTICKET_PUBLIC) args.push('--alt-origin', JTICKET_BASE)
  }
  // The "go to herdr" endpoint, POSTed by the app itself — no browser tab opens.
  if (n.click && 'focusAgent' in n.click) args.push('--post', `${JTICKET_BASE}/api/herdr/focus`, '--post-body', JSON.stringify({ agent: n.click.focusAgent }))
  return args
}

async function viaApp(n: Notice, settings: NotificationSettings, waitSeconds: number): Promise<string> {
  const app = await notifierApp(settings.logo)
  if (!app) return 'the notifier app could not be built'
  try {
    await run(app.bin, appArgs(n, n.attention && settings.sound, waitSeconds), { timeout: (waitSeconds + 10) * 1000 })
    return ''
  } catch (err) {
    // The app says why on stdout: {"ok":false,"why":"…"}.
    try {
      return String(JSON.parse(String((err as { stdout?: string }).stdout ?? '').trim()).why || 'the notifier app failed')
    } catch {
      return String((err as Error).message ?? err).slice(0, 300)
    }
  }
}

async function viaOsascript(n: Notice, sound: boolean): Promise<void> {
  // The texts go in as arguments, never into the script: a ticket title is not AppleScript.
  const script = [
    'on run argv',
    sound
      ? 'display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv) sound name "Glass"'
      : 'display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv)',
    'end run',
  ]
  await run('osascript', [...script.flatMap((line) => ['-e', line]), n.title, n.body, n.subtitle], { timeout: 15_000 })
}

let lastAppWhy = ''

/** Post one notice now. `waitSeconds` is how long the app may wait on macOS's own "allow notifications?" prompt. */
export async function deliver(n: Notice, settings: NotificationSettings, waitSeconds = 15): Promise<Delivery> {
  const off = notificationsOff()
  if (off) return { ok: false, via: 'none', why: off }
  const why = await viaApp(n, settings, waitSeconds)
  if (!why) {
    lastAppWhy = ''
    return { ok: true, via: 'app', why: '' }
  }
  if (why !== lastAppWhy) console.warn('[jticket] notifications: falling back to osascript —', why)
  lastAppWhy = why
  try {
    await viaOsascript(n, n.attention && settings.sound)
    return { ok: true, via: 'osascript', why }
  } catch (err) {
    return { ok: false, via: 'none', why: `${why}; osascript: ${String((err as Error).message ?? err).slice(0, 200)}` }
  }
}

// One at a time, in order: the app is a process per notification.
let queue: Promise<unknown> = Promise.resolve()

function send(notices: Notice[]): void {
  if (!notices.length) return
  const settings = readNotificationSettings()
  if (!settings.enabled) return
  for (const n of notices) {
    if (!settings.kinds[n.category]) continue
    queue = queue.then(() => deliver(n, settings)).catch((err) => console.error('[jticket] notifications: could not send —', err))
  }
}

/**
 * Send notices worked out elsewhere, now — for what no store diff can see: a
 * graph's run standing still is read off its builds each tick, not stored
 * (server/utils/graphRun.ts). The same switches and the same queue as the
 * rest; nothing when this jTicket doesn't notify.
 */
export function notifyNow(notices: Notice[]): void {
  if (notificationsOff()) return
  send(notices)
}

// ── The store ───────────────────────────────────────────────────────────────

let last: NoticeSnapshot | null = null
let pending: NoticeEvent[] = []
let timer: ReturnType<typeof setTimeout> | null = null

/** Forget the snapshot held in memory — tests, and the id migration (it is keyed by id). */
export function resetNotifyState(): void {
  last = null
  pending = []
  if (timer) clearTimeout(timer)
  timer = null
}

export interface NotifyStore {
  projects: SnapshotProjectInput[]
  tickets: SnapshotTicketInput[]
}

/**
 * Notify about what changed in the store about to be saved. `readPrevious` is
 * the store as it sits on disk — read once, the first time through, so a
 * restart (or a dev reload) diffs against the truth rather than against
 * nothing. Returns the events it found (for the tests).
 */
export function notifyStoreSave(store: NotifyStore, readPrevious: () => NotifyStore): NoticeEvent[] {
  try {
    if (notificationsOff()) return []
    const snap = noticeSnapshot(store.projects, store.tickets)
    if (!last) {
      const prev = readPrevious()
      last = noticeSnapshot(prev.projects, prev.tickets)
    }
    const events = storeEvents(last, snap)
    last = snap
    if (events.length) {
      pending.push(...events)
      timer ??= setTimeout(() => {
        timer = null
        const batch = pending
        pending = []
        try {
          send(noticesFor(batch))
        } catch (err) {
          console.error('[jticket] notifications: could not send —', err)
        }
      }, BATCH_MS)
      timer.unref?.()
    }
    return events
  } catch (err) {
    console.error('[jticket] notifications: could not read a save —', err)
    return []
  }
}

// ── herdr's agents ──────────────────────────────────────────────────────────

let agentWatch: AgentWatch | null = null

/** One poll of herdr's agents (the notifications plugin): tell the human about the ones now waiting on an answer. */
export function notifyAgents(agents: AgentSeen[]): void {
  const r = agentWaits(agentWatch, agents)
  agentWatch = r.watch
  send(r.waiting.map(agentNotice))
}
