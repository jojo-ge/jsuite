// Track a hand-started claude pane (DOC-92) — never automatic, always this call:
//   { as: 'project', mode, title, repo?, scope?: 'pane'|'workspace' } — a new project
//   { as: 'ticket', ticket: 'TICK-n' }  — this pane works that ticket
//   { as: 'link', project: 'PROJ-n', scope? } — belongs to an existing project
//   { as: 'ignore' }                    — stop offering it
// plus { socket } (or { session }) and { pane }. Sessions with a known id
// (herdr's claude integration) join the ledger as source 'adopted'.
import { herdrSocketPath } from '@jsuite/herdr'
import { pluginSession, track, type TrackBody } from '../../../utils/herdrPluginApi'

export default defineEventHandler(async (event) => {
  const body = (await readBody<TrackBody & { socket?: string; session?: string }>(event)) ?? {}
  const session = pluginSession(body.socket ?? (body.session ? herdrSocketPath(body.session) : ''))
  return track(session, body)
})
