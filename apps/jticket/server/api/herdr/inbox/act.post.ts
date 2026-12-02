// Do one inbox row's action (DOC-92) — only the actions the row offers.
// Body: { socket, rowId, action } → { ok, message, close }
import { actOnInbox, pluginSession } from '../../../utils/herdrPluginApi'

export default defineEventHandler(async (event) => {
  const body = (await readBody<{ socket?: string; rowId?: string; action?: string }>(event)) ?? {}
  const session = pluginSession(body.socket)
  return actOnInbox(session, String(body.rowId ?? ''), String(body.action ?? ''))
})
