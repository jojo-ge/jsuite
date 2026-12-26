import type { AsyncDataRequestStatus } from '#app'
import type { Ref } from 'vue'
import { logFailure } from '~/utils/log-failure'
import { keepLastGoodOnError } from './keepLastGoodOnError'

/**
 * What every read factory adds on top of `useFetch`, written once so the
 * factories cannot drift apart: the last good value kept through a failed
 * refresh, the raw failure logged under the read's `label`, and the states a
 * surface renders from.
 *
 * - `isLoading` — the first fetch is out and nothing is held yet. A refresh
 *   (a mutation's `invalidate`, a page change) leaves it false, so the screen
 *   keeps what it shows instead of blanking under a loading message.
 * - `isFetching` — any fetch is out, a refresh included.
 * - `isError` / `error` — the last fetch failed, as a `RequestFailure`. `data`
 *   may still hold the last good value: a surface that has data shows it, with
 *   the failure beside it.
 */
export function readSeam<T>(
  label: string,
  key: () => string,
  data: Ref<T>,
  status: Ref<AsyncDataRequestStatus>,
  rawError: Ref<unknown>,
) {
  keepLastGoodOnError(key, data, status)

  // Raw, not the resolved failure: the trace names the endpoint.
  watch(rawError, (err) => {
    if (err)
      logFailure(label, err)
  })

  return {
    isLoading: computed(() => status.value === 'pending' && (data.value === null || data.value === undefined)),
    isFetching: computed(() => status.value === 'pending'),
    isError: computed(() => status.value === 'error'),
    error: computed(() => toFailure(rawError.value)),
  }
}
