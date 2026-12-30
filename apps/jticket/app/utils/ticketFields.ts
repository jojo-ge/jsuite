// What the ticket routes (POST /api/tickets, PATCH /api/tickets/:id) and the two imports (POST /api/import,
// POST /api/projects/import) refuse in a body before anything is stored.

const LIST_FIELDS = ['acceptanceCriteria', 'labels', 'blockedBy'] as const

/** Why a ticket body's list fields can't be taken ('' = they can): each one sent must be an array. */
export function ticketListProblem(body: unknown): string {
  const sent = (body ?? {}) as Record<string, unknown>
  const wrong = LIST_FIELDS.filter((f) => sent[f] !== undefined && !Array.isArray(sent[f]))
  return wrong.map((f) => `${f} must be an array`).join('; ')
}

/** Why an import's tickets can't be taken ('' = they can): the first with a bad list field, by title. An untitled one is skipped, as the imports skip it. */
export function importTicketsProblem(tickets: unknown): string {
  for (const ticket of Array.isArray(tickets) ? tickets : []) {
    const title = String(ticket?.title ?? '').trim()
    const problem = title && ticketListProblem(ticket)
    if (problem) return `ticket "${title}": ${problem}`
  }
  return ''
}
