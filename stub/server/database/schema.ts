import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

/**
 * The example resource: a note with a title and a body. It belongs to nobody
 * and is not soft-deleted — a delete removes the row. Copy its shape for the
 * app's own first table, then delete it.
 *
 * Both times are stamped by the service from the request's clock (ADR-0011);
 * the database defaults only cover a row written by hand in `db-shell`.
 */
export const note = pgTable('note', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  // The list reads newest first, a page at a time.
  index('note_created_at_idx').on(table.createdAt, table.id),
])
