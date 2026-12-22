import type { AsyncDataRequestStatus } from '#app'
import type { Ref } from 'vue'
import { watch } from 'vue'

/**
 * Stale-on-error, per key.
 *
 * Nuxt's `useAsyncData` resets `data` to `default` when a run fails, so a
 * refresh that dies on a network blip takes the value the person is looking at
 * with it. Every refresh path does this: a mutation's own invalidate, a global
 * `refreshNuxtData()`, a page change.
 *
 * This puts the last successfully fetched value back the moment the status
 * flips to `error`, so `data` is the last good value and `status` / `error`
 * still say what went wrong. Sync flush so no watcher downstream ever sees the
 * default in between: Nuxt writes `data` then `status` in one synchronous
 * block.
 *
 * Keyed on the resource, not the composable instance: a key that has never
 * succeeded keeps Nuxt's own behaviour (the default), and a failed first fetch
 * for a *new* key does not pass the previous key's value off as its own.
 */
export function keepLastGoodOnError<T>(
  key: () => string,
  data: Ref<T>,
  status: Ref<AsyncDataRequestStatus>,
) {
  let lastGood: { key: string, value: T } | undefined
  watch([status, key], ([s, k], [prevS, prevK]) => {
    // `clearNuxtData` puts the entry back to `idle`: what it held is gone on
    // purpose, and a failed read after it must not bring that value back.
    if (s === 'idle') {
      lastGood = undefined
      return
    }
    // The read has just failed: put back what the key last held.
    if (s === 'error' && (prevS !== 'error' || prevK !== k)) {
      if (lastGood && lastGood.key === k)
        data.value = lastGood.value
      return
    }
    if (s === 'success')
      lastGood = { key: k, value: data.value }
  }, { flush: 'sync', immediate: true })
}
