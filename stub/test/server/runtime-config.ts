/**
 * Runtime-config seam for the plain-node server test project.
 *
 * `useRuntimeConfig()` is a Nitro auto-import. Under `environment: 'node'`
 * there is no Nitro to provide it, so the suite installs a global stub
 * ([global-setup.ts](./global-setup.ts)) whose values default to
 * `nuxt.config.ts`'s — i.e. an environment that configured nothing.
 *
 * Server code that reads config is driven per test:
 *
 * ```ts
 * stubRuntimeConfig({ databaseUrl: testDatabaseUrl() })
 * ```
 *
 * `global-setup.ts` resets it in `beforeEach`, so a test that stubs never leaks
 * into the next one and no `afterEach` is needed. This is the suite's only
 * runtime-config scheme — don't hand-swap `globalThis.useRuntimeConfig`.
 *
 * The stub takes config **values**, not `NUXT_*` strings.
 */

/** Mirrors `nuxt.config.ts`'s `runtimeConfig`. */
export interface TestRuntimeConfig {
  databaseUrl: string
  appUrl: string
}

/**
 * Keys are closed; values are not.
 *
 * A mistyped key would silently produce a vacuously green test. Values stay
 * `unknown` because a test may supply what a *broken* env-var coercion would
 * hand the code, which the declared types forbid.
 *
 * The type alone doesn't enforce this, so `stubRuntimeConfig` rejects unknown
 * keys at runtime — that check, not the type, is what fails the run.
 */
export type RuntimeConfigOverrides = { [K in keyof TestRuntimeConfig]?: unknown }

const DEFAULTS: TestRuntimeConfig = {
  databaseUrl: '',
  appUrl: '',
}

/** A fresh copy, so a caller that writes to config can't corrupt the defaults. */
function freshDefaults(): TestRuntimeConfig {
  return { ...DEFAULTS }
}

let current: TestRuntimeConfig = freshDefaults()

/** Installs the global `useRuntimeConfig` stub. Called once, from global setup. */
export function installRuntimeConfigStub(): void {
  ;(globalThis as unknown as { useRuntimeConfig: () => TestRuntimeConfig })
    .useRuntimeConfig = () => current
}

/** Overrides config for the current test. Unlisted keys keep their defaults. */
export function stubRuntimeConfig(overrides: RuntimeConfigOverrides): void {
  const unknownKeys = Object.keys(overrides).filter(key => !(key in DEFAULTS))
  if (unknownKeys.length > 0) {
    throw new Error(
      `stubRuntimeConfig: unknown config key(s) ${unknownKeys.join(', ')}. `
      + `A key that isn't in nuxt.config.ts's runtimeConfig stubs nothing, so the `
      + `test would pass without exercising what it names.`,
    )
  }
  current = { ...freshDefaults(), ...overrides } as TestRuntimeConfig
}

/** Restores the defaults. Called from global setup's `beforeEach`. */
export function resetRuntimeConfig(): void {
  current = freshDefaults()
}
