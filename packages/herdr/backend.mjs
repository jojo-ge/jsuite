// Which herdr jTicket drives.
//
//   cli  (default)  the `herdr` terminal multiplexer: a named session
//                   (`herdr session attach jticket`), driven over its CLI and
//                   socket API.
//   app             the Herdr desktop app on herdr-core: workspaces are spaces
//                   in the app's window (and on any other Herdr client of that
//                   core — a phone), driven through `herdr-app` and `hc`
//                   (app.mjs).
//
// JTICKET_HERDR_BACKEND picks one; `./jsuite` reads it from the checkout's
// .env. Read on every call, never cached: the value is whatever the process
// holds at the moment it dispatches.
export const HERDR_BACKENDS = ['cli', 'app']
export const HERDR_BACKEND_DEFAULT = 'cli'

let warned = ''

/** `cli` or `app` — JTICKET_HERDR_BACKEND, else `cli`. An unknown value is `cli`, said once. */
export function herdrBackend() {
  const raw = String(process.env.JTICKET_HERDR_BACKEND ?? '').trim().toLowerCase()
  if (!raw) return HERDR_BACKEND_DEFAULT
  if (HERDR_BACKENDS.includes(raw)) return raw
  if (warned !== raw) {
    warned = raw
    console.warn(`[herdr] JTICKET_HERDR_BACKEND=${raw} is not one of ${HERDR_BACKENDS.join(', ')} — using ${HERDR_BACKEND_DEFAULT}`)
  }
  return HERDR_BACKEND_DEFAULT
}
