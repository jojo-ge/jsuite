import { ticketCopyIndex } from '../../../app/utils/planningWork'

export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const store = loadStore()
  const ticket = findByRef(store.tickets, id)
  if (!ticket) throw createError({ statusCode: 404, statusMessage: 'ticket not found' })
  const copies = ticketCopyIndex(store.tickets, store.projects).get(ticket.id)
  return withDerived(ticket, store.tickets, shareForTicket(store, ticket), ticketIsRecordOnly(store, ticket), copies)
})
