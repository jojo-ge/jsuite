import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { documentKeyOfDocRef, readDocumentByRef } from '../server/utils/documentRef'

// JSUITE_DATA_DIR points at a throwaway dir (vitest.config.ts), so the pool
// reads below hit real document files without touching the suite's .data/.
const DIR = join(process.env.JSUITE_DATA_DIR!, 'jexplain')

const DOCS = [
  { id: '01a1f2b6-4bfb-7f7b-8a28-08e3489e2d77', key: 'DOC-94', documentKey: 'docref-plan' },
  { id: '01a1f2b6-4bfb-7f7b-8a28-08e3489e2d78', key: 'DOC-95', documentKey: '' },
  { id: '01a1f2b6-4bfb-7f7b-8a28-08e3489e2d79', key: 'DOC-96', documentKey: 'docref-gone' },
]

const body = (key: string, title: string) => JSON.stringify({ format: 'j-explain', key, title, blocks: [] })

describe('documentKeyOfDocRef', () => {
  it('resolves a doc by key in any case, and by id', () => {
    expect(documentKeyOfDocRef(DOCS, 'DOC-94')).toBe('docref-plan')
    expect(documentKeyOfDocRef(DOCS, 'doc-94')).toBe('docref-plan')
    expect(documentKeyOfDocRef(DOCS, ' Doc-94 ')).toBe('docref-plan')
    expect(documentKeyOfDocRef(DOCS, '01a1f2b6-4bfb-7f7b-8a28-08e3489e2d77')).toBe('docref-plan')
  })

  it("answers '' for no doc, a doc with no document, or a non-ref", () => {
    expect(documentKeyOfDocRef(DOCS, 'DOC-1')).toBe('')
    expect(documentKeyOfDocRef(DOCS, 'DOC-95')).toBe('')
    expect(documentKeyOfDocRef(DOCS, 'docref-plan')).toBe('')
    expect(documentKeyOfDocRef(DOCS, '')).toBe('')
    expect(documentKeyOfDocRef(DOCS, undefined)).toBe('')
  })
})

describe('readDocumentByRef', () => {
  beforeEach(() => {
    // Only this suite's own keys — the pool dir is shared with other test files.
    for (const key of ['docref-plan', 'docref-gone', 'doc-96']) rmSync(join(DIR, `${key}.json`), { force: true })
    mkdirSync(DIR, { recursive: true })
    writeFileSync(join(DIR, 'docref-plan.json'), body('docref-plan', 'The plan'))
  })

  it('serves a pool key as the pool route always did', async () => {
    expect((await readDocumentByRef(DOCS, 'docref-plan'))?.title).toBe('The plan')
  })

  it("serves a jTicket doc's document by DOC-n or by the doc's id", async () => {
    expect((await readDocumentByRef(DOCS, 'DOC-94'))?.key).toBe('docref-plan')
    expect((await readDocumentByRef(DOCS, 'doc-94'))?.key).toBe('docref-plan')
    expect((await readDocumentByRef(DOCS, '01a1f2b6-4bfb-7f7b-8a28-08e3489e2d77'))?.key).toBe('docref-plan')
  })

  it('answers null for an unknown ref, a doc with no document, or one whose document is gone', async () => {
    expect(await readDocumentByRef(DOCS, 'DOC-1')).toBeNull()
    expect(await readDocumentByRef(DOCS, 'DOC-95')).toBeNull()
    expect(await readDocumentByRef(DOCS, 'DOC-96')).toBeNull()
    expect(await readDocumentByRef(DOCS, 'no-such-document')).toBeNull()
  })

  it('lets a pool document win when its key reads like a doc key', async () => {
    // A pooled document titled "Doc 96" is keyed doc-96: existing links to it keep working.
    writeFileSync(join(DIR, 'doc-96.json'), body('doc-96', 'Pool wins'))
    expect((await readDocumentByRef(DOCS, 'DOC-96'))?.title).toBe('Pool wins')
  })
})
