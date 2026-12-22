import type { GlobalFetch } from '~/utils/api-fetch'
import { replaceApiFetchInstance } from '~/utils/api-fetch'

/**
 * The instance the plugin installed, held while a stub stands in for it.
 * `undefined` means no stub is in place.
 */
let original: GlobalFetch | null | undefined

/**
 * Swap the instance `apiFetch` forwards to for `mock`, and return the mock.
 * `test/setup/restore-api-fetch.ts` puts the plugin's instance back after each
 * test, so a stub never leaks into the next one. A second stub in one test
 * replaces the first and keeps the same original to restore.
 */
export function stubApiFetch<M>(mock: M): M {
  const previous = replaceApiFetchInstance(mock as unknown as GlobalFetch)
  if (original === undefined)
    original = previous
  return mock
}

/** Put back the instance the plugin installed, when a stub replaced it. */
export function restoreApiFetch(): void {
  if (original === undefined)
    return
  replaceApiFetchInstance(original)
  original = undefined
}
