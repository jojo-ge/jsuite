import {
  defineEventHandler,
  getRequestHeader,
  getRequestURL,
  sendRedirect,
} from 'h3'

/**
 * Plain HTTP that reached the app through a proxy is sent to HTTPS on the
 * app's own host. The host is `appUrl` (`NUXT_APP_URL`), the one configured
 * statement of where this deployment lives, never the request's `Host`, so a
 * forged header cannot redirect anyone elsewhere. Off in a dev build: the
 * local stack's Caddy hands the app plain HTTP behind OrbStack's HTTPS.
 */
export default defineEventHandler((event) => {
  if (import.meta.dev)
    return

  const forwardedProto = getRequestHeader(event, 'x-forwarded-proto')

  // No forwarded-proto header means traffic is internal (health checks,
  // container-to-container) — pass through without redirecting.
  if (!forwardedProto)
    return

  if (forwardedProto === 'https')
    return

  const config = useRuntimeConfig()
  if (!config.appUrl)
    return

  let trustedHost: string
  try {
    trustedHost = new URL(config.appUrl).host
  }
  catch {
    return
  }

  const url = getRequestURL(event)
  return sendRedirect(event, `https://${trustedHost}${url.pathname}${url.search}`, 301)
})
