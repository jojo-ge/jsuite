/**
 * How long to wait for the app to put a page on screen after a navigation.
 *
 * `nuxt.config.ts` sets `ssr: false`, so `page.goto()` resolves on an empty
 * shell and *nothing* is queryable until the client bundle has booted and Vue
 * has mounted the route. In dev that also waits on Vite transforming the
 * route's module graph on demand, so the first visit to a given route on a
 * freshly started dev server regularly runs past Playwright's 5s default
 * `expect` timeout — which is how a form that renders perfectly well reports
 * its controls as "element(s) not found".
 *
 * Use it on the *first* assertion after a navigation and nowhere else: once the
 * page is up, the ordinary 5s default is the right amount of patience. Kept
 * under Playwright's 30s per-test timeout so a page that genuinely never mounts
 * fails on the locator, naming what it was waiting for, rather than on the test
 * clock.
 */
export const APP_BOOT_TIMEOUT = 20_000
