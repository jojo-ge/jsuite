// [[startup]]: herdr (re)started and its metadata tokens are gone. Tell jTicket,
// which re-asserts every pane's and workspace's metadata and the agent view for
// this session. Quiet: a startup hook has nobody to toast.
import { run } from '../lib/jticket.mjs'

process.exitCode = await run(
  async (api, where) => {
    await api('POST', '/api/herdr/hello', { socket: where.socket })
  },
  { quiet: true },
)
