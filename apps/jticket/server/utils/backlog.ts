// Promoting a backlog item, on the store: a new research, plan or build
// project in the item's codebase, and the item marked done with a link to it.
// The rules are app/utils/backlog.ts.
//
// Explicit imports, no Nitro globals: tests/backlog.test.ts runs this over a
// plain Store object. Nothing here starts anything.
import { promoteInput, promoteItemBlocker } from '../../app/utils/backlog'
import { newPlainProject } from './graphs'
import { createResearchProject } from './research'
import { now, type Project, type Store } from './store'

/**
 * POST /api/projects/:id/promote {mode, title, description, research?} — the
 * caller saves, so the new project and the item's mark land in one write. The
 * item's own title and overview are never touched.
 */
export function promoteBacklogItem(
  store: Store,
  item: Project,
  body: unknown,
): { ok: true; project: Project; item: Project } | { ok: false; status: number; error: string } {
  const blocked = promoteItemBlocker(item, (id) => store.projects.some((p) => p.id === id))
  if (blocked) return { ok: false, status: 409, error: blocked }
  const checked = promoteInput(body)
  if (!checked.ok) return { ok: false, status: 400, error: checked.why }
  const { mode, title, description } = checked.input
  const project = mode === 'research'
    ? createResearchProject(store, { title, description, repo: item.repo, research: (body as { research?: unknown }).research })
    : newPlainProject(store, { title, description, mode, repo: item.repo })
  const at = now()
  item.promotedTo = { projectId: project.id, key: project.key, mode: project.mode, at }
  item.doneAt = at
  item.updatedAt = at
  return { ok: true, project, item }
}
