// Action `open`: show the focused pane's ticket (or project) in the jTicket tab
// already open in the browser. jTicket decides what the pane is and which URL.
import { qs, run, toast } from '../lib/jticket.mjs'

process.exitCode = await run(async (api, where) => {
  const info = await api('GET', `/api/herdr/context${qs({ socket: where.socket, pane: where.pane })}`)
  if (!info?.url) {
    await toast('jTicket', info?.message ?? "This pane isn't jTicket work — “jTicket: track this session” adopts it")
    return
  }
  await api('POST', '/api/herdr/open', { url: info.url })
})
