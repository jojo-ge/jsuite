// System notifications' one moving part: every few seconds, read herdr's
// agents (the herdr bridge's live mirror, so no CLI call while it is up) and tell the human about the ones that have stopped to ask something
// (`blocked` — a question, a permission prompt). Everything else jTicket
// notifies about comes from the store's own saves (server/utils/notify.ts),
// with nothing polling.
//
// It also builds the notifier app ahead of the first notification, so that
// one isn't held up by a compile.
import { notifierApp } from '../utils/notifierApp'
import { notificationsOff, notifyAgents, readNotificationSettings } from '../utils/notify'
import { bridgeAgents } from '../utils/herdrBridge'

const POLL_MS = 5_000

export default defineNitroPlugin((nitroApp) => {
  const off = notificationsOff()
  if (off) return console.log(`[jticket] notifications off (${off})`)
  void notifierApp(readNotificationSettings().logo)

  let running = false
  async function poll() {
    if (running) return
    running = true
    try {
      const settings = readNotificationSettings()
      if (!settings.enabled || !settings.kinds.claude) return
      // The herdr bridge's mirror while it is connected — no CLI call — else `herdr agent list`.
      const agents = await bridgeAgents()
      notifyAgents(
        agents.map((a: Record<string, unknown>) => ({
          name: String(a.name ?? ''),
          status: String(a.agent_status ?? ''),
          title: String(a.terminal_title_stripped ?? ''),
        })),
      )
    } catch {
      // herdr isn't installed, or its session isn't running: nobody is waiting there.
    } finally {
      running = false
    }
  }

  const timer = setInterval(poll, POLL_MS)
  timer.unref?.()
  nitroApp.hooks.hook('close', () => clearInterval(timer))
})
