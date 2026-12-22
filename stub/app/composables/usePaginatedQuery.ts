import type { PaginatedResponse, PaginationMeta } from '~~/server/types/pagination'
import type { ReadAnswer } from './useQuery'
import type { GlobalFetch } from '~/utils/api-fetch'
import { readSeam } from './shared/readSeam'

/**
 * What a list read's item mapper takes: the items of the page the route
 * answers, when the url's type matches a GET route. The list sibling of
 * {@link ReadAnswer}, and the url is written the same way, inline. A mapper
 * whose parameter does not accept those items does not compile.
 *
 * `Fallback` — the mapper's own parameter, unchecked — when no route type
 * reaches the url.
 */
export type ReadPageItem<TUrl extends string, Fallback> = [ReadAnswer<TUrl, never>] extends [never]
  ? Fallback
  : PageItem<ReadAnswer<TUrl, never>>

/** The items of every page envelope in `TAnswer`, or `unknown` when it holds none. */
type PageItem<TAnswer> = [EnvelopeItem<TAnswer>] extends [never] ? unknown : EnvelopeItem<TAnswer>

type EnvelopeItem<TAnswer> = TAnswer extends { data: ReadonlyArray<infer TItem>, meta: PaginationMeta } ? TItem : never

export interface UsePaginatedQueryOptions<TUrl extends string, TRaw, TItem> {
  /** Request URL, written inline so the route's type reaches the mapper. */
  url: TUrl
  /**
   * Cache key for `useFetch`, from the domain's `keys.ts` (ADR-0002). It names
   * the list, not the page: every page shares it, so a mutation that names it
   * in `invalidate` refetches the page on screen. A param that narrows the set
   * belongs in the key too, or two filtered views share one entry.
   */
  key: string
  /** Map one raw item into the view model. */
  transform: (raw: ReadPageItem<TUrl, TRaw>) => TItem
  /** Tag for the `[label]` seam (`logFailure`), e.g. `'useFetchNoteList'`. */
  label: string
  /** Items per page (default 20, the server's own default). */
  limit?: number
}

/**
 * Factory for page-at-a-time list reads (ADR-0003): prev/next over a
 * paginated route (`server/utils/pagination.ts`). The list sibling of
 * {@link useQuery}: the same states, error and `[label]` seam (`readSeam`),
 * plus the page, its `meta` and the navigation.
 *
 * The domain file owns the url, the key and the item mapper; the factory owns
 * the rest. A domain composable never maps items or logs by hand.
 */
export function usePaginatedQuery<TUrl extends string, TRaw = unknown, TItem = ReadPageItem<TUrl, TRaw>>(
  opts: UsePaginatedQueryOptions<TUrl, TRaw, TItem>,
) {
  const page = ref(1)
  const limit = ref(opts.limit ?? 20)
  const query = computed(() => ({ page: page.value, limit: limit.value }))

  // The url is widened to `string`, as in useQuery: `useFetch` cannot resolve
  // Nitro's conditional over a still-open `TUrl`. The mapper was checked at
  // the call (`UsePaginatedQueryOptions['transform']`).
  const mapItem = opts.transform as (raw: unknown) => TItem
  const { data, status, error: _error, refresh } = useFetch(opts.url as string, {
    key: opts.key,
    // A reactive `query` is watched by useFetch itself: a page change refetches.
    query,
    transform: (raw: PaginatedResponse<unknown>) => ({ items: raw.data.map(mapItem), meta: raw.meta }),
    // The api instance, not the global (ADR-0015).
    $fetch: apiFetch as GlobalFetch,
  })

  const { isLoading, isFetching, isError, error } = readSeam(opts.label, () => opts.key, data, status, _error)

  const items = computed(() => data.value?.items ?? [])
  const meta = computed(() => data.value?.meta ?? null)
  const isEmpty = computed(() => status.value === 'success' && items.value.length === 0)
  const hasNext = computed(() => meta.value?.hasNext ?? false)
  const hasPrev = computed(() => meta.value?.hasPrev ?? false)
  const totalPages = computed(() => meta.value?.totalPages ?? 0)
  const total = computed(() => meta.value?.total ?? 0)

  function next() {
    if (hasNext.value)
      page.value++
  }

  function prev() {
    if (hasPrev.value)
      page.value--
  }

  function goTo(p: number) {
    if (p >= 1 && p <= totalPages.value)
      page.value = p
  }

  return {
    items,
    meta,
    page,
    limit,
    status,
    error,
    isLoading,
    isFetching,
    isError,
    isEmpty,
    hasNext,
    hasPrev,
    totalPages,
    total,
    next,
    prev,
    goTo,
    refresh,
  }
}
