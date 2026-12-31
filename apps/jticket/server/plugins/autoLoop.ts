// Drive auto mode (the jButton): every few seconds, one planStep for each
// project whose loop is on — implement → merge → review → fix → merge, then
// the next loop — and then one tick for each graph whose run is on (a graph's
// builds started one after another: server/utils/graphRun.ts). Server-side on purpose, like jReview's review watcher: the
// loop runs whether or not a browser is open. All state is on the project in
// jticket.json, so a restart just picks the loop back up.
//
// The same tick keeps the Mac awake while any of those runs is on
// (server/utils/keepAwake.ts).
import { createKeepAwake, noteBeat, runIsOn } from '../utils/keepAwake'

const TICK_MS = 5_000
const CAPTURE_MS = 10 * 60_000

export default defineNitroPlugin((nitroApp) => {
  // A sandbox runs over a copy of real projects — its engines stay off unless asked for.
  if (!enginesEnabled()) return console.log('[jticket] auto loop off (sandbox / JTICKET_ENGINES=off)')
  let running = false
  const awake = createKeepAwake()

  async function tick() {
    noteBeat()
    if (running) return
    running = true
    try {
      awake.sync(runIsOn(loadStore()))
      const ids = loadStore()
        .projects.filter((p) => p.auto?.enabled)
        .map((p) => p.id)
      // One project at a time — herdr dispatches must not overlap.
      for (const id of ids) await advanceAutoLoop(id)
      // Then each graph's run (graphRun.ts): it reads what the builds' own
      // runs just did, and starts the next build — on the same tick, so its
      // herdr dispatches never overlap a loop's.
      for (const id of graphsToAdvance(loadStore())) await advanceGraphRun(id)
      // And the sessions on a contract's decisions, a run waiting or not (contractPage.ts).
      for (const id of contractsToAdvance(loadStore())) await advanceContract(id, false)
      // Last, the panes of run plan builders and connect sessions that are done (jobPanes.ts).
      await closeFinishedJobPanes()
    } catch (err) {
      console.error('[jticket] auto loop tick failed:', err)
    } finally {
      running = false
    }
  }

  const timer = setInterval(tick, TICK_MS)
  timer.unref?.()

  // Harness capture rides the same plugin: every few minutes, freeze the
  // sessions that have finished and snapshot the runs that have ended
  // (harnessCapture.ts) — before claude's transcript cleanup takes the evidence.
  async function capture() {
    try {
      const r = await captureHarness(loadStore())
      if (r.sessions.frozen || r.runs.snapshotted.length) console.log(`[jticket] harness capture: ${r.sessions.frozen} session(s) frozen, ${r.runs.snapshotted.length} run(s) snapshotted`)
    } catch (err) {
      console.error('[jticket] harness capture failed:', err)
    }
    // Gate health's derived issues (never green, a recurring cause, caught
    // late) follow their figures on the same tick, so the sidebar number is
    // right with no page open (server/utils/gateFigures.ts).
    try {
      const d = await evaluateDerivedGateIssues()
      if (d.changed) console.log(`[jticket] gate health: ${d.changed} derived issue(s) changed`)
    } catch (err) {
      console.error('[jticket] gate health evaluation failed:', err)
    }
  }
  const captureTimer = setInterval(capture, CAPTURE_MS)
  captureTimer.unref?.()

  nitroApp.hooks.hook('close', () => {
    clearInterval(timer)
    clearInterval(captureTimer)
    awake.stop()
  })
})
