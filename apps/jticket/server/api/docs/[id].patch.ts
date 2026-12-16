import { backlogHoldsNothing } from '../../../app/utils/backlog'
import { sendsSourceFields, sourceFieldsFrom } from '@jsuite/documents/sources'

// Update a tracker doc. Metadata fields (title, labels, status, project)
// update the record; content fields (blocks, glossary, subtitle, kicker)
// rewrite the backing shared document in place — same replace semantics as
// POST /api/documents with replace:true (createdAt and the notes sidecar
// survive, and so do its tags). `documentKey` relinks the record to a
// different shared document. `tags` re-tags the backing document (the library's
// tags — not `labels`) without counting as a content revision. `sources` /
// `noSourcesReason` set the backing document's (see @jsuite/documents/sources);
// a content rewrite keeps the ones it had unless the body sends its own, and a
// malformed source is a 400 naming the entry, with nothing written.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody(event)
  const store = loadStore()
  const doc = findByRef(store.docs, id)
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'doc not found' })

  // The peer's half of a shared project is read-only here — sync is the only
  // writer. Refused at the API, not just hidden in the UI.
  const docProject = store.projects.find((p) => p.id === doc.projectId)
  const refused = peerWriteError(doc, docProject?.share)
  if (refused) throw createError({ statusCode: 403, statusMessage: refused })

  if (body.title !== undefined) doc.title = String(body.title).trim()
  if (body.labels !== undefined) doc.labels = cleanLabels(body.labels)
  if (body.status !== undefined) {
    if (!isDocStatus(body.status)) {
      throw createError({ statusCode: 400, statusMessage: 'status must be draft or ready' })
    }
    doc.status = body.status
  }
  const ref = body.project !== undefined ? body.project : body.projectId
  if (ref !== undefined) {
    let target: Project | null = null
    if (ref !== null && ref !== '') {
      target = findProjectRef(store, ref) ?? null
      if (!target) throw createError({ statusCode: 400, statusMessage: `unknown project: ${ref}` })
      const refused = backlogHoldsNothing(target)
      if (refused) throw createError({ statusCode: 409, statusMessage: refused })
    }
    // An actual move across the share boundary would smuggle in an unstamped
    // entity — see projectMoveError. Same-project no-ops pass.
    if ((target?.id ?? null) !== doc.projectId) {
      const moveRefused = projectMoveError(docProject?.share, target?.share)
      if (moveRefused) throw createError({ statusCode: 403, statusMessage: moveRefused })
    }
    doc.projectId = target?.id ?? null
  }

  if (body.documentKey !== undefined) {
    const key = sanitizeDocKey(body.documentKey)
    if (!key || !(await readDoc(key))) {
      throw createError({ statusCode: 400, statusMessage: `unknown document: ${body.documentKey}` })
    }
    doc.documentKey = key
  }

  // Content updates rewrite the backing shared document.
  const touchesContent =
    body.blocks !== undefined || body.glossary !== undefined || body.subtitle !== undefined || body.kicker !== undefined
  const touchesSources = sendsSourceFields(body)
  const existing = touchesContent || touchesSources ? await readDoc(doc.documentKey) : null
  // Checked before anything is written, so a bad source leaves the record as it was.
  const sourced = sourceFieldsFrom(body, existing)
  if (sourced.error !== undefined) throw createError({ statusCode: 400, statusMessage: sourced.error })
  if (touchesContent) {
    const ts = now()
    await writeDoc(doc.documentKey, {
      format: 'j-explain',
      version: 1,
      key: doc.documentKey,
      title: doc.title,
      subtitle:
        body.subtitle !== undefined
          ? (typeof body.subtitle === 'string' && body.subtitle.trim() ? body.subtitle.trim() : undefined)
          : existing?.subtitle,
      kicker:
        body.kicker !== undefined
          ? (typeof body.kicker === 'string' && body.kicker.trim() ? body.kicker.trim() : undefined)
          : existing?.kicker,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: ts,
      blocks:
        body.blocks !== undefined
          ? await materialiseBlocks(doc.documentKey, Array.isArray(body.blocks) ? body.blocks : [])
          : (existing?.blocks ?? []),
      glossary: body.glossary !== undefined ? cleanGlossary(body.glossary) : (existing?.glossary ?? {}),
      tags: existing?.tags,
      ...sourced.fields,
    })
  } else if (touchesSources) {
    // The body's sources were checked above, so this write can't refuse.
    await setDocSources(doc.documentKey, body)
  }
  if (body.tags !== undefined) await setDocTags(doc.documentKey, body.tags)

  doc.updatedAt = now()
  saveStore(store)
  return doc
})
