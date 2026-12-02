// What is waiting on the human — the plugin's inbox popup (DOC-92): every
// tracked claude pane asking a question, then every run the Running page
// would badge, each with the buttons the Running page offers.
// Query: ?socket=<HERDR_SOCKET_PATH> → { rows: InboxRow[] }
import { inbox, pluginSession } from '../../../utils/herdrPluginApi'

export default defineEventHandler((event) => {
  pluginSession(getQuery(event).socket)
  return { rows: inbox() }
})
