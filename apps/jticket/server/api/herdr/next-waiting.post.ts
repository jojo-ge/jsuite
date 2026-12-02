// Jump to the next pane waiting on the human in this herdr session — the
// plugin's next-waiting action (DOC-92). jTicket focuses it itself.
// Body: { socket, from? } → { target: {paneId, workspaceId, title, why} | null, count, message }
import { nextWaiting, pluginSession } from '../../utils/herdrPluginApi'

export default defineEventHandler(async (event) => {
  const body = (await readBody<{ socket?: string; from?: string }>(event)) ?? {}
  const session = pluginSession(body.socket)
  return nextWaiting(session, String(body.from ?? ''))
})
