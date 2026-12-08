// The decision register of a project's codebase, by the project — the door a
// planning session uses, since it knows its project's key and not how to
// spell the codebase in a URL. The same answer as GET /api/repos/register:
// { repo, entries, markdown } (app/utils/register.ts). A project with no
// codebase has no register: entries [].
import { registerMarkdown } from '../../../../app/utils/register'

export default defineEventHandler((event) => {
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const path = projectRepoPath(project)
  const entries = (path && findKnownRepo(store, path)?.register) || []
  return { repo: path, entries, markdown: registerMarkdown(entries) }
})
