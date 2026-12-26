import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { redactQueryParams } from '../../shared/utils/redactQueryParams'

/**
 * Dev-only error funnel. The server's Nitro error hooks write through this
 * single sink so an entire session's failures land in one NDJSON file you can
 * read at leisure: `./stubapp dev-errors`.
 *
 * Disabled in production and silent on any I/O failure — logging must never
 * break a request.
 *
 * Every entry is redacted here, at the funnel, rather than at each caller: this
 * is the one place the file is written, so a sink added later cannot put bound
 * query parameters back into it.
 *
 * A line is dated by the `now` its caller hands it, never by an instant the
 * sink mints (ADR-0011): the Nitro error hook, which runs outside any handler,
 * passes `systemClock`.
 */
export interface DevErrorEntry {
  source: 'server'
  kind: string
  message: string
  stack?: string
  url?: string
  method?: string
  statusCode?: number
  meta?: Record<string, unknown>
}

function isEnabled(): boolean {
  return process.env.NODE_ENV !== 'production'
}

/** Resolved per-call so tests can redirect output via DEV_ERROR_LOG_PATH. */
function logPath(): string {
  return process.env.DEV_ERROR_LOG_PATH || resolve(process.cwd(), 'tmp/dev-errors.log')
}

/** Strips bound query parameter values from every text-bearing field. */
function redactEntry(entry: DevErrorEntry): DevErrorEntry {
  return {
    ...entry,
    message: redactQueryParams(entry.message),
    stack: entry.stack === undefined ? undefined : redactQueryParams(entry.stack),
    meta: entry.meta === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(entry.meta).map(([key, value]) => [
            key,
            typeof value === 'string' ? redactQueryParams(value) : value,
          ]),
        ),
  }
}

export function appendDevError(entry: DevErrorEntry, now: Date): void {
  if (!isEnabled())
    return
  try {
    const path = logPath()
    mkdirSync(dirname(path), { recursive: true })
    const line = JSON.stringify({ ts: now.toISOString(), ...redactEntry(entry) })
    appendFileSync(path, `${line}\n`)
  }
  catch {
    // Never let instrumentation surface as an application error.
  }
}
