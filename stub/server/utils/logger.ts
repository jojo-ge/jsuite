import type { InputLogObject } from 'consola'
import type { H3Event } from 'h3'
import { consola } from 'consola'
import { getRequestURL } from 'h3'

export function useLogger(tag: string) {
  return consola.withTag(tag)
}

export function useRequestLogger(event: H3Event, tag: string) {
  // Minted by `server/middleware/requestId.ts`; never the caller's header.
  // `unknown` only where no middleware ran (a bare test event).
  const requestId = (event.context.requestId as string | undefined) ?? 'unknown'
  const url = getRequestURL(event)
  const defaults = {
    requestId,
    path: url.pathname,
    method: event.method,
  } as unknown as InputLogObject
  return consola.withTag(tag).withDefaults(defaults)
}
