// Relative, not `~~/shared/…`: the unit suite imports this file without
// Nuxt's aliases (test/unit/failure.test.ts).
import type { ValidationIssue } from '../../shared/api-error'
import { ErrorCode } from '../../shared/api-error'

/**
 * What ofetch hands back when Nitro refuses a request: the reason, twice.
 * `data` is the parsed error body, and `statusMessage` is the same reason
 * hoisted onto the `FetchError` itself. What the server's error helper sent
 * beside the reason sits one level inside that body, as its own `data`.
 */
interface Refusal {
  data?: { statusMessage?: unknown, data?: unknown }
  statusMessage?: unknown
}

const ERROR_CODES: ReadonlySet<unknown> = new Set(Object.values(ErrorCode))

/**
 * What to say when a failure left nothing readable behind at all: a dropped
 * connection, an unhandled 500. The throwable's own message is never shown —
 * it is either ofetch's fetch trace or a browser string (`Failed to fetch`).
 */
export const GENERIC_FAILURE = 'That didn\'t work. Try again.'

/**
 * The refusal, in the server's own words — or {@link GENERIC_FAILURE} when it
 * had none.
 *
 * Nitro carries the human reason in `statusMessage` (`notFound('Note')` in
 * `server/utils/errors.ts` sends "Note not found"), while ofetch's `.message`
 * is the fetch trace `[GET] "/api/notes/…": 404 Not Found`, a debugging aid no
 * one should be shown. Prefer the body's copy, fall back to the hoisted one,
 * and treat a blank reason as no reason.
 *
 * Two statuses carry a `statusMessage` that is not a reason. A **422**'s is a
 * fixed label that names no field; the server's words are its `issues`, so the
 * first issue's sentence is the reason. A **5xx**'s is a status line, from the
 * pipeline's sanitized 500 or from a proxy in front of it.
 */
export function failureMessage(err: unknown): string {
  const status = failureStatus(err)
  if (status !== undefined && status >= 500)
    return GENERIC_FAILURE
  if (status === 422)
    return failureIssues(err)[0]?.message ?? GENERIC_FAILURE

  const refusal = err as Refusal | null | undefined
  for (const candidate of [refusal?.data?.statusMessage, refusal?.statusMessage]) {
    if (typeof candidate === 'string' && candidate.length > 0)
      return candidate
  }
  return GENERIC_FAILURE
}

/**
 * The HTTP status a failure came back with, if it got that far. For logs, and
 * for choosing the words above: never for a surface to branch on — that is
 * the code's job ({@link RequestFailure}).
 */
export function failureStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null)
    return undefined
  const e = err as { statusCode?: unknown, response?: { status?: unknown } }
  for (const candidate of [e.statusCode, e.response?.status]) {
    if (typeof candidate === 'number')
      return candidate
  }
  return undefined
}

/**
 * What the server's error helper sent beside the reason. The one place that
 * knows the depth: ofetch's `err.data` is the whole Nitro body
 * `{ error, url, statusCode, statusMessage, message, data }`, so a helper's
 * `data` is `err.data.data`.
 */
function refusalData(err: unknown): Record<string, unknown> {
  if (typeof err !== 'object' || err === null)
    return {}
  const data = (err as Refusal).data?.data
  return typeof data === 'object' && data !== null ? data as Record<string, unknown> : {}
}

/**
 * The refusal's `ErrorCode`. A code this client does not know reads as none,
 * because a client can be older than the server it calls. Every refusal a
 * route makes carries a code (`server/utils/errors.ts`); one made in front of
 * the routes, by a proxy, carries none.
 */
export function failureCode(err: unknown): ErrorCode | undefined {
  const { code } = refusalData(err)
  return ERROR_CODES.has(code) ? code as ErrorCode : undefined
}

/**
 * Is this failure a fault, rather than the server's decision? Yes when it
 * carries no code — a dropped connection, a proxy's bare 5xx, a route that
 * does not exist — and yes for `INTERNAL`, the server's own failure. No for
 * every other code: a coded refusal is the app deciding against the request,
 * the person is shown it, and nothing is broken. The code, never the status.
 */
export function failureIsFault(err: unknown): boolean {
  const code = failureCode(err)
  return code === undefined || code === ErrorCode.INTERNAL
}

function isIssue(entry: unknown): entry is ValidationIssue {
  if (typeof entry !== 'object' || entry === null)
    return false
  const { path, message } = entry as Record<string, unknown>
  return typeof path === 'string' && typeof message === 'string' && message.length > 0
}

/** The fields a 422 refused, in the server's order. Empty for any other failure. */
export function failureIssues(err: unknown): readonly ValidationIssue[] {
  const { issues } = refusalData(err)
  return Array.isArray(issues) ? issues.filter(isIssue) : []
}

/**
 * A failed request, in the shape a surface can render. The read and write
 * factories both store this, so a failed GET and a refused PATCH read the same.
 * Its `message` is the server's reason ({@link failureMessage}), never blank
 * and never a trace, so `{{ error.message }}` on its own is a complete banner.
 *
 * - `code` and `issues` are hoisted, so a surface branches on what the server
 *   sent and never digs at the depth it arrived at. A surface branches on the
 *   code, never the status: a status is overloaded, and a proxy answers
 *   statuses of its own with no code.
 * - `statusCode` is hoisted for logs, not for branching.
 * - `cause` is the thrown value itself, for anything the fields above don't
 *   cover (ofetch's `request`/`response`).
 */
export class RequestFailure extends Error {
  override name = 'RequestFailure'
  /** The HTTP status the failure carried, when it carried one. */
  readonly statusCode: number | undefined
  /** The server's `ErrorCode`, when it sent one this client knows. */
  readonly code: ErrorCode | undefined
  /** The fields a 422 refused. Empty for any other failure. */
  readonly issues: readonly ValidationIssue[]

  constructor(err: unknown) {
    super(failureMessage(err), { cause: err })
    this.statusCode = failureStatus(err)
    this.code = failureCode(err)
    this.issues = failureIssues(err)
  }
}

/**
 * A read factory's `error`, resolved: the failure in words, or `null` while
 * nothing has failed. One function, so the wrap cannot drift between the
 * read factories.
 */
export function toFailure(err: unknown): RequestFailure | null {
  return err ? new RequestFailure(err) : null
}
