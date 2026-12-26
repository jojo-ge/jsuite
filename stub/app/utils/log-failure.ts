import { failureIsFault } from './failure'

/**
 * The data factories' `[label]` seam: `useQuery`, `usePaginatedQuery` and
 * `useMutation` hand it the throwable of every failure they store, and every
 * throw they catch around it.
 *
 * A fault ({@link failureIsFault}) is logged as an error; a coded refusal is
 * the server deciding, is shown to the person, and is logged as a warning. An
 * app that adds an error tracker sends the faults to it here, and only here.
 *
 * The throwable, never the resolved `RequestFailure`: its trace names the
 * endpoint, where a resolved message would group every endpoint's failures
 * together.
 *
 * A module of its own so a spec can `vi.mock` it.
 */
export function logFailure(label: string, err: unknown): void {
  if (failureIsFault(err))
    console.error(`[${label}]`, err)
  else
    console.warn(`[${label}]`, err)
}
