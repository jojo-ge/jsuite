// Send one test notification now, whatever the settings say, and answer how
// it went: { ok, via: app|osascript|none, why }. The first one ever makes
// macOS ask whether jTicket may send notifications — this waits a minute on
// that prompt, where an ordinary notification gives up after seconds and
// falls back to osascript.
import { TEST_NOTICE } from '../../../app/utils/notifications'
import { notifierAppState } from '../../utils/notifierApp'
import { deliver, readNotificationSettings, writeNotificationSettings } from '../../utils/notify'

export default defineEventHandler(async (event) => {
  // The mark this browser wears is the one the notifier app should (see index.put.ts).
  const logo = getCookie(event, 'jticket-logo')
  const settings = logo && logo !== readNotificationSettings().logo ? writeNotificationSettings({ logo }) : readNotificationSettings()
  const delivery = await deliver(TEST_NOTICE, settings, 60)
  return { ...delivery, app: notifierAppState() }
})
