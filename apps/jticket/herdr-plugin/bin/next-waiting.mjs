// Action `next-waiting`: jTicket picks the next pane waiting on you (after the
// one you're in) and focuses it itself; this only relays what it says.
import { run, toast } from '../lib/jticket.mjs'

process.exitCode = await run(async (api, where) => {
  const res = await api('POST', '/api/herdr/next-waiting', { socket: where.socket, from: where.pane })
  if (res?.message) await toast('jTicket', res.message)
})
