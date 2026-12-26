/**
 * What a refusal carries across the wire. The server's error helpers
 * (`server/utils/errors.ts`) send these; the client reads them off the
 * refusal, and neither side may hold its own copy.
 */
export const ErrorCode = {
  NOT_FOUND: 'NOT_FOUND',
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INTERNAL: 'INTERNAL',
} as const
// eslint-disable-next-line ts/no-redeclare
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode]

/** One refused field of a request, as a 422 lists it. */
export interface ValidationIssue {
  /** The field's place in the document, e.g. `items[1].title`. */
  path: string
  message: string
}

/**
 * The sentence a 422 gave for one field of a form, or `undefined` when it named
 * none. A field owns its own path and every path beneath it, so a list input
 * named `items` takes `items[2]`'s sentence too. The first match wins, in the
 * server's order.
 *
 * The one place a form maps refused paths to its fields: a page asks here,
 * field by field, with the `issues` it was handed.
 */
export function fieldIssue(issues: readonly ValidationIssue[] | null | undefined, field: string): string | undefined {
  return issues?.find(issue =>
    issue.path === field
    || issue.path.startsWith(`${field}.`)
    || issue.path.startsWith(`${field}[`),
  )?.message
}
