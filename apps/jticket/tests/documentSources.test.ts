import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  checkSources,
  cleanNoSourcesReason,
  cleanSource,
  cleanSources,
  codeSourceLabel,
  wellFormedSources,
  sendsSourceFields,
  shortCommit,
  sourceFieldsFrom,
  type SourcedDocument,
} from '@jsuite/documents/sources'
import { readDoc, setDocSources } from '@jsuite/documents/store'

const SHA = '8eed464a1b2c3d4e5f60718293a4b5c6d7e8f901'

describe('cleanSource — web sources', () => {
  it('keeps a URL with its title and note', () => {
    expect(cleanSource({ kind: 'web', url: 'https://nuxt.com/docs', title: ' Nuxt docs ', note: 'layers' })).toEqual({
      source: { kind: 'web', url: 'https://nuxt.com/docs', title: 'Nuxt docs', note: 'layers' },
    })
  })
  it('infers the kind from a url', () => {
    expect(cleanSource({ url: 'http://example.com/a', title: 'A' })).toEqual({ source: { kind: 'web', url: 'http://example.com/a', title: 'A' } })
  })
  it('refuses a web source with no url, no title, a non-URL, or a non-http scheme', () => {
    expect(cleanSource({ kind: 'web', title: 'x' }).error).toMatch(/needs a `url`/)
    expect(cleanSource({ url: 'https://x.dev/a' }).error).toMatch(/needs a `title`/)
    expect(cleanSource({ url: 'not a url', title: 'x' }).error).toMatch(/is not a URL/)
    expect(cleanSource({ url: 'javascript:alert(1)', title: 'x' }).error).toMatch(/http or https/)
  })
  it('refuses an over-long value rather than cutting it', () => {
    expect(cleanSource({ url: `https://x.dev/${'a'.repeat(2100)}`, title: 'x' }).error).toMatch(/url is \d+ characters; at most 2000/)
  })
})

describe('cleanSource — code sources', () => {
  it('keeps a path, line and commit', () => {
    expect(cleanSource({ kind: 'code', path: 'apps/jticket/x.ts', line: 12, commit: SHA, note: 'the guard' })).toEqual({
      source: { kind: 'code', path: 'apps/jticket/x.ts', line: 12, commit: SHA, note: 'the guard' },
    })
  })
  it('infers the kind from a path and reads a range as endLine, from line or lines', () => {
    expect(cleanSource({ path: 'a.ts', line: 3, endLine: 9, commit: 'abc1234' }).source).toEqual({
      kind: 'code', path: 'a.ts', line: 3, endLine: 9, commit: 'abc1234',
    })
    expect(cleanSource({ path: 'a.ts', line: '3-9', commit: 'abc1234' }).source).toMatchObject({ line: 3, endLine: 9 })
    expect(cleanSource({ path: 'a.ts', line: '7', commit: 'abc1234' }).source).toMatchObject({ line: 7 })
    expect(cleanSource({ path: 'a.ts', line: 5, endLine: 5, commit: 'abc1234' }).source).not.toHaveProperty('endLine')
  })
  it('refuses a code source with no commit', () => {
    expect(cleanSource({ path: 'a.ts', line: 1 }).error).toMatch(/a\.ts needs a `commit`/)
    expect(cleanSource({ path: 'a.ts', line: 1, commit: 'two words' }).error).toMatch(/one word/)
  })
  it('refuses a code source with no line, a bad range, or one that runs backwards', () => {
    expect(cleanSource({ path: 'a.ts', commit: SHA }).error).toMatch(/needs a `line`/)
    expect(cleanSource({ path: 'a.ts', line: 0, commit: SHA }).error).toMatch(/needs a `line`/)
    expect(cleanSource({ path: 'a.ts', line: '1-x', commit: SHA }).error).toMatch(/must read like/)
    expect(cleanSource({ path: 'a.ts', line: 9, endLine: 3, commit: SHA }).error).toMatch(/ends \(line 3\) before it starts/)
    expect(cleanSource({ path: 'a.ts', line: '3-9', endLine: 12, commit: SHA }).error).toMatch(/send one or the other/)
  })
  it('refuses a path that is not repo-relative', () => {
    expect(cleanSource({ path: '/Users/me/x.ts', line: 1, commit: SHA }).error).toMatch(/relative to the repo root/)
    expect(cleanSource({ path: '../other/x.ts', line: 1, commit: SHA }).error).toMatch(/relative to the repo root/)
  })
})

describe('cleanSource — neither kind', () => {
  it('refuses an entry with no url and no path, a non-object, or an unknown kind', () => {
    expect(cleanSource({ title: 'Somewhere' }).error).toMatch(/no `url` and no `path`/)
    expect(cleanSource('https://x.dev').error).toMatch(/must be an object/)
    expect(cleanSource({ kind: 'book', url: 'https://x.dev', title: 'x' }).error).toMatch(/unknown kind "book"/)
  })
})

describe('cleanSources', () => {
  it('reads absent as none, and names the malformed entry', () => {
    expect(cleanSources(undefined)).toEqual({ sources: [] })
    expect(cleanSources(null)).toEqual({ sources: [] })
    expect(cleanSources({}).error).toBe('sources must be an array')
    const r = cleanSources([{ url: 'https://ok.dev', title: 'OK' }, { path: 'a.ts', line: 1 }])
    expect(r.error).toMatch(/^sources\[1\]: code source a\.ts needs a `commit`/)
  })
})

describe('checkSources', () => {
  it('accepts one valid source', () => {
    expect(checkSources({ sources: [{ kind: 'web', url: 'https://ok.dev', title: 'OK' }] })).toEqual({ ok: true })
    expect(checkSources({ sources: [{ kind: 'code', path: 'a.ts', line: 1, commit: SHA }] })).toEqual({ ok: true })
  })
  it('accepts a real reason when there are no sources', () => {
    expect(checkSources({ noSourcesReason: 'Written from the operator’s own measurements in this session.' })).toEqual({ ok: true })
    expect(checkSources({ sources: [], noSourcesReason: 'Nothing published covers this yet.' })).toEqual({ ok: true })
  })
  it('rejects an empty list with no reason, saying why', () => {
    for (const doc of [{}, { sources: [] }, { sources: [], noSourcesReason: '   ' }, null]) {
      const v = checkSources(doc)
      expect(v.ok).toBe(false)
      expect(v.why).toMatch(/no sources and no reason/)
    }
  })
  it('rejects a placeholder reason, saying why', () => {
    for (const reason of ['n/a', 'N/A', 'none', 'None.', 'todo', 'TODO!', 'tbd', '-', '...', 'see above', 'TODO: later', 'TBD for now']) {
      const v = checkSources({ sources: [], noSourcesReason: reason })
      expect(v.ok, reason).toBe(false)
      expect(v.why, reason).toMatch(/placeholder|no words/)
    }
  })
  it('reads a reason in any script, and one that merely starts with "none"', () => {
    expect(checkSources({ noSourcesReason: 'Измерено вручную на этой машине.' })).toEqual({ ok: true })
    expect(checkSources({ noSourcesReason: 'None of the vendor docs are public yet.' })).toEqual({ ok: true })
  })
  it('rejects a one-word reason, saying why', () => {
    const v = checkSources({ noSourcesReason: 'internal' })
    expect(v).toEqual({ ok: false, why: expect.stringMatching(/is one word/) })
  })
  it('rejects a malformed stored source, naming it', () => {
    const v = checkSources({ sources: [{ path: 'a.ts', line: 1 }], noSourcesReason: 'Fine without them, honestly.' })
    expect(v).toEqual({ ok: false, why: expect.stringMatching(/^sources\[0\]: .*commit/) })
  })
})

describe('display', () => {
  it('labels a code source as path:line @ commit, a range with its end', () => {
    expect(codeSourceLabel({ kind: 'code', path: 'a.ts', line: 4, commit: SHA })).toBe('a.ts:4 @ 8eed464')
    expect(codeSourceLabel({ kind: 'code', path: 'a.ts', line: 4, endLine: 8, commit: 'main' })).toBe('a.ts:4-8 @ main')
    expect(shortCommit('abc1234')).toBe('abc1234')
  })
  it('shows only the well-formed entries of a hand-edited document', () => {
    expect(wellFormedSources({ sources: [{ url: 'https://ok.dev', title: 'OK' }, { path: 'a.ts' }, 7] })).toEqual([
      { kind: 'web', url: 'https://ok.dev', title: 'OK' },
    ])
    expect(wellFormedSources({})).toEqual([])
  })
})

describe('sourceFieldsFrom', () => {
  it('knows when a body sends either field', () => {
    expect(sendsSourceFields({})).toBe(false)
    expect(sendsSourceFields({ sources: [] })).toBe(true)
    expect(sendsSourceFields({ noSourcesReason: null })).toBe(true)
  })
  const existing = { sources: [{ kind: 'web', url: 'https://old.dev', title: 'Old' }], noSourcesReason: 'Kept from before.' }
  it('keeps what the document had for a field the body leaves out', () => {
    expect(sourceFieldsFrom({}, existing)).toEqual({ fields: existing })
    expect(sourceFieldsFrom({ noSourcesReason: null }, existing)).toEqual({ fields: { sources: existing.sources } })
  })
  it('replaces and clears what the body sends', () => {
    expect(sourceFieldsFrom({ sources: [] }, existing)).toEqual({ fields: { noSourcesReason: 'Kept from before.' } })
    expect(sourceFieldsFrom({ sources: [], noSourcesReason: '' }, existing)).toEqual({ fields: {} })
  })
  it('leaves both out of a document that never had them', () => {
    const body: SourcedDocument & { title: string } = { title: 'x' }
    expect(sourceFieldsFrom(body)).toEqual({ fields: {} })
  })
  it('errors on a malformed source or a non-string reason', () => {
    expect(sourceFieldsFrom({ sources: [{}] }).error).toMatch(/^sources\[0\]/)
    expect(sourceFieldsFrom({ noSourcesReason: 4 }).error).toBe('noSourcesReason must be a string')
    expect(cleanNoSourcesReason('  ')).toBeUndefined()
  })
})

// JSUITE_DATA_DIR points at a throwaway dir per worker (vitest.config.ts).
describe('setDocSources', () => {
  const DIR = join(process.env.JSUITE_DATA_DIR!, 'jexplain')
  const legacy = {
    format: 'j-explain',
    version: 1,
    key: 'sources-legacy',
    title: 'Written before sources',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    blocks: [{ id: 'b1', type: 'prose', md: 'Old.' }],
    glossary: {},
    tags: ['explainer'],
  }
  beforeEach(() => {
    mkdirSync(DIR, { recursive: true })
    rmSync(join(DIR, 'sources-legacy.json'), { force: true })
    writeFileSync(join(DIR, 'sources-legacy.json'), JSON.stringify(legacy))
  })

  it('reads a document written before sources unchanged', async () => {
    const doc = await readDoc('sources-legacy')
    expect(doc).toEqual(legacy)
    expect(checkSources(doc).ok).toBe(false)
    expect(wellFormedSources(doc)).toEqual([])
  })
  it('sets sources and a reason without touching the blocks or tags', async () => {
    const r = await setDocSources('sources-legacy', { sources: [{ path: 'a.ts', line: '2-3', commit: 'abc1234' }] })
    expect(r).toMatchObject({ sources: [{ kind: 'code', path: 'a.ts', line: 2, endLine: 3, commit: 'abc1234' }], tags: ['explainer'] })
    const doc = await readDoc('sources-legacy')
    expect(doc?.blocks).toEqual(legacy.blocks)
    expect(doc?.updatedAt).not.toBe(legacy.updatedAt)
    await setDocSources('sources-legacy', { sources: [], noSourcesReason: 'Measured by hand on this machine.' })
    expect(await readDoc('sources-legacy')).not.toHaveProperty('sources')
    expect((await readDoc('sources-legacy'))?.noSourcesReason).toBe('Measured by hand on this machine.')
  })
  it('answers an error naming the entry, and writes nothing', async () => {
    expect(await setDocSources('sources-legacy', { sources: [{ title: 'x' }] })).toEqual({
      error: expect.stringMatching(/^sources\[0\]: has no `url` and no `path`/),
    })
    expect(await readDoc('sources-legacy')).toEqual(legacy)
    expect(await setDocSources('no-such-doc', { sources: [] })).toBeNull()
  })
})
