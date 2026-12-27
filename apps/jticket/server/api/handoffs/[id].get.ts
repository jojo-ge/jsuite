// The rest of a hand-off: what jTicket kept back when a hand-off that opens
// with a slash command was too long to type whole (server/utils/handoffs.ts).
// The session it was typed to reads it here — its typed part ends by saying so.
import { readHandoff } from '../../utils/handoffs'

export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const handoff = readHandoff(id)
  if (!handoff) throw createError({ statusCode: 404, statusMessage: `no hand-off is kept under ${id || '(no id)'} — the message typed into your pane was the whole of it` })
  return {
    id: handoff.id,
    note: 'This is the rest of the hand-off typed into your pane: the same message, continued. Follow it as if it had been typed there.',
    rest: handoff.rest,
  }
})
