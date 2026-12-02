// Show a jTicket URL in the jTicket tab already open, else open it — the
// plugin's open action and its Ctrl-click link handler (DOC-92).
// Body: { url } — a jticket.local URL (the retired redirect-only hosts are
// rewritten to jTicket's own paths). → { ok, via: 'tab' | 'open' }
import { openJticketUrl } from '../../utils/herdrPluginApi'

export default defineEventHandler(async (event) => {
  const body = (await readBody<{ url?: string }>(event)) ?? {}
  const raw = String(body.url ?? '')
  if (!/^https?:\/\/(jticket|jexplain|jreview|jchart)\.local(\/|$)|^https?:\/\/(localhost|127\.0\.0\.1):\d+(\/|$)/.test(raw)) {
    throw createError({ statusCode: 400, statusMessage: 'only jTicket URLs open from here' })
  }
  return openJticketUrl(raw)
})
