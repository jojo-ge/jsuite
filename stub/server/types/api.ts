import type { H3Event } from 'h3'
import type { ZodType } from 'zod'
import type { Db } from '../database'
import type { Clock } from '../utils/clock'

/**
 * What a route's handler is handed (ADR-0005). The request — its event and
 * its parsed body, query and params — and the two pieces of infrastructure a
 * route needs: the database and the time. Nothing else rides here: a route
 * that needs another dependency names it in the diff that adds it here.
 */
export interface ApiHandlerContext<TBody = unknown, TQuery = unknown, TParams = unknown> {
  event: H3Event
  body: TBody
  query: TQuery
  /**
   * The route's path segments, parsed by the schema its `params` option
   * declares. `undefined` on a route that declares none.
   */
  params: TParams
  /**
   * The request's Drizzle handle. Every route needs it; sourced here instead of
   * a per-route `useDrizzle()`. Backed by a lazy getter — `useDrizzle()` is a
   * memoized singleton, so access is free.
   */
  db: Db
  /**
   * The request's clock. `now()` is memoized once per request, so every reading
   * of the time in one request agrees on a single instant. The one sanctioned
   * source of "now" — services never call `new Date()` (ADR-0011).
   */
  clock: Clock
}

export interface ApiHandlerOptions<TBody = unknown, TQuery = unknown, TParams = unknown> {
  /**
   * The route's path segments. Parsed before the body, and a value the schema
   * refuses is a 404 rather than a 422: a malformed id names no row, so it
   * answers as a missing one does (ADR-0005).
   */
  params?: ZodType<TParams>
  body?: ZodType<TBody>
  query?: ZodType<TQuery>
}
