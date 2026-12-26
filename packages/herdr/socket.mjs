// herdr's socket API, spoken directly — no CLI process per call.
//
// The protocol is newline-delimited JSON over a Unix socket. A connection
// answers ONE request and is done with, except `events.subscribe`, whose
// connection stays open: the first line acknowledges the subscription, every
// later line is a pushed event ({event, data}). When herdr can't keep up with
// a subscriber it sends `events_lost` and closes — the subscriber reseeds
// from `session.snapshot` and subscribes again.
//
// Sessions: herdr's default session listens on <config>/herdr.sock, a named
// one on <config>/sessions/<name>/herdr.sock.
//
// This is the `herdr` CLI's socket. With the app backend
// (JTICKET_HERDR_BACKEND=app) nothing here is asked: a request or subscription
// is refused 503 `backend_app`, so a caller degrades as it does for a session
// that isn't running instead of reading the CLI's session by mistake.
import net from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { herdrBackend } from './backend.mjs'
import { HerdrError } from './errors.mjs'

/** herdr's config directory (HERDR_CONFIG_DIR overrides ~/.config/herdr). */
export function herdrConfigDir() {
  return process.env.HERDR_CONFIG_DIR?.trim() || join(homedir(), '.config', 'herdr')
}

/** The socket a herdr session listens on. `default` (or empty) is herdr's own default session. */
export function herdrSocketPath(session) {
  const name = String(session ?? '').trim()
  if (!name || name === 'default') return join(herdrConfigDir(), 'herdr.sock')
  return join(herdrConfigDir(), 'sessions', name, 'herdr.sock')
}

/** Which session a socket path belongs to — the inverse of herdrSocketPath (null when it isn't one of ours). */
export function herdrSessionForSocket(socketPath) {
  const p = String(socketPath ?? '')
  const base = herdrConfigDir()
  if (p === join(base, 'herdr.sock')) return 'default'
  const m = p.startsWith(join(base, 'sessions') + '/') ? p.slice(join(base, 'sessions').length + 1).match(/^([^/]+)\/herdr\.sock$/) : null
  return m ? m[1] : null
}

/** The refusal for a socket call made while the Herdr app is the backend. */
function appBackendRefusal(method) {
  return new HerdrError(`herdr ${method}: the Herdr app backend has no socket API`, 503, 'backend_app')
}

let seq = 0
function nextId(prefix) {
  seq = (seq + 1) % 1_000_000_000
  return `jticket:${prefix}:${Date.now()}:${seq}`
}

/**
 * One request on its own connection. Resolves `result`, rejects HerdrError
 * carrying herdr's error `code` (502), `server_not_running` (503) when nothing
 * listens on the socket, or `socket_timeout` (504).
 */
export function herdrRequest(session, method, params = {}, opts = {}) {
  if (herdrBackend() === 'app') return Promise.reject(appBackendRefusal(method))
  const timeoutMs = opts.timeoutMs ?? 10_000
  const path = herdrSocketPath(session)
  return new Promise((resolve, reject) => {
    const id = nextId(method)
    let buf = ''
    let settled = false
    const done = (fn, v) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      fn(v)
    }
    const sock = net.createConnection(path)
    const timer = setTimeout(() => done(reject, new HerdrError(`herdr ${method} did not answer within ${Math.round(timeoutMs / 1000)}s`, 504, 'socket_timeout')), timeoutMs)
    sock.setEncoding('utf8')
    sock.on('connect', () => sock.write(JSON.stringify({ id, method, params }) + '\n'))
    sock.on('data', (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg.id !== id) continue
        if (msg.error) return done(reject, new HerdrError(`herdr ${method}: ${msg.error.message ?? msg.error.code}`, 502, msg.error.code))
        return done(resolve, msg.result)
      }
    })
    sock.on('error', (err) => {
      const missing = err?.code === 'ENOENT' || err?.code === 'ECONNREFUSED'
      done(reject, new HerdrError(missing ? `herdr session ${session || 'default'} is not running` : `herdr socket: ${err?.message ?? err}`, missing ? 503 : 502, missing ? 'server_not_running' : 'socket_error'))
    })
    sock.on('close', () => done(reject, new HerdrError(`herdr ${method}: connection closed without an answer`, 502, 'socket_closed')))
  })
}

/**
 * Subscribe to herdr's events. `onEvent({event, data})` for every pushed
 * event; `onClose(reason)` once when the connection ends — `events_lost`,
 * `closed`, or the connect error's code. Resolves once herdr acknowledges the
 * subscription (rejects HerdrError if it refuses or nothing listens).
 * Returns `{ close() }`.
 */
export function subscribeHerdr(session, subscriptions, onEvent, onClose = () => {}, opts = {}) {
  if (herdrBackend() === 'app') return Promise.reject(appBackendRefusal('events.subscribe'))
  const path = herdrSocketPath(session)
  const timeoutMs = opts.timeoutMs ?? 10_000
  return new Promise((resolve, reject) => {
    const id = nextId('events.subscribe')
    let buf = ''
    let acked = false
    let ended = false
    const sock = net.createConnection(path)
    const handle = {
      close() {
        if (ended) return
        ended = true
        sock.destroy()
      },
    }
    const end = (reason) => {
      if (ended) return
      ended = true
      sock.destroy()
      onClose(reason)
    }
    const timer = setTimeout(() => {
      if (acked) return
      ended = true
      sock.destroy()
      reject(new HerdrError('herdr events.subscribe was not acknowledged', 504, 'socket_timeout'))
    }, timeoutMs)
    sock.setEncoding('utf8')
    sock.on('connect', () => sock.write(JSON.stringify({ id, method: 'events.subscribe', params: { subscriptions } }) + '\n'))
    sock.on('data', (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (!acked) {
          if (msg.id !== id) continue
          clearTimeout(timer)
          if (msg.error) {
            ended = true
            sock.destroy()
            return reject(new HerdrError(`herdr events.subscribe: ${msg.error.message ?? msg.error.code}`, 502, msg.error.code))
          }
          acked = true
          resolve(handle)
          continue
        }
        const name = msg.event ?? msg.type ?? msg.data?.type
        if (name === 'events_lost' || msg.error?.code === 'events_lost') return end('events_lost')
        try { onEvent({ event: String(name ?? ''), data: msg.data ?? {} }) } catch (err) { console.error('[herdr] event handler threw:', err) }
      }
    })
    sock.on('error', (err) => {
      if (!acked) {
        clearTimeout(timer)
        ended = true
        const missing = err?.code === 'ENOENT' || err?.code === 'ECONNREFUSED'
        return reject(new HerdrError(missing ? `herdr session ${session || 'default'} is not running` : `herdr socket: ${err?.message ?? err}`, missing ? 503 : 502, missing ? 'server_not_running' : 'socket_error'))
      }
      end(err?.code ?? 'error')
    })
    sock.on('close', () => {
      if (acked) end('closed')
    })
  })
}
