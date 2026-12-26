// The dev server is reached through Caddy on the checkout's `.local` host, and
// accepts it, and every name under it, because nuxt.config.ts lists the host
// with Vite's leading dot in `server.allowedHosts`.
// `.env` names the checkout's address as APP_URL, a URL with its scheme: the
// config takes the URL's host, not the URL, which would never match a request.
import { afterEach, describe, expect, it, vi } from 'vitest'

// Loaded by path, so the type checker doesn't pull the config into this
// project, which lacks Nuxt's `defineNuxtConfig` global; the test stubs it.
const CONFIG = '../../nuxt.config'

async function configWith(appUrl: string | undefined) {
  vi.resetModules()
  vi.stubGlobal('defineNuxtConfig', (config: unknown) => config)
  vi.stubEnv('APP_URL', appUrl)
  const { default: config } = await import(/* @vite-ignore */ CONFIG)
  return config as { vite: { server: { allowedHosts: string[] } } }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('nuxt.config allowedHosts', () => {
  it('accepts the host of the URL .env names as APP_URL, and every name under it', async () => {
    expect((await configWith('https://brain.local')).vite.server.allowedHosts).toEqual(['.brain.local'])
  })

  it('accepts no extra host when APP_URL is unset', async () => {
    expect((await configWith(undefined)).vite.server.allowedHosts).toEqual([])
  })
})
