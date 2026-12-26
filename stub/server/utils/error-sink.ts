import { redactQueryParams, redactQueryParamsInError } from '../../shared/utils/redactQueryParams'
import { appendDevError } from './devErrorSink'

/**
 * The crossing from an internal server error to the process-level sinks — the
 * console line and the dev error log — in one place, so redaction is a
 * property of the crossing rather than a habit each call site has to remember.
 *
 * The nitro `error` hook ([../plugins/error-logger.ts](../plugins/error-logger.ts))
 * is the only caller; it stays a thin wiring file so this stays testable in the
 * plain-node server project. The hook runs outside any handler, so it owns the
 * wall clock and hands `now` in; nothing here mints one (ADR-0011).
 */

export interface ServerErrorContext {
  path?: string
  method?: string
}

export interface ServerErrorResponseContext extends ServerErrorContext {
  statusCode: number
}

export function reportServerError(err: unknown, ctx: ServerErrorContext, now: Date): void {
  // In place: `err` is the same object the request logger already saw, so this
  // closes that exit too.
  redactQueryParamsInError(err)

  const message = err instanceof Error ? err.message : redactQueryParams(String(err))
  const stack = err instanceof Error ? err.stack : undefined
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined

  console.error('[nitro:error]', {
    url: ctx.path,
    method: ctx.method,
    message,
    stack,
    cause,
  })

  appendDevError({
    source: 'server',
    kind: 'nitro:error',
    message,
    stack,
    url: ctx.path,
    method: ctx.method,
    meta: cause === undefined ? undefined : { cause: redactQueryParams(String(cause)) },
  }, now)
}

export function reportServerErrorResponse(ctx: ServerErrorResponseContext, now: Date): void {
  console.error('[nitro:render:response]', {
    url: ctx.path,
    statusCode: ctx.statusCode,
  })

  appendDevError({
    source: 'server',
    kind: 'nitro:render:response',
    message: `${ctx.statusCode} response`,
    url: ctx.path,
    method: ctx.method,
    statusCode: ctx.statusCode,
  }, now)
}
