import { assertRequiredConfig } from '../utils/required-config'

/**
 * The boot gate.
 *
 * Nitro's `runNitroPlugins` runs at the top level of its own entry module,
 * before the server listens, and rethrows whatever a plugin throws — so
 * throwing here is a process that exits non-zero with the message on stderr:
 * a failed deploy that keeps the previous revision serving, rather than a
 * healthy-looking container that fails its first request. See
 * `server/utils/required-config.ts` for why each value is on the list.
 *
 * **`process.env.NODE_ENV` is not a runtime read here.** Rollup inlines it
 * while Nitro bundles the server, so the deployed artifact carries
 * `isProduction: true` as a literal and the production tier cannot be disarmed
 * by an image that forgets to set `NODE_ENV`. That is deliberate — a built
 * artifact *is* production. The `ENV NODE_ENV=production` line in the prod
 * stage of `Dockerfile` is still required: libraries kept out of the bundle
 * read `process.env.NODE_ENV` at runtime.
 *
 * **A prerender runs plugins too.** Nothing it emits is a server, so the
 * prerender pass is exempt; the server that actually serves requests is not.
 */
export default defineNitroPlugin(() => {
  if (import.meta.prerender)
    return

  assertRequiredConfig(useRuntimeConfig(), {
    isProduction: process.env.NODE_ENV === 'production',
  })
})
