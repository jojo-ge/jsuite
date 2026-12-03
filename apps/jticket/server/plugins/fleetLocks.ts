// Fleet lock history's one moving part: every few seconds, read the locks of
// every codebase whose fleet record has a `locks` command, and keep the runs
// that ended (server/utils/fleetLocks.ts). Server-side on purpose — the
// history must grow whether or not the Fleet page is open.
//
// Off in a sandbox (it runs over a copy of real data) unless asked for with
// JTICKET_FLEET_LOCKS=on; JTICKET_FLEET_LOCKS=off turns it off anywhere.
import { FLEET_LOCK_SAMPLE_MS, fleetLockSamplingOn, sampleFleetLocks } from '../utils/fleetLocks'

export default defineNitroPlugin((nitroApp) => {
  if (!fleetLockSamplingOn()) return console.log('[jticket] fleet lock history off (sandbox / JTICKET_FLEET_LOCKS=off)')
  let running = false
  async function tick() {
    if (running) return
    running = true
    try {
      await sampleFleetLocks(loadStore())
    } catch (err) {
      console.error('[jticket] fleet lock sample failed:', err)
    } finally {
      running = false
    }
  }
  const timer = setInterval(tick, FLEET_LOCK_SAMPLE_MS)
  timer.unref?.()
  nitroApp.hooks.hook('close', () => clearInterval(timer))
})
