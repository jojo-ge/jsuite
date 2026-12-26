import { defineEventHandler, setResponseHeader } from 'h3'

/**
 * One id per request, for log correlation: on the context for the request
 * logger (`server/utils/logger.ts`) and on the answer as `x-request-id`.
 *
 * Always minted, never taken from the request. No client of this app sends
 * one, so an inbound `x-request-id` could only be a caller's — of any length
 * and any content, written to every log line of the request. Nothing in front
 * of the app is relied on to set one; a support report quotes the id from the
 * answer, which is ours.
 */
export default defineEventHandler((event) => {
  const requestId = crypto.randomUUID()
  event.context.requestId = requestId
  setResponseHeader(event, 'x-request-id', requestId)
})
