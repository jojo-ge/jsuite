// The herdr bridge's lifetime (server/utils/herdrBridge.ts, DOC-92): watch
// every herdr session this jTicket cares about from startup to close, and
// project jTicket's state into them on every store change.
// JTICKET_HERDR_BRIDGE=off leaves it off (jTicket falls back to reading herdr
// through its CLI, as before).
//
// The session sweeper rides the bridge (server/utils/sessionSweep.ts): it
// reads the bridge's join of pane ⇄ session, and closes the panes of sessions
// whose work is over. No bridge, no sweeper — and a sandbox runs it only with
// --engines (JTICKET_SESSION_SWEEP=off|dry|on overrides).
import { onStoreChange } from '../utils/changes'
import { startHerdrBridge, stopHerdrBridge, watchedSessions } from '../utils/herdrBridge'
import { startSessionSweep, stopSessionSweep, sweepMode } from '../utils/sessionSweep'

export default defineNitroPlugin((nitroApp) => {
  if (process.env.JTICKET_HERDR_BRIDGE === 'off') return console.log('[jticket] herdr bridge off (JTICKET_HERDR_BRIDGE=off)')
  if (process.env.VITEST) return
  startHerdrBridge((cb) => onStoreChange(() => cb()))
  console.log(`[jticket] herdr bridge watching ${watchedSessions().join(', ')}`)
  const sweep = sweepMode()
  if (sweep === 'off') console.log('[jticket] session sweep off (sandbox / JTICKET_ENGINES=off / JTICKET_SESSION_SWEEP=off)')
  else {
    startSessionSweep()
    console.log(`[jticket] session sweep ${sweep === 'dry' ? 'on, dry: it closes nothing' : 'on'}`)
  }
  nitroApp.hooks.hook('close', () => {
    stopSessionSweep()
    stopHerdrBridge()
  })
})
