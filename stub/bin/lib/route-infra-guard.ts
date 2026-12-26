import { defineLineGuard, type FileRegisterEntry } from './line-scan-guard.js'
import type { CheckGuard } from './guard-registry.js'

/**
 * A route takes its infrastructure from its context: `db`, the database, a
 * lazy getter over the process's one pool, and `clock`, the time, one per
 * request so that every reading of "now" in it agrees. `defineApiHandler`
 * builds both (ADR-0005). A route that builds one itself assembles a
 * dependency the wrapper already owns, in a second shape: a second clock
 * judges the request at a second instant. A register entry is a route that
 * needs something the context does not carry, with its reason. An entry whose
 * route builds nothing fails too.
 *
 * **What counts.** In a tracked `.ts` file under `server/routes/`, a call of
 * `useDrizzle` or `requestClock`, with or without arguments, and a read of
 * the wall clock through `systemClock.now(`. An import of the name alone is
 * not a call, and passes. ESLint refuses the `useDrizzle` import in a route
 * as well; this guard also catches the call however it got there.
 *
 * **What it cannot see.** A call through an alias
 * (`import { requestClock as clockFor }`), and a helper outside that folder
 * that builds one for the route.
 *
 * The walk and the message live in `bin/lib/line-scan-guard.ts`.
 */

const ROUTE_DIRS = ['server/routes/'] as const

/**
 * The routes that may still build their own. Each entry covers its whole file.
 * An entry whose route no longer calls a builder fails too.
 */
export const ROUTE_INFRA_REGISTER: readonly FileRegisterEntry[] = []

export const {
  isScanned: isRouteInfraScanned,
  find: findRouteInfra,
  collect: collectRouteInfra,
  assert: assertNoRouteInfra,
} = defineLineGuard({
  scope: file => ROUTE_DIRS.some(dir => file.startsWith(dir)) && file.endsWith('.ts'),
  // The token is the call as written, up to its parenthesis: `useDrizzle(`, `systemClock.now(`.
  pattern: /\b((?:useDrizzle|requestClock|systemClock\s*\.\s*now)\s*\()/g,
  title: 'Request infrastructure built in a route under server/routes/',
  instead: 'Take it from the handler context instead: `db` for the database and `clock` for the time '
    + '(`clock.now()`). defineApiHandler builds each once per request (ADR-0005). A route that must build '
    + 'its own is a ROUTE_INFRA_REGISTER entry in bin/lib/route-infra-guard.ts, with its reason.',
  register: {
    entries: ROUTE_INFRA_REGISTER,
    staleTitle: 'Route-infra register entry whose route builds nothing (remove it from ROUTE_INFRA_REGISTER)',
  },
})

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Route infra',
  run: ({ repoRoot, tracked }) => assertNoRouteInfra(repoRoot, tracked),
}
