// What tracking a hand-started claude pane would make — the plugin's track
// popup and the Running page's untracked list (DOC-92).
// Query: ?socket=<HERDR_SOCKET_PATH>&pane=<pane id> (or ?session=<name>&pane=)
import { herdrSocketPath } from '@jsuite/herdr'
import { pluginSession, trackSuggestion } from '../../../utils/herdrPluginApi'

export default defineEventHandler((event) => {
  const q = getQuery(event)
  const session = pluginSession(q.socket ?? (q.session ? herdrSocketPath(String(q.session)) : ''))
  return trackSuggestion(session, String(q.pane ?? ''))
})
