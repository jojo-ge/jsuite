import { docKeyFromTitle, uniqueDocKey, readDoc, writeDoc, type Explainer } from '../../utils/store'
import { materialiseBlocks, cleanGlossary } from '../../utils/materialise'
import { cleanTags } from '../../../tags'
import { sourceFieldsFrom } from '../../../sources'

/**
 * Create a document in the shared pool. Body: { title, subtitle?, kicker?,
 * blocks, glossary?, tags?, sources?, noSourcesReason?, key?, replace? }
 *
 * Chart blocks may carry inline `mermaid`; they're materialised into the shared
 * jChart store and stored as { chartKey } references. `replace: true`
 * overwrites the named doc in place (keeping createdAt and its notes sidecar)
 * so a skill can re-publish a revision at the same URL — its tags are kept
 * too, unless the revision sends its own, and so are its sources and
 * no-sources reason (see ../../../sources.ts; a malformed source is a 400
 * naming the entry, and nothing is written). The returned `path` is the reader
 * route (jTicket's /e/<key>) — the pool's canonical reading surface.
 */
export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  const title = String(body.title || '').trim() || 'Untitled document'
  const requested = body.key ? String(body.key) : docKeyFromTitle(title)
  const key = body.replace ? docKeyFromTitle(requested) : await uniqueDocKey(requested)

  const existing = body.replace ? await readDoc(key) : null
  const sourced = sourceFieldsFrom(body, existing)
  if (sourced.error !== undefined) throw createError({ statusCode: 400, statusMessage: sourced.error })
  const now = new Date().toISOString()

  const doc: Explainer = {
    format: 'j-explain',
    version: 1,
    key,
    title,
    subtitle: typeof body.subtitle === 'string' && body.subtitle.trim() ? body.subtitle.trim() : undefined,
    kicker: typeof body.kicker === 'string' && body.kicker.trim() ? body.kicker.trim() : undefined,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    blocks: await materialiseBlocks(key, Array.isArray(body.blocks) ? body.blocks : []),
    glossary: cleanGlossary(body.glossary),
    tags: body.tags !== undefined ? cleanTags(body.tags) : cleanTags(existing?.tags),
    ...sourced.fields,
  }
  await writeDoc(key, doc)

  return {
    key,
    title,
    path: `/e/${key}`,
    blocks: doc.blocks.length,
    tags: doc.tags,
    sources: doc.sources ?? [],
    noSourcesReason: doc.noSourcesReason ?? '',
  }
})
