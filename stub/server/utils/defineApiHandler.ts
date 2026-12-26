import type { EventHandler, EventHandlerRequest } from 'h3'
import type { ZodError } from 'zod'
import type { Db } from '../database'
import type { ApiHandlerContext, ApiHandlerOptions } from '../types/api'
import {
  createError,
  defineEventHandler,
  getQuery,
  getRequestPath,
  getRouterParams,
  isError,
  readBody,
} from 'h3'
import { redactQueryParamsInError } from '../../shared/utils/redactQueryParams'
import { useDrizzle } from '../database'
import { requestClock } from './clock'
import { ErrorCode, notFound, validationFailed } from './errors'
import { useRequestLogger } from './logger'

/**
 * A field's place in the request: object keys dot-joined, array indices in
 * brackets — `items[1].title`. One shape whichever layer refused, so a caller
 * can key on it.
 */
function formatIssuePath(path: readonly PropertyKey[]): string {
  let out = ''
  for (const segment of path) {
    if (typeof segment === 'number')
      out += `[${segment}]`
    else
      out += out ? `.${String(segment)}` : String(segment)
  }
  return out || '(root)'
}

function formatZodError(error: ZodError) {
  return error.issues.map(issue => ({
    path: formatIssuePath(issue.path),
    message: issue.message,
  }))
}

/**
 * The handle every Postgres read in a request goes through: the route's
 * `ctx.db`. `useDrizzle` memoizes one pool per process, so resolving it is
 * free and a route that never reads builds nothing (ADR-0005).
 */
const requestDb: () => Db = useDrizzle

/**
 * The handler as Nitro sees it: the route's own answer, not `any`. Nitro reads
 * each route's type from its default export's return
 * (`.nuxt/types/nitro-routes.d.ts`), so a typed return here is what lets a
 * client `$fetch('/api/…')` resolve to the route's `…Response` with no generic
 * and no cast. A bare `EventHandler` answers `any`, and every client read
 * would have to name the server type itself.
 */
export type ApiEventHandler<TResponse> = EventHandler<EventHandlerRequest, Promise<TResponse>>

export function defineApiHandler<TResponse, TBody = unknown, TQuery = unknown, TParams = unknown>(
  handler: (ctx: ApiHandlerContext<TBody, TQuery, TParams>) => Promise<TResponse>,
  options?: ApiHandlerOptions<TBody, TQuery, TParams>,
): ApiEventHandler<TResponse> {
  return defineEventHandler(async (event) => {
    const tag = getRequestPath(event)
    const logger = useRequestLogger(event, tag)
    // One clock per request; `now()` memoizes on first read (one request, one now).
    const clock = requestClock()

    // A segment the schema refuses names no row, so it answers as a missing row
    // does: before a body a caller could otherwise be told about.
    let params = undefined as TParams
    if (options?.params) {
      const result = options.params.safeParse(getRouterParams(event))
      if (!result.success) {
        notFound('Resource')
      }
      params = result.data
    }

    let body = undefined as TBody
    if (options?.body) {
      const raw = await readBody(event)
      const result = options.body.safeParse(raw)
      if (!result.success) {
        validationFailed(formatZodError(result.error))
      }
      body = result.data
    }

    let query = undefined as TQuery
    if (options?.query) {
      const raw = getQuery(event)
      const result = options.query.safeParse(raw)
      if (!result.success) {
        validationFailed(formatZodError(result.error))
      }
      query = result.data
    }

    try {
      return await handler({
        event,
        body,
        query,
        params,
        // Lazy: the source is a memoized singleton, so a route that never
        // touches `db` assembles nothing (ADR-0005).
        get db() {
          return requestDb()
        },
        clock,
      })
    }
    catch (err: unknown) {
      if (isError(err))
        throw err

      // Drizzle wraps a failed query as an error whose message and stack carry
      // the bound parameter values verbatim. Redact in place, before the first
      // sink: the same object goes to the logger here and rides `cause` out to
      // the nitro error hook.
      redactQueryParamsInError(err)

      logger.error(err)
      // `cause` is how the original exception survives the sanitized wrapper:
      // the error hook logs it, so a 500 reports as the real error instead of
      // collapsing into one generic "Internal Server Error".
      throw createError({
        statusCode: 500,
        statusMessage: 'Internal Server Error',
        data: { code: ErrorCode.INTERNAL },
        cause: err,
      })
    }
  })
}
