// `test/setup/same-origin-fetch.ts` folds an absolute URL on the
// test window's origin back to its path, so the environment serves it
// in-process; its header carries why. These specs pin that on both fetch
// surfaces and on the app's own api instance.
import { registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery, readBody } from 'h3'
import { describe, expect, it } from 'vitest'

describe('an absolute URL on the test window origin', () => {
  it('reaches a registered endpoint through $fetch', async () => {
    registerEndpoint('/api/same-origin/ofetch', () => ({ served: 'in-process' }))

    await expect($fetch(`${window.location.origin}/api/same-origin/ofetch`))
      .resolves
      .toEqual({ served: 'in-process' })
  })

  it('reaches a registered endpoint through fetch', async () => {
    registerEndpoint('/api/same-origin/fetch', () => ({ served: 'in-process' }))

    const response = await fetch(`${window.location.origin}/api/same-origin/fetch`)

    expect(response.ok).toBe(true)
    await expect(response.json()).resolves.toEqual({ served: 'in-process' })
  })

  it('reaches a registered endpoint through a Request object, method and all', async () => {
    registerEndpoint('/api/same-origin/request', {
      method: 'POST',
      handler: async event => ({ echoed: await readBody(event) }),
    })

    const response = await fetch(new Request(`${window.location.origin}/api/same-origin/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'there' }),
    }))

    expect(response.ok).toBe(true)
    await expect(response.json()).resolves.toEqual({ echoed: { hello: 'there' } })
  })

  it('keeps the query string', async () => {
    registerEndpoint('/api/same-origin/query', event => ({ q: getQuery(event) }))

    await expect($fetch(`${window.location.origin}/api/same-origin/query?page=2&size=5`))
      .resolves
      .toEqual({ q: { page: '2', size: '5' } })
  })

  it('answers an unregistered path from the in-process app, never the network', async () => {
    // A connection refused (nothing on port 3000) or a hang (something
    // stalled there) are what the network would give; the in-process app's
    // answer is a plain 404.
    await expect($fetch(`${window.location.origin}/api/same-origin/nowhere`))
      .rejects
      .toMatchObject({ statusCode: 404 })
  })

  it('is what the app\'s own requests see: the api instance the plugin installed', async () => {
    // `apiFetch` forwards to the instance `installApiFetch` built from the
    // global `$fetch` at boot. Built before the fold, it would send this one
    // out of the process: a FetchError with no status at all.
    registerEndpoint('/api/same-origin/api-fetch', () => ({ served: 'in-process' }))

    await expect(apiFetch(`${window.location.origin}/api/same-origin/api-fetch`))
      .resolves
      .toEqual({ served: 'in-process' })
  })
})
