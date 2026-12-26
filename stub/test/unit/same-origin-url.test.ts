import { describe, expect, it } from 'vitest'
import { foldSameOrigin } from '../setup/same-origin-url'

const ORIGIN = 'http://localhost:3000'

describe('foldSameOrigin', () => {
  it('folds an absolute URL on the origin to its path', () => {
    expect(foldSameOrigin(`${ORIGIN}/api/notes`, undefined, ORIGIN))
      .toEqual(['/api/notes', undefined])
  })

  it('keeps the query string and drops the fragment', () => {
    expect(foldSameOrigin(`${ORIGIN}/api/notes?page=2&size=5#top`, undefined, ORIGIN))
      .toEqual(['/api/notes?page=2&size=5', undefined])
  })

  it('folds a URL object the same way', () => {
    expect(foldSameOrigin(new URL('/api/notes/1', ORIGIN), undefined, ORIGIN))
      .toEqual(['/api/notes/1', undefined])
  })

  it('passes the init through untouched', () => {
    const init = { method: 'POST', body: '{}' }
    const [, folded] = foldSameOrigin(`${ORIGIN}/api/notes`, init, ORIGIN)
    expect(folded).toBe(init)
  })

  it('leaves a path alone', () => {
    expect(foldSameOrigin('/api/notes/1', undefined, ORIGIN)).toEqual(['/api/notes/1', undefined])
  })

  it.each([
    'https://api.example.com/api/notes',
    'http://localhost:3001/api/notes/1',
    'https://localhost:3000/api/notes/1',
    'http://127.0.0.1:3000/api/notes/1',
  ])('leaves a foreign origin alone, port and scheme included: %s', (url) => {
    expect(foldSameOrigin(url, undefined, ORIGIN)).toEqual([url, undefined])
  })

  it('leaves a protocol-relative or unparsable string alone', () => {
    expect(foldSameOrigin('//cdn.example.com/x.png', undefined, ORIGIN)).toEqual(['//cdn.example.com/x.png', undefined])
    expect(foldSameOrigin('not a url', undefined, ORIGIN)).toEqual(['not a url', undefined])
  })

  it('unfolds a Request on the origin into a path and the init the environment reads off it', () => {
    const request = new Request(`${ORIGIN}/api/notes?x=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    })

    const [input, init] = foldSameOrigin(request, undefined, ORIGIN)

    expect(input).toBe('/api/notes?x=1')
    expect(init).toMatchObject({ method: 'POST', duplex: 'half' })
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json')
    expect(init?.body).toBe(request.body)
  })

  it('lets an explicit init win over the Request it wraps', () => {
    const request = new Request(`${ORIGIN}/api/notes`, { method: 'POST', body: 'x' })

    const [input, init] = foldSameOrigin(request, { method: 'PUT', body: 'y' }, ORIGIN)

    expect(input).toBe('/api/notes')
    expect(init).toMatchObject({ method: 'PUT', body: 'y' })
    expect(init).not.toHaveProperty('duplex')
  })

  it('leaves a Request on a foreign origin alone', () => {
    const request = new Request('https://api.example.com/api/notes/1')
    const init = { method: 'GET' }
    expect(foldSameOrigin(request, init, ORIGIN)).toEqual([request, init])
  })
})
