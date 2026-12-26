/**
 * Factory for mutation composables (ADR-0001). Wraps an async thunk with the
 * loading / error / invalidate / log skeleton that every
 * `use{Create,Update,Delete,…}` composable would otherwise re-implement.
 *
 * The thunk owns request construction and response mapping; the factory owns
 * only the contract below. `invalidate` is required (ADR-0002): the mutation
 * names exactly the query keys its write dirties, through the domain's
 * `keys.ts` builders — `false` means "this write dirties no keyed query",
 * never "the caller will refresh". A caller never refreshes by hand after a
 * mutation.
 *
 * `error` is a `RequestFailure`, not the thrown value: its `message` is the
 * server's own reason, and its `issues` the fields a 422 refused. The read
 * factories store the same shape, so a GET banner and a POST banner say the
 * same thing about the same refusal.
 *
 * `optimistic` is the one thing the factory does *before* the request: a
 * callback that applies the change locally and hands back the function that
 * undoes it. The factory runs that undo only if the request throws, so the
 * control paints its own result at once and the server stays the authority.
 * No note write uses it: it is here for the first control that should not
 * wait on the server.
 *
 * `onFailure` is how a caller surfaces a failed write — a banner, a toast —
 * named once beside the call that can fail, rather than read back from
 * `error` after every `execute`. It fires on every failure `execute` stores.
 */
import { logFailure } from '~/utils/log-failure'

export type InvalidateKeys = string | string[]

/**
 * The options a domain composable hands through from its caller: how the
 * surface that holds the mutation reports a failure. Each note write takes
 * them as its last argument; the note pages read `error` instead, because
 * their banners sit beside the form that failed.
 */
export type MutationSurfaceOptions = Pick<UseMutationOptions, 'onFailure'>

export interface UseMutationOptions<TArgs extends unknown[] = unknown[], TResult = unknown> {
  /**
   * The query keys this write dirties, passed to `refreshNuxtData` once the
   * write has landed:
   * - a key / keys — for static keys (e.g. `notesListKey`)
   * - a thunk returning key(s) — when a key depends on the call; it receives
   *   `(args, result)` of the call it reconciles. Prefer `args` over a reactive
   *   id read inside the thunk: the thunk runs after the request resolves, by
   *   which time the caller may have moved that id on.
   * - `false` — this write dirties no keyed query
   *
   * Refresh-everything is unrepresentable (ADR-0002).
   */
  invalidate: false | InvalidateKeys | ((args: TArgs, result: TResult) => InvalidateKeys)
  /** Tag for the `[label]` seam (`logFailure`), e.g. `'useCreateNote'`. */
  label: string
  /**
   * Applies this write's result locally before the request goes out, and
   * returns the function that undoes it. The undo runs if, and only if, the
   * request throws. On success the guess is never unwound — `invalidate`
   * refetches over it.
   */
  optimistic?: (...args: TArgs) => () => void
  /**
   * Called with the stored `RequestFailure` whenever `execute` stores one,
   * after the optimistic undo. A callback that throws is logged under `label`.
   */
  onFailure?: (failure: RequestFailure) => void
}

export function useMutation<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
  opts: UseMutationOptions<TArgs, TResult>,
) {
  const isLoading = ref(false)
  const error = ref<RequestFailure | null>(null)
  const isError = computed(() => error.value !== null)

  async function invalidate(args: TArgs, result: TResult) {
    // `typeof !== 'boolean'` also drops a type-banned `true` smuggled in at
    // runtime — the illegal value must not refresh the world (ADR-0002).
    if (typeof opts.invalidate !== 'boolean') {
      const keys = typeof opts.invalidate === 'function' ? opts.invalidate(args, result) : opts.invalidate
      await refreshNuxtData(keys)
    }
  }

  async function execute(...args: TArgs): Promise<TResult | null> {
    isLoading.value = true
    error.value = null
    // Taken per attempt, inside the `try`, so a callback that throws is
    // reported like any other failure.
    let rollback: (() => void) | undefined
    try {
      rollback = opts.optimistic?.(...args)
      const result = await fn(...args)
      // The write landed, so the guess is now the truth: a refresh that throws
      // past this point is a stale screen, not a write to undo.
      rollback = undefined
      await invalidate(args, result)
      return result
    }
    catch (err: unknown) {
      rollback?.()
      const failure = new RequestFailure(err)
      error.value = failure
      // Logged raw, never the resolved failure: the trace names the endpoint.
      logFailure(opts.label, err)
      if (opts.onFailure) {
        try {
          opts.onFailure(failure)
        }
        catch (surfaceError: unknown) {
          logFailure(opts.label, surfaceError)
        }
      }
      return null
    }
    finally {
      isLoading.value = false
    }
  }

  return { execute, isLoading, isError, error }
}
