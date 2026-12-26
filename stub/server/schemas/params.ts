import { z } from 'zod'

/**
 * The path segments of the app's routes, for the `params` option of
 * `defineApiHandler`. They arrive as raw strings, undecoded, and a value that
 * fails here answers 404 (`notFound`): a malformed id names no row, the same as
 * a well-formed one that is missing.
 *
 * An id column is `text`. The services mint `crypto.randomUUID()`, and the
 * seed and the factories readable slugs (`seed-note-1`), so the shape is the
 * characters they share and not a UUID.
 */
export const rowIdSchema = z.string().regex(/^[\w-]{1,128}$/)

export const idParamsSchema = z.object({ id: rowIdSchema })
