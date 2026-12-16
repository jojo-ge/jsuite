import { backlogHoldsNothing } from '../../../app/utils/backlog'
import type { Explainer } from '@jsuite/documents/store'
import { cleanTags } from '@jsuite/documents/tags'
import { sendsSourceFields, sourceFieldsFrom } from '@jsuite/documents/sources'

// Create a tracker doc backed by a document in the shared @jsuite/documents
// pool (the jExplain block format — see the to-jdoc / j-explain skills).
// Either link an existing shared document via `documentKey`, or author one
// inline: `blocks` (+ optional `subtitle`, `kicker`, `glossary`) creates it.
// `tags` are the backing document's (what the library filters on) — not the
// record's `labels`, which the engine reads; on a linked document they replace
// the tags it had. `sources` / `noSourcesReason` are the backing document's
// too (see @jsuite/documents/sources): set on a new one, replaced on a linked
// one; a malformed source is a 400 naming the entry, and nothing is written.
// `project` accepts a project id, key, or exact title; `projectId` also works.
export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  if (!body?.title?.trim()) {
    throw createError({ statusCode: 400, statusMessage: 'title is required' })
  }
  const title = String(body.title).trim()
  const store = loadStore()

  let projectId: string | null = null
  let share: ProjectShare | null = null
  const ref = body.project ?? body.projectId
  if (ref) {
    const project = findProjectRef(store, ref)
    if (!project) throw createError({ statusCode: 400, statusMessage: `unknown project: ${ref}` })
    const refused = backlogHoldsNothing(project)
    if (refused) throw createError({ statusCode: 409, statusMessage: refused })
    projectId = project.id
    share = project.share
  }

  const ts = now()

  // Resolve the backing document: link an existing one, or create it.
  let documentKey = typeof body.documentKey === 'string' ? sanitizeDocKey(body.documentKey) : ''
  if (documentKey) {
    if (!(await readDoc(documentKey))) {
      throw createError({ statusCode: 400, statusMessage: `unknown document: ${documentKey}` })
    }
    if (sendsSourceFields(body)) {
      const r = await setDocSources(documentKey, body)
      if (r && 'error' in r) throw createError({ statusCode: 400, statusMessage: r.error })
    }
    if (body.tags !== undefined) await setDocTags(documentKey, body.tags)
  } else {
    const sourced = sourceFieldsFrom(body)
    if (sourced.error !== undefined) throw createError({ statusCode: 400, statusMessage: sourced.error })
    documentKey = await uniqueDocKey(docKeyFromTitle(title))
    const document: Explainer = {
      format: 'j-explain',
      version: 1,
      key: documentKey,
      title,
      subtitle: typeof body.subtitle === 'string' && body.subtitle.trim() ? body.subtitle.trim() : undefined,
      kicker: typeof body.kicker === 'string' && body.kicker.trim() ? body.kicker.trim() : undefined,
      createdAt: ts,
      updatedAt: ts,
      blocks: await materialiseBlocks(documentKey, Array.isArray(body.blocks) ? body.blocks : []),
      glossary: cleanGlossary(body.glossary),
      tags: cleanTags(body.tags),
      ...sourced.fields,
    }
    await writeDoc(documentKey, document)
  }

  const doc: Doc = {
    id: newId('doc'),
    key: nextKey(store, 'doc'),
    title,
    documentKey,
    projectId,
    labels: cleanLabels(body.labels),
    status: isDocStatus(body.status) ? body.status : 'draft',
    ...entityOwnership(share),
    createdAt: ts,
    updatedAt: ts,
  }
  store.docs.push(doc)
  saveStore(store)
  setResponseStatus(event, 201)
  return doc
})
