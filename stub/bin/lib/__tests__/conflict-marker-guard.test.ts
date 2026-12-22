import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BASE_MARKER,
  DIVIDER_MARKER,
  OURS_MARKER,
  THEIRS_MARKER,
  assertNoConflictMarkers,
  findConflictHunks,
  isScannableFile,
} from '../conflict-marker-guard.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

/** Markers are assembled, never typed, so this spec cannot flag itself. */
const conflicted = (ours: string, theirs: string) =>
  `${OURS_MARKER} Updated upstream\n${ours}\n${DIVIDER_MARKER}\n${theirs}\n${THEIRS_MARKER} Stashed changes\n`

describe('findConflictHunks', () => {
  it('reports a paired hunk with its start, end and divider lines', () => {
    const [hunk, ...rest] = findConflictHunks(`intro\n${conflicted('mine', 'yours')}outro\n`)
    expect(rest).toEqual([])
    expect(hunk).toEqual({ startLine: 2, endLine: 6, dividerLines: [4] })
  })

  it('reports every hunk in a file that carries more than one', () => {
    const source = `${conflicted('a', 'b')}gap\n${conflicted('c', 'd')}`
    expect(findConflictHunks(source).map(h => h.startLine)).toEqual([1, 7])
  })

  it('counts the diff3 base marker as a divider inside a pair', () => {
    const source = `${OURS_MARKER} HEAD\nmine\n${BASE_MARKER} base\ncommon\n${DIVIDER_MARKER}\nyours\n${THEIRS_MARKER} other\n`
    expect(findConflictHunks(source)[0]?.dividerLines).toEqual([3, 5])
  })

  it('ignores an opener that never closes', () => {
    expect(findConflictHunks(`${OURS_MARKER} HEAD\nmine\n${DIVIDER_MARKER}\nyours\n`)).toEqual([])
  })

  it('ignores a closer with no opener before it', () => {
    expect(findConflictHunks(`yours\n${THEIRS_MARKER} other\n`)).toEqual([])
  })

  it('leaves a Markdown setext underline alone', () => {
    expect(findConflictHunks(`A heading\n${DIVIDER_MARKER}\n\nbody\n`)).toEqual([])
  })

  it('leaves a horizontal rule longer than the marker alone', () => {
    const rule = '='.repeat(40)
    const source = `${OURS_MARKER} HEAD\nmine\n${rule}\nyours\n${THEIRS_MARKER} other\n`
    expect(findConflictHunks(source)[0]?.dividerLines).toEqual([])
  })

  it('does not read an indented marker as a marker', () => {
    expect(findConflictHunks(`  ${OURS_MARKER} HEAD\nmine\n  ${THEIRS_MARKER} other\n`)).toEqual([])
  })

  it('reads markers written with CRLF line endings', () => {
    const source = `${OURS_MARKER} HEAD\r\nmine\r\n${DIVIDER_MARKER}\r\nyours\r\n${THEIRS_MARKER} other\r\n`
    expect(findConflictHunks(source)[0]).toEqual({ startLine: 1, endLine: 5, dividerLines: [3] })
  })

  it('finds nothing in a clean file', () => {
    expect(findConflictHunks('# Title\n\nSome prose about a <<< b and c >>> d.\n')).toEqual([])
  })
})

describe('isScannableFile', () => {
  it('reads text the corpus is made of', () => {
    for (const p of ['CLAUDE.md', 'bin/check.ts', 'app/app.vue', 'migrations/0001_x.sql', '.gitignore', 'Dockerfile', 'public/logo.svg', 'pnpm-lock.yaml'])
      expect(isScannableFile(p)).toBe(true)
  })
  it('skips bytes', () => {
    for (const p of ['docs/a.png', 'android/gradle/wrapper/gradle-wrapper.jar', 'public/favicon.ico'])
      expect(isScannableFile(p)).toBe(false)
  })
})

describe('assertNoConflictMarkers', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflict-guard-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('passes over a clean corpus', () => {
    fs.writeFileSync(path.join(dir, 'ok.md'), `Heading\n${DIVIDER_MARKER}\n\nbody\n`)
    expect(() => assertNoConflictMarkers(dir, ['ok.md'])).not.toThrow()
  })

  it('names the file and the lines when a tracked file is conflicted', () => {
    fs.writeFileSync(path.join(dir, 'register.md'), `intro\n${conflicted('kept', 'dropped')}`)
    expect(() => assertNoConflictMarkers(dir, ['register.md'])).toThrow(/register\.md:2 .* closed at line 6/s)
  })

  it('skips a tracked path that is not on disk', () => {
    expect(() => assertNoConflictMarkers(dir, ['gone.md'])).not.toThrow()
  })

  // The guard hunts for the runs it is written in terms of, so its own source
  // and this spec are the two files most likely to trip it. No git here: the
  // unit project runs in the `app` container, which has none.
  it('does not flag its own source or this spec', () => {
    const own = ['bin/lib/conflict-marker-guard.ts', 'bin/lib/__tests__/conflict-marker-guard.test.ts']
    for (const rel of own)
      expect(fs.existsSync(path.join(repoRoot, rel))).toBe(true)
    expect(() => assertNoConflictMarkers(repoRoot, own)).not.toThrow()
  })

  it('is green over the repo\'s Markdown, setext underlines and all', () => {
    const docs = fs.readdirSync(repoRoot, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
      .map(entry => path.relative(repoRoot, path.join(entry.parentPath, entry.name)).split(path.sep))
      .filter(parts => !parts.includes('node_modules') && !parts.some(part => part.startsWith('.')))
      .map(parts => parts.join('/'))
    expect(docs).toContain('README.md')
    expect(() => assertNoConflictMarkers(repoRoot, docs)).not.toThrow()
  })
})
