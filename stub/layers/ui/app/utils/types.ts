/**
 * The UI layer's own vocabulary (ADR-0004). A component takes these, never a
 * server type: the app's composables map each response into one of them
 * (`app/composables/notes/types.ts`), so a change to the wire stops at the
 * mapper and the layer never imports from `server/`.
 */

/** A note as the screens show it. */
export interface UINote {
  id: string
  title: string
  body: string
  /** ISO 8601, as the wire carries it; `formatInstant` makes it readable. */
  updatedAt: string
}
