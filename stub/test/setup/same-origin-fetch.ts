// Scoped test-environment accommodation — NOT a behavior change.
//
// The nuxt test environment (`@nuxt/test-utils`) answers a request in-process,
// from `registerEndpoint` handlers or a 404, only when its URL starts with
// `/`. An absolute URL falls through to the real `fetch`, even when it names
// the test window's own origin — and that origin, `http://localhost:3000`, is
// a real address inside the container. So code that builds its URL from
// `window.location.origin` leaves the process: refused at once when nothing
// listens on port 3000, and a hung boot — `Hook timed out in 10000ms`, every
// case skipped — when something accepts and stalls, which is what the main
// checkout's `pnpm dev --host` on that port can do.
//
// This folds a same-origin absolute URL back to its path before the
// environment's fetch sees it, on both surfaces the app reaches for: `fetch`
// and `$fetch` (ofetch, which `useFetch` and the app's api-fetch wrapper
// derive from at boot). A foreign origin still goes out as before.
// `test/unit/same-origin-url.test.ts` pins the fold.
import { foldSameOrigin } from './same-origin-url'

// This file may be typechecked against the server lib, where neither `window`
// nor the ofetch `$fetch` global exists, so the environment is reached through
// this narrow view of what it puts on the globals.
interface OFetchLike {
  create: (defaults: object, globalOptions?: { fetch?: typeof fetch }) => OFetchLike
}
interface EnvGlobals {
  fetch: typeof fetch
  $fetch: OFetchLike
  window: EnvGlobals & { location: { origin: string } }
}

const g = globalThis as unknown as EnvGlobals
const win = g.window
const origin = win.location.origin

const envFetch = win.fetch
const sameOriginFetch: typeof fetch = (input, init) =>
  envFetch(...foldSameOrigin(input, init, origin))

// ofetch captures its `fetch` at creation, so the instance is re-created over
// the folding one rather than patched; `create` keeps every other option the
// environment gave it. The app's `installApiFetch` derives from this global.
const sameOrigin$fetch = win.$fetch.create({}, { fetch: sameOriginFetch })

// The app reads both through the global; the window is what the environment
// populated it from, so both carry the folding pair.
for (const target of [win, g]) {
  target.fetch = sameOriginFetch
  target.$fetch = sameOrigin$fetch
}
