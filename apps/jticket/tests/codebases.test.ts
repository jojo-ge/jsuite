import { describe, expect, it } from 'vitest'
import { findKnownCodebase, knownCodebases } from '../server/utils/codebases'
import type { Store } from '../server/utils/store'

// Which codebases jTicket knows (server/utils/codebases.ts): the one rule the
// retro backlog's owners and Gate health's reports are both held to.

const store = (repos: Array<{ path: string; slug: string }>, projectRepos: string[]) =>
  ({ repos, projects: projectRepos.map((repo) => ({ repo })) }) as unknown as Store

describe('the codebases jTicket knows', () => {
  // /r/a was forgotten: only its projects still name it.
  const s = store([{ path: '/r/b', slug: 'acme/b' }], ['/r/a', '/r/b', '', '/r/a', ' ~/c '])
  const home = `${process.env.HOME}/c`

  it('are the remembered repos, then those only a project points at, each once', () => {
    expect(knownCodebases(s)).toEqual([
      { path: '/r/b', slug: 'acme/b' },
      { path: '/r/a', slug: '' },
      { path: home, slug: '' },
    ])
  })

  it.each([
    ['/r/b', '/r/b'],
    ['acme/b', '/r/b'],
    ['/r/a', '/r/a'],
    [' /r/a// ', '/r/a'],
    ['~/c/', home],
  ])('%j names one', (ref, path) => {
    expect(findKnownCodebase(s, ref)?.path).toBe(path)
  })

  it.each(['/r/nowhere', 'acme/nope', '/', '', '  ', null, undefined, 42])('%j names none', (ref) => {
    expect(findKnownCodebase(s, ref)).toBeUndefined()
  })

  it('are found under the path they are kept at, a trailing slash there included', () => {
    expect(findKnownCodebase(store([], ['/r/a/']), '/r/a')?.path).toBe('/r/a/')
    // The same path kept both ways: the exact one wins.
    expect(findKnownCodebase(store([{ path: '/r/a/', slug: '' }, { path: '/r/a', slug: 'acme/a' }], []), 'acme/a')?.path).toBe('/r/a')
  })
})
