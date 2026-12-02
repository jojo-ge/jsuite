// The plugin's one client: which jTicket this herdr session belongs to, the
// calls to it, and herdr feedback (toasts). No npm deps — Node ≥ 20's fetch.
//
// Which jTicket: jTicket writes `sessions.json` into HERDR_PLUGIN_CONFIG_DIR,
// a map from a herdr session's socket path to the jTicket watching it:
//
//   { "/Users/me/.config/herdr/sessions/jticket/herdr.sock": { "url": "http://localhost:43000", "session": "jticket" } }
//
// The live jTicket writes its sessions' entries; a sandbox adds
// `jsuite-sandbox`'s and removes it on exit. A socket with no entry means no
// jTicket is watching this herdr session: the plugin says so and calls nothing
// — never falls through to the live app. Only when sessions.json does not
// exist at all (jTicket never ran with the bridge) does JTICKET_URL stand in.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

export const NOT_WATCHING = "jTicket isn't watching this herdr session"
const TIMEOUT_MS = 10_000

function canonical(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * The jTicket for this herdr session: `{ url, session }`, or `{ url: null, why }`.
 * Pure over `env` and the file system, so tests pass their own env.
 */
export function resolveTarget(env = process.env) {
  const socket = env.HERDR_SOCKET_PATH ?? ''
  const configDir = env.HERDR_PLUGIN_CONFIG_DIR ?? ''
  const file = configDir ? join(configDir, 'sessions.json') : ''
  if (file && existsSync(file)) {
    let map
    try {
      map = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return { url: null, why: `can't read ${file}` }
    }
    const entries = Object.entries(map && typeof map === 'object' ? map : {})
    const wanted = canonical(socket)
    const hit = entries.find(([path]) => path === socket || canonical(path) === wanted)
    if (!hit || !hit[1]?.url) return { url: null, why: NOT_WATCHING }
    return { url: String(hit[1].url).replace(/\/+$/, ''), session: hit[1].session ?? null }
  }
  if (env.JTICKET_URL) return { url: env.JTICKET_URL.replace(/\/+$/, ''), session: null }
  return { url: null, why: NOT_WATCHING }
}

/** Where the plugin was invoked from: the socket, the pane it is about, the workspace, herdr's context JSON. */
export function context(env = process.env) {
  let ctx = {}
  try {
    ctx = JSON.parse(env.HERDR_PLUGIN_CONTEXT_JSON || '{}') ?? {}
  } catch { /* no context */ }
  return {
    socket: env.HERDR_SOCKET_PATH ?? '',
    // A popup gets no HERDR_PANE_ID: open-pane.mjs hands the pane over as JTICKET_PANE.
    pane: env.JTICKET_PANE || env.HERDR_PANE_ID || ctx.focused_pane_id || null,
    workspace: env.JTICKET_WORKSPACE || env.HERDR_WORKSPACE_ID || ctx.workspace_id || null,
    clickedUrl: env.HERDR_PLUGIN_CLICKED_URL || ctx.clicked_url || null,
    ctx,
  }
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

/** A client bound to one jTicket URL. Answers parsed JSON; throws ApiError with jTicket's message. */
export function client(url) {
  return async function api(method, path, body) {
    let res
    try {
      res = await fetch(url + path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (err) {
      throw new ApiError(`jTicket didn't answer at ${url} (${err?.cause?.code ?? err?.name ?? 'error'})`, 0)
    }
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = data?.statusMessage || data?.message || text.slice(0, 200) || res.statusText
      throw new ApiError(`jTicket: ${msg}`, res.status)
    }
    return data
  }
}

/** Query string from an object, skipping empty values. */
export function qs(params) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  const s = q.toString()
  return s ? `?${s}` : ''
}

/** The herdr binary this plugin runs under (HERDR_BIN_PATH), falling back to PATH. */
export function herdrBin(env = process.env) {
  return env.HERDR_BIN_PATH || 'herdr'
}

/** Run herdr with args; resolves stdout, never rejects (feedback must not fail an action). */
export function herdr(args, env = process.env) {
  return new Promise((resolve) => {
    execFile(herdrBin(env), args, { env, timeout: TIMEOUT_MS }, (err, stdout) => resolve(err ? null : stdout))
  })
}

/** A herdr toast — how an action with no pane of its own answers the human. */
export function toast(title, body, env = process.env) {
  const args = ['notification', 'show', String(title).slice(0, 120), '--position', 'top-right', '--sound', 'none']
  if (body) args.push('--body', String(body).slice(0, 400))
  return herdr(args, env)
}

/**
 * The shape of every action script: resolve the jTicket, run `fn(api, where, target)`,
 * and say what happened. An unwatched session prints the note and exits 0 with no call.
 * `quiet` actions (startup) only log; the rest answer with a toast on failure.
 */
export async function run(fn, { quiet = false, env = process.env } = {}) {
  const target = resolveTarget(env)
  if (!target.url) {
    console.error(target.why)
    if (!quiet) await toast('jTicket', target.why, env)
    return 0
  }
  try {
    await fn(client(target.url), context(env), target)
    return 0
  } catch (err) {
    const msg = err?.message ?? String(err)
    console.error(msg)
    if (!quiet) await toast('jTicket', msg, env)
    return 1
  }
}
