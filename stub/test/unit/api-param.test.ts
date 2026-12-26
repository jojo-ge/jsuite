// A value from a route param, placed in an API URL, stays one path segment.
import { describe, expect, it } from 'vitest'
import { apiParam } from '../../app/utils/api-param'

describe('apiParam', () => {
  it('leaves a plain id as it is', () => {
    expect(apiParam('seed-note-1')).toBe('seed-note-1')
  })

  it('encodes a slash, a question mark and a hash, so the request keeps its path', () => {
    expect(`/api/notes/${apiParam('a/b?c#d')}`).toBe('/api/notes/a%2Fb%3Fc%23d')
    expect(new URL(`/api/notes/${apiParam('../x')}`, 'http://app.test').pathname).toBe('/api/notes/..%2Fx')
  })

  it('escapes a lone dot or two twice, which the URL parser would otherwise drop', () => {
    expect(apiParam('..')).toBe('%252E%252E')
    expect(new URL(`/api/notes/${apiParam('..')}`, 'http://app.test').pathname).toBe('/api/notes/%252E%252E')
  })
})
