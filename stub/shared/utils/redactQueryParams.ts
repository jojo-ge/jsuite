/**
 * Strips bound query parameter values out of an error before it crosses into
 * any external sink — the console or the dev error log.
 *
 * Drizzle wraps every failed query as `DrizzleQueryError`, whose message is
 * ``Failed query: <sql>\nparams: <bound values>`` — the request-supplied values
 * verbatim. That same text is the first line of `.stack`, the values are also
 * on the error structurally (`.params`), and `defineApiHandler` re-attaches the
 * original as `cause` so the error hook's log line reaches it. Every one of
 * those is an exit. The SQL text is the diagnostic worth keeping; the values
 * are whatever a caller wrote.
 *
 * The driver's own error sits under that `cause`: pg's `DatabaseError` carries
 * the row values again in `detail` (`Key (email)=(a@b.com) already exists.`,
 * `Failing row contains (…)`), and can in `where`, `hint` and `internalQuery`.
 * Those four are redacted whole. `code`, `constraint`, `table` and `column`
 * stay — they are what says *which* constraint failed, and they name no value.
 *
 * Silent on malformed input and never throws, since redaction must never
 * break the error path it is protecting.
 */

const REDACTED = '[REDACTED]'

/** The line drizzle starts the bound values on. */
const PARAMS_LINE_PREFIX = 'params:'

/** A stack frame. The trace is the run of these that closes a stack. */
const STACK_FRAME_PATTERN = /^\s+at\s/

/** How many errors to visit across `cause` chains and `AggregateError.errors`. */
const MAX_ERRORS_WALKED = 32

/**
 * pg `DatabaseError` fields that quote row values. Everything else on it —
 * `code`, `constraint`, `table`, `column`, `schema`, `severity` — is a name.
 */
const PG_VALUE_FIELDS = ['detail', 'where', 'hint', 'internalQuery'] as const

/**
 * Redacts the bound values out of any error text — a message, or a stack.
 *
 * Drops the `params:` line and everything after it, up to the trace: the run
 * of stack-frame lines that closes the text, if one does. Only that closing
 * run counts. A bound value that itself contains a frame-shaped line (a pasted
 * stack in a note's body, say) does not end the block early, because lines after it
 * that are not frames prove it was part of the value. A bare message with no
 * trace loses the lot, however many lines a JSON parameter spans.
 *
 * Line-anchored, so an incidental "params:" mid-sentence is left alone.
 * Idempotent: a redacted text redacts to itself.
 */
export function redactQueryParams(text: string): string {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.startsWith(PARAMS_LINE_PREFIX))
  if (start === -1)
    return text

  let traceStart = lines.length
  while (traceStart > start + 1 && STACK_FRAME_PATTERN.test(lines[traceStart - 1]!))
    traceStart--

  return [
    ...lines.slice(0, start),
    `${PARAMS_LINE_PREFIX} ${REDACTED}`,
    ...lines.slice(traceStart),
  ].join('\n')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Runs one assignment; a frozen or getter-only field must not stop the others. */
function attempt(assign: () => void): void {
  try {
    assign()
  }
  catch {
    // A frozen or getter-only error must not turn logging into a crash.
  }
}

/**
 * Redacts one error's own text-bearing fields, each under its own guard, so a
 * `stack` that refuses assignment does not leave `params` unredacted.
 */
function redactOwnFields(err: Record<string, unknown>): void {
  const message = typeof err.message === 'string' ? err.message : undefined
  const redactedMessage = message === undefined ? undefined : redactQueryParams(message)

  if (message !== undefined && redactedMessage !== message)
    attempt(() => { err.message = redactedMessage })

  attempt(() => {
    const stack = err.stack
    if (typeof stack !== 'string')
      return
    // A stack opens with the message. Redacting that exact slice leaves the
    // frames untouched whatever the bound values contained; the line walk is
    // the fallback for a stack that was built some other way.
    err.stack = message !== undefined && redactedMessage !== message && stack.includes(message)
      ? stack.replace(message, () => redactedMessage!)
      : redactQueryParams(stack)
  })

  // DrizzleQueryError also carries the values structurally. Keep the arity —
  // "three params" is diagnostic, the values are not.
  if (typeof err.query === 'string' && Array.isArray(err.params))
    attempt(() => { err.params = (err.params as unknown[]).map(() => REDACTED) })

  for (const field of PG_VALUE_FIELDS) {
    if (typeof err[field] === 'string' && err[field] !== REDACTED)
      attempt(() => { err[field] = REDACTED })
  }
}

/**
 * Redacts an error and every error reachable from it **in place**: the whole
 * `cause` chain, and each member of an `AggregateError`'s `errors`.
 *
 * In place, deliberately: one error object reaches several sinks — the request
 * logger here, the nitro `error` hook's console line and dev-log entry — by way of the same reference. Redacting a copy would sanitize one
 * exit and leave the others leaking.
 *
 * Returns the error it was given, for use as an expression.
 */
export function redactQueryParamsInError<T>(err: T): T {
  const seen = new Set<unknown>()
  const pending: unknown[] = [err]

  while (pending.length > 0 && seen.size < MAX_ERRORS_WALKED) {
    const current = pending.shift()
    if (!isRecord(current) || seen.has(current))
      continue
    seen.add(current)

    redactOwnFields(current)

    pending.push(current.cause)
    if (Array.isArray(current.errors))
      pending.push(...current.errors)
  }

  return err
}
