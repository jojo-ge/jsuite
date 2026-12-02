// What a herdr pane is, to jTicket: its session, ticket, project, and the
// page to open for it — the plugin's open action (DOC-92).
// Query: ?socket=<HERDR_SOCKET_PATH>&pane=<pane id>
import { paneContext, pluginSession } from '../../utils/herdrPluginApi'

export default defineEventHandler((event) => {
  const q = getQuery(event)
  const session = pluginSession(q.socket)
  return paneContext(session, String(q.pane ?? ''))
})
