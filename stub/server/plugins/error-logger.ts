import { systemClock } from '../utils/clock'
import { reportServerError, reportServerErrorResponse } from '../utils/error-sink'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('error', (err, ctx) => {
    reportServerError(err, { path: ctx?.event?.path, method: ctx?.event?.method }, systemClock.now())
  })

  nitroApp.hooks.hook('render:response', (response, { event }) => {
    const statusCode = (response as { statusCode?: number }).statusCode
    if (statusCode && statusCode >= 500)
      reportServerErrorResponse({ path: event.path, method: event.method, statusCode }, systemClock.now())
  })
})
