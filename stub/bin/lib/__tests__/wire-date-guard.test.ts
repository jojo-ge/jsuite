import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  NON_WIRE_FILES,
  assertNoWireDates,
  blankCommentsAndStrings,
  findWireDates,
  isWireTypeFile,
} from '../wire-date-guard.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('findWireDates', () => {
  it('finds a Date field', () => {
    expect(findWireDates('export interface A {\n  createdAt: Date\n}\n')).toEqual([{ line: 2, text: 'createdAt: Date' }])
  })

  it('finds a nullable Date, a Date array and a generic argument', () => {
    const source = 'a: Date | null\nb: null | Date\nc: Date[]\nd: Array<Date>\n'
    expect(findWireDates(source).map(h => h.line)).toEqual([1, 2, 3, 4])
  })

  it('leaves a string instant alone', () => {
    expect(findWireDates('createdAt: string\nreadAt: string | null\n')).toEqual([])
  })

  it('leaves identifiers that only contain Date alone', () => {
    const source = 'startDate: string\nDates: number\nupdateDate: CalendarDay\n$Date: string\nDate$: string\n'
    expect(findWireDates(source)).toEqual([])
  })

  it('leaves Date in a line comment, a block comment and a doc comment alone', () => {
    const source = '// a Date here\n/* and a Date */\n/**\n * Date again\n */\nx: string // not a Date\n'
    expect(findWireDates(source)).toEqual([])
  })

  it('leaves Date in a string literal alone', () => {
    expect(findWireDates('kind: \'Date\' | "Date" | `Date`\n')).toEqual([])
  })

  it('reads past an escaped quote inside a string', () => {
    expect(findWireDates('a: \'it\\\'s\'\nb: Date\n')).toEqual([{ line: 2, text: 'b: Date' }])
  })

  it('reports the code after a comment closes on the same line', () => {
    expect(findWireDates('/* note */ at: Date\n')).toEqual([{ line: 1, text: '/* note */ at: Date' }])
  })
})

describe('blankCommentsAndStrings', () => {
  it('keeps line count and columns', () => {
    const source = 'a /* x\ny */ b // z\n\'q\' c\n'
    const out = blankCommentsAndStrings(source)
    expect(out.split('\n')).toHaveLength(source.split('\n').length)
    expect(out).toHaveLength(source.length)
    expect(out.replace(/\s+/g, ' ').trim()).toBe('a b c')
  })

  it('blanks an unterminated comment or string to the end', () => {
    expect(blankCommentsAndStrings('a /* open').trim()).toBe('a')
    expect(blankCommentsAndStrings('a \'open').trim()).toBe('a')
  })
})

describe('isWireTypeFile', () => {
  it('reads a .ts file under server/types/', () => {
    expect(isWireTypeFile('server/types/groups/get.ts')).toBe(true)
  })

  it('exempts no file: the handler context and the row types are read too', () => {
    expect([...NON_WIRE_FILES.keys()]).toEqual([])
    expect(isWireTypeFile('server/types/api.ts')).toBe(true)
    expect(isWireTypeFile('server/types/models.ts')).toBe(true)
  })

  it('skips files outside server/types/ and files that are not .ts', () => {
    expect(isWireTypeFile('server/services/group.service.ts')).toBe(false)
    expect(isWireTypeFile('server/types/README.md')).toBe(false)
  })
})

describe('assertNoWireDates', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-date-guard-'))
    fs.mkdirSync(path.join(dir, 'server/types'), { recursive: true })
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('passes a wire type that says string', () => {
    fs.writeFileSync(path.join(dir, 'server/types/ok.ts'), 'export interface A { createdAt: string }\n')
    expect(() => assertNoWireDates(dir, ['server/types/ok.ts'])).not.toThrow()
  })

  it('names the file and line of a Date', () => {
    fs.writeFileSync(path.join(dir, 'server/types/bad.ts'), 'export interface A {\n  createdAt: Date\n}\n')
    expect(() => assertNoWireDates(dir, ['server/types/bad.ts'])).toThrow(/server\/types\/bad\.ts:2 — createdAt: Date/)
  })

  it('fails a Date in the handler context, which no entry exempts', () => {
    fs.writeFileSync(path.join(dir, 'server/types/api.ts'), 'export interface C { now: () => Date }\n')
    expect(() => assertNoWireDates(dir, ['server/types/api.ts'])).toThrow(/server\/types\/api\.ts:1/)
  })

  it('ignores a Date outside server/types/', () => {
    fs.mkdirSync(path.join(dir, 'server/services'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'server/services/x.ts'), 'const at: Date = new Date()\n')
    expect(() => assertNoWireDates(dir, ['server/services/x.ts'])).not.toThrow()
  })

  it('skips a tracked path that is not on disk', () => {
    expect(() => assertNoWireDates(dir, ['server/types/gone.ts'])).not.toThrow()
  })

  // No git in the unit container, so the real tree is walked by hand.
  it('is green over the real server/types/', () => {
    const files = fs.readdirSync(path.join(repoRoot, 'server/types'), { recursive: true })
      .map(String)
      .filter(f => f.endsWith('.ts'))
      .map(f => path.posix.join('server/types', f.split(path.sep).join('/')))
    expect(files.filter(isWireTypeFile)).toContain('server/types/notes/note.ts')
    expect(() => assertNoWireDates(repoRoot, files)).not.toThrow()
  })

  it('fails the note\'s response type once it says Date', () => {
    const file = 'server/types/notes/note.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain('createdAt: string')
    fs.mkdirSync(path.join(dir, 'server/types/notes'), { recursive: true })
    fs.writeFileSync(path.join(dir, file), real.replace('createdAt: string', 'createdAt: Date'))
    expect(() => assertNoWireDates(dir, [file])).toThrow(/notes\/note\.ts:\d+ — createdAt: Date/)
  })
})
