// Keeping the Mac awake while a run is on. Nothing else stops idle sleep, and
// a machine that sleeps under a run cuts its sessions off mid-response, runs
// its test suites across hours, and counts against every stall limit, which
// read the wall clock.
//
// One `caffeinate -i -s` child while any run is on, killed when none is. `-w`
// ties it to this server's pid, so a server that dies without its shutdown
// hook leaves nothing holding the Mac awake. No `caffeinate` on the host
// (anything but macOS) → said once in the log, and nothing more.
import { spawn, type ChildProcess } from 'node:child_process'
import { IN_SANDBOX } from './sandbox'
import type { Store } from './store'

/** Whether a run is on: a project's auto mode, or a graph's run. Sessions launched by hand hold nothing awake. */
export function runIsOn(store: Pick<Store, 'projects' | 'graphs'>): boolean {
  return store.projects.some((p) => p.auto?.enabled) || store.graphs.some((g) => g.run?.enabled)
}

// ── Sleeping anyway ─────────────────────────────────────────────────────────
// caffeinate stops idle sleep only: a closed lid still sleeps the machine.

/** The plugin's timer firing this late means the machine slept: a busy server is never held up this long. */
const SLEPT_MS = 60_000
let lastBeat = 0
let wokeAt = 0

/** Called every time the plugin's timer fires, whether or not a tick is still running. */
export function noteBeat(at = Date.now()): void {
  if (lastBeat && at - lastBeat > SLEPT_MS) wokeAt = at
  lastBeat = at
}

/** When the machine last woke, in ms (0 = it hasn't slept since the server started). */
export const lastWake = (): number => wokeAt

export interface KeepAwake {
  /** Hold the assertion (`on`) or let it go. Called every tick: does nothing when it already is as asked. */
  sync(on: boolean): void
  /** Let it go, for good: the server is shutting down. */
  stop(): void
}

export function createKeepAwake(): KeepAwake {
  // A sandbox runs over a copy of real projects: it never holds the machine awake for them, engines on or not.
  let off = IN_SANDBOX
  let child: ChildProcess | null = null

  const unavailable = (err: unknown) => {
    child = null
    if (off) return
    off = true
    console.log(`[jticket] no caffeinate here (${(err as Error)?.message ?? err}) — the machine may sleep while a run is on`)
  }

  function release() {
    const held = child
    child = null
    held?.kill()
  }

  return {
    sync(on) {
      if (off || on === !!child) return
      if (!on) return release()
      try {
        const started = spawn('caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' })
        child = started
        // A missing binary is reported here, after spawn has returned.
        started.on('error', unavailable)
        // Killed by someone else: the next tick starts another.
        started.on('exit', () => {
          if (child === started) child = null
        })
        started.unref()
      } catch (err) {
        unavailable(err)
      }
    },
    stop() {
      off = true
      release()
    },
  }
}
