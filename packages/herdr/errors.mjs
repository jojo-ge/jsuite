/**
 * Error with an HTTP-ish statusCode, throwable straight into an h3 handler.
 * `code` is herdr's own error code when it gave one (agent_not_ready,
 * agent_prompt_stalled, …) or ours (cli_timeout, lock_busy) — match on it,
 * not on the message text.
 */
export class HerdrError extends Error {
  constructor(message, statusCode = 502, code = undefined) {
    super(message)
    this.name = 'HerdrError'
    this.statusCode = statusCode
    this.code = code
  }
}
