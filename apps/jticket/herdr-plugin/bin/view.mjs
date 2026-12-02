// Action `view`: cycle the Agents sidebar view (All → Needs me → This project →
// jTicket work). jTicket owns the views and remembers the last one.
import { run, toast } from '../lib/jticket.mjs'

process.exitCode = await run(async (api, where) => {
  const res = await api('POST', '/api/herdr/view', { socket: where.socket, cycle: true })
  const label = res?.message ?? (res?.view?.label ? `Agent view: ${res.view.label}` : null)
  if (label) await toast('jTicket', label)
})
