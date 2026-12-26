/**
 * The build directory of the E2E dev server.
 *
 * `bin/test-e2e` runs `nuxt dev` on the host, in the checkout whose `app`
 * container runs the other suites over the same files (the bind mount). A dev
 * server that boots rewrites the `tsconfig.*.json` files of its build
 * directory, and every Vite in the checkout reads those of `.nuxt/` through the
 * root `tsconfig.json`. Run beside a vitest suite, a vitest run that read a
 * half-written file failed: "Failed to load tsconfig '.nuxt/tsconfig.app.json':
 * EOF while parsing". So the E2E server builds into a directory of its own, and
 * `.nuxt/` has one writer, the container.
 *
 * Free of imports: `nuxt.config.ts` evaluates this before Nitro exists.
 */

/** The switch `playwright.config.ts` sets for its dev server. It holds the directory. */
export const E2E_BUILD_DIR_ENV = 'E2E_BUILD_DIR'

/** Under `.cache/`, which git ignores and no tsconfig includes. */
export const E2E_BUILD_DIR = '.cache/nuxt-e2e'
