// Action `open-link`, run by the `jticket-link` link handler: a Ctrl-clicked
// jTicket URL is shown in the jTicket tab already open, not a new one.
import { run } from '../lib/jticket.mjs'

process.exitCode = await run(async (api, where) => {
  if (!where.clickedUrl) throw new Error('no clicked URL in the invocation')
  await api('POST', '/api/herdr/open', { url: where.clickedUrl })
})
