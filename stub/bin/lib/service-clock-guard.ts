import { defineLineGuard, type FileRegisterEntry } from './line-scan-guard.js'
import type { CheckGuard } from './guard-registry.js'

/**
 * Services and server utilities take time as data: a method that stamps a row
 * or judges an instant takes `now: Date` from its caller, and never reads the
 * wall clock itself (ADR-0011, "one request, one now"). A service that minted
 * its own instant could judge a row at one instant and stamp it at another,
 * and no spec could pin it. The caller that owns the instant is a route
 * (`clock` on the handler context) or a job entry point outside these two
 * folders (a task, a Nitro plugin) that reads `systemClock`. A register entry
 * is a file that may still mint "now", with its reason; the clock module, the
 * seam itself, is one.
 *
 * **What counts.** In a tracked `.ts` file under `server/services/` or
 * `server/utils/`, specs excluded: a `new Date()` with an empty argument list,
 * however it is spaced; a `new Date` with no argument list at all; and
 * `new Date(Date.now())`, the same instant spelled the long way. A comment
 * counts too, as it does for the acceptance grep (`grep "new Date()"`): name
 * the wall clock in prose instead.
 *
 * **What it does not count.** A date built from a value (`new Date(row.at)`,
 * `new Date(now.getTime() - MAX_AGE_MS)`, `new Date(Date.UTC(…))`), and bare
 * `Date.now()` epoch arithmetic. The last is a choice: epoch arithmetic reads
 * the wall clock for a duration or a cache key, which neither stamps a row nor
 * judges a rule. A use that does judge a rule takes `now` from its caller, or,
 * outside a request, reads `systemClock.now()` at its own entry point.
 *
 * Nor does it see a `systemClock.now()` call. That is the seam, read by name,
 * so a reviewer can see it; in a service it is still the wrong source, since
 * the caller owns the instant. It does not see a `Date` reached through an
 * alias either.
 *
 * The walk and the message live in `bin/lib/line-scan-guard.ts`.
 */

const SCANNED_ROOTS = ['server/services/', 'server/utils/'] as const

/**
 * The files that may still mint "now". Each entry covers its whole file. An
 * entry whose file no longer mints fails too.
 */
export const SERVICE_CLOCK_REGISTER: readonly FileRegisterEntry[] = [
  {
    file: 'server/utils/clock.ts',
    reason: 'The clock seam itself: `systemClock` and `requestClock` are the adapters that read the wall '
      + 'clock, and every "now" that stamps a row or judges a rule goes through one of them (ADR-0011).',
  },
]

export const {
  isScanned: isServiceClockScanned,
  find: findServiceClock,
  collect: collectServiceClock,
  assert: assertNoServiceClock,
} = defineLineGuard({
  scope: file => SCANNED_ROOTS.some(root => file.startsWith(root)) && file.endsWith('.ts') && !file.endsWith('.test.ts'),
  // The token is the construction as written: `new Date()`, `new Date ( )`,
  // `new Date(Date.now())`, or a bare `new Date` that no `(` follows.
  pattern: /\bnew\s+Date\b(?:\s*\(\s*(?:Date\.now\(\s*\)\s*)?\)|(?!\s*\())/g,
  title: 'The current instant minted in server/services/ or server/utils/',
  instead: 'Take it from the caller instead: a `now: Date` parameter. A route passes `clock.now()` '
    + 'from its handler context; a job entry point '
    + 'outside these folders passes `systemClock.now()`. Never default `now` to the wall clock. A file that must '
    + 'read the wall clock itself is a SERVICE_CLOCK_REGISTER entry in bin/lib/service-clock-guard.ts, with its reason.',
  register: {
    entries: SERVICE_CLOCK_REGISTER,
    staleTitle: 'Service-clock register entry whose file mints nothing (remove it from SERVICE_CLOCK_REGISTER)',
  },
})

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Service clock',
  run: ({ repoRoot, tracked }) => assertNoServiceClock(repoRoot, tracked),
}
