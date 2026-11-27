// GET /api/documents/<ref>, as jTicket answers it: the pool (packages/documents)
// only knows its own keys, but people and prompts name a document by the
// jTicket doc that wraps it — DOC-94, or that doc's id. So a ref the pool
// doesn't hold is tried as a doc, and the doc's document is served. The pool
// stays ignorant of jTicket: this lives on jTicket's side of the route.

import { readDoc, type Explainer } from '@jsuite/documents/store'
import { findByRef } from './ids'

type DocRef = { id: string; key?: string; documentKey?: string }

/**
 * The pool key of the document a jTicket doc ref names — the doc's key in any
 * case (DOC-94, doc-94), its id, or an id from before the UUID migration.
 * '' when no doc matches, or the doc has no document.
 */
export function documentKeyOfDocRef(docs: readonly DocRef[], ref: unknown): string {
  if (typeof ref !== 'string' || !ref.trim()) return ''
  const r = ref.trim()
  const doc = findByRef(docs, r) ?? (/^doc-\d+$/i.test(r) ? findByRef(docs, r.toUpperCase()) : undefined)
  return doc?.documentKey ?? ''
}

/**
 * The document a ref names: a pool key first (so every existing link answers
 * as it always did), else the document of the jTicket doc the ref names.
 * null when neither holds one.
 */
export async function readDocumentByRef(
  docs: readonly DocRef[],
  ref: string,
  read: (key: string) => Promise<Explainer | null> = readDoc,
): Promise<Explainer | null> {
  const pooled = await read(ref)
  if (pooled) return pooled
  const key = documentKeyOfDocRef(docs, ref)
  return key ? read(key) : null
}
