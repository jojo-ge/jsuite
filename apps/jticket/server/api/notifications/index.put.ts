// Change the notification settings: { enabled?, sound?, kinds?: { started?,
// finished?, waiting?, claude?, run? } } — whatever is left out stays.
//
// The notifier app wears the mark this browser picked on /logo (its cookie),
// so saving from the settings page is also what carries a new pick over; the
// app is rebuilt in the background when the mark changed.
import { notifierApp, notifierAppState } from '../../utils/notifierApp'
import { notificationsOff, writeNotificationSettings } from '../../utils/notify'

export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  const logo = getCookie(event, 'jticket-logo')
  const settings = writeNotificationSettings({ enabled: body.enabled, sound: body.sound, kinds: body.kinds, ...(logo ? { logo } : {}) })
  const off = notificationsOff()
  if (!off) void notifierApp(settings.logo)
  return { settings, off, app: notifierAppState() }
})
