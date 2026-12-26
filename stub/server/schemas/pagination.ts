import { z } from 'zod'

/** The page a caller gets when they ask to page but don't say how. */
export const PAGINATION_DEFAULTS = { page: 1, limit: 20 } as const

/**
 * Merge into a domain-specific query schema to add pagination params.
 *
 * @example
 * const listThingsQuerySchema = paginationQuerySchema.extend({
 *   search: z.string().optional(),
 * });
 */
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(PAGINATION_DEFAULTS.page),
  limit: z.coerce.number().int().min(1).max(100).default(PAGINATION_DEFAULTS.limit),
})
