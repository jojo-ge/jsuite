/**
 * Boot-time assertion that the configuration the app cannot safely run without
 * is actually present.
 *
 * Every one of these lives in `runtimeConfig` with `''` as its default, which
 * is what makes a missing value invisible: Nuxt binds `NUXT_*` when it is set
 * and silently keeps the empty string when it is not. Downstream that empty
 * string does not throw — it degrades: the first query fails on a connection
 * string that names nothing, and the HTTPS redirect quietly lets plain HTTP
 * through.
 *
 * So the check moves here, ahead of the first request, and it is a startup
 * failure rather than a lazy one — a failed deploy is a signal, a booted app
 * that fails its first request is not.
 *
 * The function is pure and takes the config as an argument so it can be tested
 * without a Nitro app — `server/plugins/assert-required-config.ts` is the two
 * lines that wire it to boot.
 */

interface Requirement {
  /** The `runtimeConfig` key. */
  key: string
  /** The environment variable that binds it — what an operator actually sets. */
  env: string
  /** What breaks, silently, when it is missing. */
  why: string
}

/**
 * Required in every environment, production included. `docker-compose.yml`
 * sets it for dev, so asserting it unconditionally costs a working setup
 * nothing and catches the one case that matters — a deploy where the binding
 * did not take.
 */
export const ALWAYS_REQUIRED: readonly Requirement[] = [
  {
    key: 'databaseUrl',
    env: 'NUXT_DATABASE_URL',
    why: 'every query runs through this connection string',
  },
]

/**
 * Required only in production. Dev leaves it empty on purpose — the HTTPS
 * redirect is off in a dev build — so asserting it everywhere would break a
 * first-run checkout for no gain. In production its absence is plain HTTP
 * served where HTTPS was meant.
 */
export const PRODUCTION_REQUIRED: readonly Requirement[] = [
  {
    key: 'appUrl',
    env: 'NUXT_APP_URL',
    why: 'the origin the HTTPS redirect sends plain HTTP to; without it nothing is redirected',
  },
]

/** The subset of `runtimeConfig` this module reads. */
export type RequiredConfigSource = Record<string, unknown>

export interface CollectOptions {
  /**
   * Whether the production requirements apply. Passed in rather than read from
   * `process.env` here so the plugin owns that read and the tests do not have
   * to mutate the environment.
   */
  isProduction: boolean
}

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === ''
}

/**
 * Every reason this configuration is unsafe to boot on, as operator-readable
 * lines. Empty means the configuration is fine.
 *
 * Order is deliberate and stable: always-required first, then production-only,
 * so a deploy log reads the same way twice.
 */
export function collectConfigFailures(
  config: RequiredConfigSource,
  { isProduction }: CollectOptions,
): string[] {
  const missing = [
    ...ALWAYS_REQUIRED,
    ...(isProduction ? PRODUCTION_REQUIRED : []),
  ].filter(requirement => isBlank(config[requirement.key]))

  return missing.map(({ env, key, why }) => `${env} (runtimeConfig.${key}) is not set — ${why}`)
}

/**
 * Throws unless the configuration is safe to boot on. The message is the whole
 * point: it names every environment variable at once, so an operator fixes one
 * deploy rather than one variable per deploy.
 */
export function assertRequiredConfig(
  config: RequiredConfigSource,
  options: CollectOptions,
): void {
  const failures = collectConfigFailures(config, options)
  if (failures.length === 0)
    return

  throw new Error(
    `Refusing to start: required configuration is missing or unsafe.\n\n${
      failures.map(failure => `  - ${failure}`).join('\n')
    }\n\nSet these in the environment and start again.`,
  )
}
