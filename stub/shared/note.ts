/**
 * The note's limits. A decision both sides enforce (ADR-0007), so it is stated
 * once: the input schemas (`server/schemas/notes/`) refuse past these, and a
 * form can count against them before it sends.
 */
export const NOTE_TITLE_MAX = 200

export const NOTE_BODY_MAX = 10_000
