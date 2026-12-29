// What POST /api/tickets and PATCH /api/tickets/:id refuse in a body before anything is read from it.

const LIST_FIELDS = ['acceptanceCriteria', 'labels', 'blockedBy'] as const

/** Why a ticket body's list fields can't be taken ('' = they can): each one sent must be an array. */
export function ticketListProblem(body: unknown): string {
  const sent = (body ?? {}) as Record<string, unknown>
  const wrong = LIST_FIELDS.filter((f) => sent[f] !== undefined && !Array.isArray(sent[f]))
  return wrong.map((f) => `${f} must be an array`).join('; ')
}
