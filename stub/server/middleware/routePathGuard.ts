import { defineEventHandler } from 'h3'

import { badRequest } from '../utils/errors'

const ENCODED_QUERY_MARK = /%3f/i

/**
 * An encoded `?` (`%3F`) in an `/api/` path is refused before any route runs.
 *
 * h3 decodes the request path before it routes, and its router cuts the path
 * at the first `?`. So `%3F` in a path segment drops every segment after it:
 * `DELETE /api/notes/<id>%3F/anything` would run the route for
 * `DELETE /api/notes/<id>`, and delete the note. The client encodes a route
 * param with `apiParam`, and vue-router hands back decoded params, so a
 * made-up link with a `?` in an id would send that request from the app
 * itself.
 *
 * No route has a `?` in a path param, so the refusal costs no real request.
 * The query is not read: there `%3F` is a value, and h3 leaves it alone. A
 * `%253F` passes too: h3 keeps `%25`, so it never becomes a `?`.
 *
 * It reads the raw request URL. `event.path` is already decoded by the time a
 * middleware runs, and no longer tells an encoded `?` from a real one.
 *
 * Named so Nitro runs it after `requestId.ts`: the refusal carries its
 * `x-request-id` like any other answer.
 */
export default defineEventHandler((event) => {
  const raw = event.node.req.originalUrl || event.node.req.url || '/'
  const queryStart = raw.indexOf('?')
  const path = queryStart === -1 ? raw : raw.slice(0, queryStart)

  if (path.startsWith('/api/') && ENCODED_QUERY_MARK.test(path))
    badRequest('Invalid path')
})
