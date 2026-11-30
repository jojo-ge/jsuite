import { readDoc, setDocSources, setDocTags } from '../../utils/store'
import { sendsSourceFields } from '../../../sources'

// Re-file a document in place. Body: any of
//   { tags: string[] }           — the whole list, which replaces the one it had
//   { sources: DocSource[] }     — the whole list ([] clears it)
//   { noSourcesReason: string }  — '' or null clears it
// (see ../../../sources.ts). Content is republished with POST (replace: true);
// this never touches the blocks. Tags are filing and leave `updatedAt` alone;
// sources show in the reader, so changing them moves it. A malformed source is
// a 400 naming the entry, and nothing is written.
export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  const key = getRouterParam(event, 'key') || ''
  const touchesTags = body.tags !== undefined
  const touchesSources = sendsSourceFields(body)
  if (!touchesTags && !touchesSources) {
    throw createError({ statusCode: 400, statusMessage: 'send tags, sources or noSourcesReason' })
  }
  if (touchesTags && !Array.isArray(body.tags)) throw createError({ statusCode: 400, statusMessage: 'tags must be an array of strings' })
  if (!(await readDoc(key))) throw createError({ statusCode: 404, statusMessage: 'No such document' })

  if (touchesSources) {
    const r = await setDocSources(key, body)
    if (r && 'error' in r) throw createError({ statusCode: 400, statusMessage: r.error })
  }
  const doc = touchesTags ? await setDocTags(key, body.tags) : await readDoc(key)
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'No such document' })
  return { key: doc.key, tags: doc.tags ?? [], sources: doc.sources ?? [], noSourcesReason: doc.noSourcesReason ?? '' }
})
