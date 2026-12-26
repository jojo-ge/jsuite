import type { TypedInternalResponse } from 'nitropack/types'
import type { GlobalFetch } from '~/utils/api-fetch'
import { readSeam } from './shared/readSeam'

/**
 * What a read's mapper takes. The route's GET answer when the url names a
 * route: a literal `'/api/…'`, or a getter returning a template literal
 * (`() => `/api/notes/${apiParam(id)}``), which TypeScript keeps as the
 * template type because `url` is generic. Nitro's generated route types match
 * it to `/api/notes/:id`, and the mapper's parameter must accept that answer,
 * so a mapper that names the wrong server type does not compile.
 *
 * `Fallback` — the mapper's own parameter — when no route type reaches the
 * url: a url typed `string`, or a route whose answer is `unknown` or `any`.
 */
export type ReadAnswer<TUrl extends string, Fallback> = string extends TUrl
  ? Fallback
  : TypedInternalResponse<TUrl, unknown, 'get'> extends infer Answer
    ? unknown extends Answer ? Fallback : Answer
    : never

/**
 * Factory for single-resource read composables (ADR-0003). Wraps `useFetch`
 * with the status → loading/error and log skeleton that every
 * `useFetch<Domain>Detail` would otherwise re-implement. The read-side sibling
 * of {@link useMutation}.
 *
 * The caller owns the url, the cache key (from its domain's `keys.ts`, so a
 * mutation can name it, ADR-0002) and the optional `transform`; the factory
 * owns the loading/error contract and the `[label]` seam.
 *
 * `error` is a `RequestFailure`, the same shape {@link useMutation} stores:
 * the reason in words, and its `code` for the surfaces that tell refusals
 * apart — never the status.
 *
 * `isLoading` is the first fetch only, and a failed refresh keeps the last
 * good value: see `readSeam`, which every read factory shares.
 */
export interface UseQueryOptions<TUrl extends string, TRaw, TResult> {
  /**
   * Request URL — a string, or a getter for a reactive resource. Write it
   * inline, as a literal or a template literal, so the route's type reaches
   * the mapper. Every value placed in it goes through `apiParam`.
   */
  url: TUrl | (() => TUrl)
  /** Cache key for `useFetch`, from the domain's `keys.ts`. String or getter. */
  key: string | (() => string)
  /** Map the raw response into the view model. Omit for a passthrough. */
  transform?: (raw: ReadAnswer<TUrl, TRaw>) => TResult
  /** Tag for the `[label]` seam (`logFailure`), e.g. `'useFetchNoteDetail'`. */
  label: string
  /** Passed through to `useFetch`. */
  server?: boolean
  lazy?: boolean
  immediate?: boolean
  default?: () => TResult
}

/** The cache key as a string, whichever form the caller passed. */
function resolveKey(key: string | (() => string)) {
  return typeof key === 'function' ? key() : key
}

export function useQuery<TUrl extends string, TRaw = unknown, TResult = ReadAnswer<TUrl, TRaw>>(
  opts: UseQueryOptions<TUrl, TRaw, TResult>,
) {
  // Default to identity so useFetch always receives a concrete transform — a
  // bare `transform: undefined` collapses useFetch's data inference to `{}`.
  // Typed over `unknown` on the way in: the route check happened at the call
  // (`UseQueryOptions['transform']`), and `useFetch` cannot resolve Nitro's
  // conditional over a still-open `TUrl` here.
  const transform = (opts.transform ?? (raw => raw as unknown as TResult)) as (raw: unknown) => TResult
  const url = opts.url as string | (() => string)

  const { data, status, error: _error, refresh } = useFetch(url, {
    key: opts.key,
    transform,
    server: opts.server,
    lazy: opts.lazy,
    immediate: opts.immediate,
    default: opts.default,
    // The api instance, not the global (ADR-0015): useFetch's default is the
    // unwrapped global. The cast is to the option's declared type, the full
    // ofetch interface; useFetch only calls it.
    $fetch: apiFetch as GlobalFetch,
  })

  const states = readSeam(opts.label, () => resolveKey(opts.key), data, status, _error)

  return { data, status, ...states, refresh }
}
