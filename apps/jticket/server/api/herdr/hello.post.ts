// The jticket herdr plugin's startup hook (DOC-92): herdr (re)started, and it
// forgets every token and view on a restart — send them all again.
// Body: { socket } — the plugin's HERDR_SOCKET_PATH. → { ok, session, reasserted }
import { reassert } from '../../utils/herdrBridge'
import { pluginSession } from '../../utils/herdrPluginApi'

export default defineEventHandler(async (event) => {
  const body = (await readBody<{ socket?: string }>(event)) ?? {}
  const session = pluginSession(body.socket)
  const reasserted = await reassert(session)
  return { ok: true, session, reasserted }
})
