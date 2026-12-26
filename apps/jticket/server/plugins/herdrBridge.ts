// The herdr bridge's lifetime (server/utils/herdrBridge.ts, DOC-92): watch
// every herdr session this jTicket cares about from startup to close, and
// project jTicket's state into them on every store change.
// JTICKET_HERDR_BRIDGE=off leaves it off (jTicket falls back to reading herdr
// through its CLI, as before). So does the Herdr app backend
// (JTICKET_HERDR_BACKEND=app): the bridge speaks the herdr CLI's socket, which
// the app doesn't have.
import { herdrBackend } from '@jsuite/herdr'
import { onStoreChange } from '../utils/changes'
import { startHerdrBridge, stopHerdrBridge, watchedSessions } from '../utils/herdrBridge'

export default defineNitroPlugin((nitroApp) => {
  if (process.env.JTICKET_HERDR_BRIDGE === 'off') return console.log('[jticket] herdr bridge off (JTICKET_HERDR_BRIDGE=off)')
  if (herdrBackend() === 'app') return console.log('[jticket] herdr bridge off — sessions go to the Herdr app (JTICKET_HERDR_BACKEND=app)')
  if (process.env.VITEST) return
  startHerdrBridge((cb) => onStoreChange(() => cb()))
  console.log(`[jticket] herdr bridge watching ${watchedSessions().join(', ')}`)
  nitroApp.hooks.hook('close', () => stopHerdrBridge())
})
