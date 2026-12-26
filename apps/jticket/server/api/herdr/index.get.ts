// Herdr's current shape, for the boards' dispatch buttons and live session
// status: is it reachable, which workspaces/tabs exist (the client matches
// workspace labels against project titles), and — from the herdr bridge's
// mirror (DOC-92) — every claude session jTicket tracks with its live status
// and place, the claude panes it doesn't, and how the bridge is.
//
// While the bridge is connected to the dispatch session this reads no CLI at
// all; otherwise it falls back to herdrState() (~5s cache over CLI reads).
// `backend` says which herdr that is: the `cli`, or the Herdr `app`
// (JTICKET_HERDR_BACKEND) — there the bridge is off, so `sessions` and
// `untracked` are empty and the shape always comes from herdrState().
import { herdrBackend, herdrSessionName } from '@jsuite/herdr'
import { mirrorWorkspaces } from '../../../app/utils/herdrMirror'
import { untrackedPanes } from '../../../app/utils/herdrProjection'
import { bridgeStatus, joinedPanes, ledgerMap, liveMirrors, mirrorOf, readLinks } from '../../utils/herdrBridge'

export default defineEventHandler(async (event) => {
  const force = !!getQuery(event).force
  const own = mirrorOf(herdrSessionName())
  const base = own ? { available: true, workspaces: mirrorWorkspaces(own) } : await herdrState(force)
  const ledger = ledgerMap()
  const links = readLinks()
  const sessions = joinedPanes()
    .filter((j) => j.tracked && j.pane.agent)
    .map((j) => ({
      sessionId: j.sessionId,
      session: j.session,
      paneId: j.pane.paneId,
      workspaceId: j.pane.workspaceId,
      tabId: j.pane.tabId,
      agent: j.pane.name,
      status: j.pane.status,
      role: j.row?.role ?? (j.adopted ? 'adopted' : ''),
      ticketKey: j.ticketKey,
      projectKey: j.projectKey,
      adopted: j.adopted,
    }))
  const untracked = liveMirrors().flatMap((m) => untrackedPanes(m, ledger, links))
  return { ...base, backend: herdrBackend(), sessions, untracked, bridge: bridgeStatus() }
})
