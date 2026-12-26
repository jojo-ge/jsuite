/**
 * A note as it crosses the wire (ADR-0012). JSON has no `Date`, so each instant
 * is the ISO string the service wrote with `toISOString()`, and the type says
 * `string`: a client reads it as declared, never wrapping it in `String()`.
 */
export interface NoteResponse {
  id: string
  title: string
  body: string
  /** ISO 8601, UTC. */
  createdAt: string
  /** ISO 8601, UTC. The same as `createdAt` until the first edit. */
  updatedAt: string
}
