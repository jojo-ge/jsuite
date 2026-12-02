// Cycle herdr's Agents sidebar view — All → Needs me → This project →
// jTicket work → All (AGENT_VIEWS in app/utils/herdrProjection.ts, DOC-92).
// The choice is remembered per herdr session and re-applied after a restart.
// Body: { socket, cycle: true } → { view: {id, label} }
import { cycleView } from '../../utils/herdrBridge'
import { pluginSession } from '../../utils/herdrPluginApi'

export default defineEventHandler(async (event) => {
  const body = (await readBody<{ socket?: string; cycle?: boolean }>(event)) ?? {}
  const session = pluginSession(body.socket)
  if (body.cycle !== true) throw createError({ statusCode: 400, statusMessage: 'send {"socket": …, "cycle": true}' })
  return { view: await cycleView(session) }
})
