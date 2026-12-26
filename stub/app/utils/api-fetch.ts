import type { Base$Fetch } from 'nitropack/types'

/**
 * The full `$fetch` interface (`.raw`, `.create`, `.native`), which ofetch's
 * instances and `useFetch`'s `$fetch` option are typed as. Named here so the
 * global is spelled in this module alone (ADR-0015).
 */
export type GlobalFetch = typeof globalThis.$fetch

/**
 * The one way app code calls the API: `apiFetch(url, opts)`, with the typed
 * routes Nitro gives `$fetch`. It forwards to the instance the `api-fetch`
 * plugin installs ({@link installApiFetch}).
 *
 * Why not the global `$fetch` (ADR-0015): from Nuxt 4.5 `$fetch` is an
 * auto-import from `#build/fetch` that captures the global at entry, before
 * any plugin runs, so a plugin that replaces the global wraps nothing. The
 * global stays Nuxt's own, unwrapped. Every header or hook the app's own
 * requests need goes on the instance built here, in one place, and reaches
 * every read and write at once.
 *
 * A plain function: no app code uses `.raw`, `.create` or `.native`. It
 * throws when called before the plugin installs the instance, which only a
 * module-level call during boot can do.
 */
// Through `unknown`: a forwarding arrow checked against Nitro's generic
// route types exceeds the compiler's stack (TS2321); the instance it forwards
// to is the one typed `$fetch`, so callers keep the typed routes.
export const apiFetch = ((request: string, opts?: object) =>
  (installedInstance() as unknown as (request: string, opts?: object) => Promise<unknown>)(request, opts)) as unknown as Base$Fetch

let installed: GlobalFetch | null = null

function installedInstance(): GlobalFetch {
  if (!installed)
    throw new Error('apiFetch was called before the api-fetch plugin installed its instance (app/plugins/00.api-fetch.ts)')
  return installed
}

/**
 * Build the api instance from the global `$fetch` and install it for
 * {@link apiFetch}. The global is read, never assigned, so it stays
 * unwrapped: a dev-HMR re-run of the plugin builds a fresh instance on that
 * same global and replaces the old one, which leaves one layer of options,
 * never two.
 *
 * The stub's instance carries no options: there is no session and no header
 * the server reads. An app that needs one (a bearer token, a timezone) adds it
 * here, as `onRequest`.
 */
export function installApiFetch(): GlobalFetch {
  const api = globalThis.$fetch.create({})
  installed = api
  return api
}

/**
 * Swap the instance {@link apiFetch} forwards to, and return the one it
 * replaced. Specs only: the frontend suite stubs the API through it and puts
 * the original back after each test. Kept for that suite, which no spec of
 * the stub's uses yet.
 */
export function replaceApiFetchInstance(next: GlobalFetch | null): GlobalFetch | null {
  const previous = installed
  installed = next
  return previous
}
