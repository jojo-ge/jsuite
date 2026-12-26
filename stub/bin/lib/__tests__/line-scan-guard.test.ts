import { describe, expect, it } from 'vitest'
import {
  APP_ROOTS,
  checkLineRegister,
  defineLineGuard,
  APP_ROOTS_PHRASE,
  inAppRoots,
  isAppSource,
} from '../line-scan-guard.js'
import { useFixtureRepo } from './line-scan-fixtures.js'

const isVue = (file: string) => file.endsWith('.vue')

/** A guard with no register: it flags `x-` and the word after it, whole. */
const bare = defineLineGuard({
  scope: isVue,
  pattern: /x-\w+/g,
  title: 'Bare hit',
  instead: 'Do it the other way.',
})

/** A guard with a register, and a capture group: the token is the part after `x-`. */
const registered = (staleTitle = 'Register entry with nothing left') => defineLineGuard({
  scope: isVue,
  pattern: /x-(\w+)/g,
  title: 'Registered hit',
  instead: 'Register it.',
  register: { entries: [{ file: 'app/kept.vue', reason: 'the default register' }], staleTitle },
})

describe('find', () => {
  it('returns every match on every line, in source order, with a 1-based line', () => {
    expect(bare.find('x-a x-b\n\n  x-c')).toEqual([
      { line: 1, token: 'x-a' },
      { line: 1, token: 'x-b' },
      { line: 3, token: 'x-c' },
    ])
  })

  it('takes the first capture group as the token when the pattern has one', () => {
    expect(registered().find('y x-a')).toEqual([{ line: 1, token: 'a' }])
  })

  it('returns the same hits on a second call: a global pattern holds no state between scans', () => {
    expect(bare.find('x-a')).toEqual(bare.find('x-a'))
  })

  it('finds nothing in a source without the pattern', () => {
    expect(bare.find('nothing\nhere')).toEqual([])
  })
})

describe('collect', () => {
  const repo = useFixtureRepo()

  it('reads only scanned tracked files, and skips a tracked path that is not on disk', () => {
    repo.write('app/x.vue', 'x-a')
    repo.write('app/x.ts', 'x-b')
    repo.write('app/untracked.vue', 'x-c')
    expect(bare.collect(repo.dir(), ['app/x.vue', 'app/x.ts', 'app/gone.vue'])).toEqual([
      { file: 'app/x.vue', line: 1, token: 'x-a' },
    ])
  })
})

describe('isScanned', () => {
  it('is the scope it was given', () => {
    expect(bare.isScanned('app/x.vue')).toBe(true)
    expect(bare.isScanned('app/x.ts')).toBe(false)
  })
})

describe('checkLineRegister', () => {
  describe('an entry that names a file', () => {
    const entry = { file: 'app/a.vue', reason: 'r' }

    it('allows every token in its own file only', () => {
      const found = [
        { file: 'app/a.vue', line: 1, token: 'p' },
        { file: 'app/a.vue', line: 2, token: 'q' },
        { file: 'app/b.vue', line: 1, token: 'p' },
      ]
      expect(checkLineRegister(found, [entry])).toEqual({
        unregistered: [{ file: 'app/b.vue', line: 1, token: 'p' }],
        stale: [],
      })
    })

    it('names the entry once its file holds no hit', () => {
      expect(checkLineRegister([], [entry])).toEqual({ unregistered: [], stale: [{ file: 'app/a.vue' }] })
    })
  })

  describe('an entry that names tokens', () => {
    const entry = { file: 'app/a.vue', tokens: ['p', 'q'], reason: 'r' }

    it('allows a named token in its own file only', () => {
      const found = [
        { file: 'app/a.vue', line: 1, token: 'p' },
        { file: 'app/a.vue', line: 2, token: 'q' },
        { file: 'app/a.vue', line: 2, token: 'z' },
        { file: 'app/b.vue', line: 1, token: 'p' },
      ]
      expect(checkLineRegister(found, [entry])).toEqual({
        unregistered: [
          { file: 'app/a.vue', line: 2, token: 'z' },
          { file: 'app/b.vue', line: 1, token: 'p' },
        ],
        stale: [],
      })
    })

    it('names each token that has left its file, and not the ones still there', () => {
      expect(checkLineRegister([{ file: 'app/a.vue', line: 1, token: 'p' }], [entry])).toEqual({
        unregistered: [],
        stale: [{ file: 'app/a.vue', token: 'q' }],
      })
    })
  })

  describe('an entry that names tokens and an anchor', () => {
    const entry = { file: 'app/a.vue', tokens: ['p'], anchor: 'arm: p', reason: 'r' }
    const source: Record<string, string[]> = { 'app/a.vue': ['arm: p', 'other: p'] }
    const lineText = (file: string, line: number): string => source[file]?.[line - 1] ?? ''

    it('allows its token on the anchored line only, so a second site of it in the file fails', () => {
      const found = [
        { file: 'app/a.vue', line: 1, token: 'p' },
        { file: 'app/a.vue', line: 2, token: 'p' },
      ]
      expect(checkLineRegister(found, [entry], lineText)).toEqual({
        unregistered: [{ file: 'app/a.vue', line: 2, token: 'p' }],
        stale: [],
      })
    })

    it('names the entry once no anchored line holds its token, though the token stays elsewhere', () => {
      expect(checkLineRegister([{ file: 'app/a.vue', line: 2, token: 'p' }], [entry], lineText)).toEqual({
        unregistered: [{ file: 'app/a.vue', line: 2, token: 'p' }],
        stale: [{ file: 'app/a.vue', token: 'p' }],
      })
    })

    it('covers nothing without a line reader, so it fails closed', () => {
      expect(checkLineRegister([{ file: 'app/a.vue', line: 1, token: 'p' }], [entry])).toEqual({
        unregistered: [{ file: 'app/a.vue', line: 1, token: 'p' }],
        stale: [{ file: 'app/a.vue', token: 'p' }],
      })
    })
  })

  it('passes everything through an empty register', () => {
    const found = [{ file: 'app/a.vue', line: 1, token: 'p' }]
    expect(checkLineRegister(found, [])).toEqual({ unregistered: found, stale: [] })
  })
})

describe('assert', () => {
  const repo = useFixtureRepo()

  it('passes a clean tree', () => {
    repo.write('app/x.vue', 'clean')
    expect(() => bare.assert(repo.dir(), ['app/x.vue'])).not.toThrow()
  })

  it('throws the title, one line per site with its tokens grouped, and the guidance', () => {
    repo.write('app/x.vue', 'x-a x-b\n\nx-c')
    repo.write('app/y.vue', 'x-d')
    expect(() => bare.assert(repo.dir(), ['app/x.vue', 'app/y.vue'])).toThrow(new Error(
      'Bare hit:\n  app/x.vue:1 — x-a, x-b\n  app/x.vue:3 — x-c\n  app/y.vue:1 — x-d\n\nDo it the other way.',
    ))
  })

  it('uses the guard\'s own register by default', () => {
    repo.write('app/kept.vue', 'x-a')
    expect(() => registered().assert(repo.dir(), ['app/kept.vue'])).not.toThrow()
  })

  it('lets a caller pass another register', () => {
    repo.write('app/kept.vue', 'x-a')
    expect(() => registered().assert(repo.dir(), ['app/kept.vue'], [])).toThrow(new Error(
      'Registered hit:\n  app/kept.vue:1 — a\n\nRegister it.',
    ))
  })

  it('names a stale file entry by its file, under the guard\'s stale title', () => {
    repo.write('app/kept.vue', 'clean')
    expect(() => registered('Nothing left in it').assert(repo.dir(), ['app/kept.vue'])).toThrow(new Error(
      'Nothing left in it:\n  app/kept.vue',
    ))
  })

  it('names a stale token entry by its file and token', () => {
    repo.write('app/kept.vue', 'x-a')
    const entries = [{ file: 'app/kept.vue', tokens: ['a', 'gone'], reason: 'r' }]
    expect(() => registered('Nothing left in it').assert(repo.dir(), ['app/kept.vue'], entries)).toThrow(new Error(
      'Nothing left in it:\n  app/kept.vue — gone',
    ))
  })

  it('throws both parts at once, the sites first', () => {
    repo.write('app/x.vue', 'x-a')
    repo.write('app/kept.vue', 'clean')
    expect(() => registered('Nothing left in it').assert(repo.dir(), ['app/x.vue', 'app/kept.vue'])).toThrow(new Error(
      'Registered hit:\n  app/x.vue:1 — a\n\nRegister it.\n\nNothing left in it:\n  app/kept.vue',
    ))
  })
})

describe('a guard with its own find', () => {
  const repo = useFixtureRepo()

  /** Flags a line that holds a `<b>`, through a `find` of its own instead of a pattern. */
  const tagged = defineLineGuard({
    scope: isVue,
    find: source => source.split('\n').flatMap((text, i) => (text.includes('<b>') ? [{ line: i + 1, token: '<b>' }] : [])),
    title: 'Tag hit',
    instead: 'Use the other tag.',
    register: { entries: [], staleTitle: 'Nothing left' },
  })

  it('is the find it was given', () => {
    expect(tagged.find('a\n<b>')).toEqual([{ line: 2, token: '<b>' }])
  })

  it('keeps the walk, the register and the message', () => {
    repo.write('app/x.vue', '<b>')
    expect(() => tagged.assert(repo.dir(), ['app/x.vue'])).toThrow(new Error(
      'Tag hit:\n  app/x.vue:1 — <b>\n\nUse the other tag.',
    ))
    expect(() => tagged.assert(repo.dir(), ['app/x.vue'], [{ file: 'app/x.vue', tokens: ['<b>'], reason: 'kept' }])).not.toThrow()
  })
})

describe('a hit with a message of its own', () => {
  const repo = useFixtureRepo()

  /** Flags each `<b>` and `<i>`, with a message that names what to do about that site. */
  const told = defineLineGuard({
    scope: isVue,
    find: source => source.split('\n').flatMap((text, i) => [...text.matchAll(/<([bi])>/g)].map(match => ({
      line: i + 1,
      token: match[0],
      ...(match[1] === 'b' ? { message: 'drop the bold' } : {}),
    }))),
    title: 'Told hit',
    instead: 'Read each row.',
    register: { entries: [], staleTitle: 'Nothing left' },
  })

  it('carries the message through collect', () => {
    repo.write('app/x.vue', '<b>')
    expect(told.collect(repo.dir(), ['app/x.vue'])).toEqual([{ file: 'app/x.vue', line: 1, token: '<b>', message: 'drop the bold' }])
  })

  it('prints it on the site\'s row, and groups a line\'s tokens only where their message agrees', () => {
    repo.write('app/x.vue', '<b> <i> <b> <i>\n<i>')
    expect(() => told.assert(repo.dir(), ['app/x.vue'])).toThrow(new Error(
      'Told hit:\n  app/x.vue:1 — <b>, <b> — drop the bold\n  app/x.vue:1 — <i>, <i>\n  app/x.vue:2 — <i>\n\nRead each row.',
    ))
  })

  it('leaves the register to the token: a message does not change what an entry allows', () => {
    repo.write('app/x.vue', '<b>')
    expect(() => told.assert(repo.dir(), ['app/x.vue'], [{ file: 'app/x.vue', tokens: ['<b>'], reason: 'kept' }])).not.toThrow()
  })
})

describe('an entry with no reason', () => {
  const repo = useFixtureRepo()

  it('fails, though its site is still there', () => {
    repo.write('app/kept.vue', 'x-a')
    expect(() => registered().assert(repo.dir(), ['app/kept.vue'], [{ file: 'app/kept.vue', reason: '  ' }])).toThrow(new Error(
      'Register entry with no reason (write why the site stays):\n  app/kept.vue',
    ))
  })
})

describe('the app scopes', () => {
  const STORY = 'layers/ui/app/components/App/X/UIAppX.stories.ts'
  const SPEC = 'layers/ui/app/components/App/X/UIAppX.test.ts'
  const CARD = 'layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue'

  it('names the two roots once, in the words every message uses', () => {
    expect(APP_ROOTS).toEqual(['app/', 'layers/ui/app/components/App/'])
    expect(APP_ROOTS_PHRASE).toBe('in app/ or layers/ui/app/components/App/')
  })

  it.each([
    ['inAppRoots', inAppRoots],
    ['isAppSource', isAppSource],
  ] as const)('%s reads app/ and App/, and nothing else', (_, scope) => {
    expect(scope('app/app.vue')).toBe(true)
    expect(scope(CARD)).toBe(true)
    expect(scope('layers/ui/app/utils/date.ts')).toBe(false)
    expect(scope('layers/ui/app/assets/main.css')).toBe(false)
    expect(scope('server/x.ts')).toBe(false)
  })

  it('inAppRoots keeps specs and stories', () => {
    expect(inAppRoots(SPEC)).toBe(true)
    expect(inAppRoots(STORY)).toBe(true)
  })

  it('isAppSource leaves specs and stories out', () => {
    expect(isAppSource(SPEC)).toBe(false)
    expect(isAppSource(STORY)).toBe(false)
    expect(isAppSource(CARD)).toBe(true)
  })
})
