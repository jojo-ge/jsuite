// System notifications as they stand: the human's settings, whether this
// jTicket sends any at all (`off` says why not — a sandbox never does), and
// the notifier app (built, building, or why it couldn't be).
import { notifierAppState } from '../../utils/notifierApp'
import { notificationsOff, readNotificationSettings } from '../../utils/notify'

export default defineEventHandler(() => {
  return { settings: readNotificationSettings(), off: notificationsOff(), app: notifierAppState() }
})
