// The backlog: things the operator means to do, written down before anyone
// knows what they are. An item is a project of mode 'backlog' with a title
// and an overview (the description) and nothing else — no tickets, no docs,
// no branch, no run — so nothing in jTicket can start work on one.
//
// The way on is a conversation somewhere else: Copy puts the item on the
// clipboard, it is talked through, and "promote this to a build project" runs
// the `jpromote` skill, which writes a title and overview from what was
// agreed and POSTs /api/projects/:id/promote. That makes a NEW project of the
// chosen type and marks the item done; the item keeps its first wording as
// the record of what was asked for (server/utils/backlog.ts).
//
// Pure and client-safe: the page, the routes and tests/backlog.test.ts read
// it alike.
import { projectTypeLabel } from './projectType'

export const BACKLOG_MODE = 'backlog'

export const isBacklogItem = (p: { mode?: string | null } | null | undefined): boolean => p?.mode === BACKLOG_MODE

/** On a promoted item: the project it became. */
export interface PromotedTo {
  projectId: string
  key: string
  mode: string
  at: string
}

/** The stored record as read: anything without a project reads as none. */
export function coercePromotedTo(raw: unknown): PromotedTo | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.projectId !== 'string' || !r.projectId) return null
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  return { projectId: r.projectId, key: text(r.key), mode: text(r.mode), at: text(r.at) }
}

// ── The page's two lists ────────────────────────────────────────────────────

type Listed = { mode?: string | null; doneAt?: string | null; createdAt: string }

/** The items still to be talked through, the newest first. */
export const openBacklog = <P extends Listed>(projects: readonly P[]): P[] =>
  projects.filter((p) => isBacklogItem(p) && !p.doneAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt))

/** The promoted ones, the latest first. */
export const doneBacklog = <P extends Listed>(projects: readonly P[]): P[] =>
  projects.filter((p) => isBacklogItem(p) && !!p.doneAt).sort((a, b) => b.doneAt!.localeCompare(a.doneAt!))

// ── Copy ────────────────────────────────────────────────────────────────────

/** What Copy puts on the clipboard: the item, where it belongs, and what to do with it. `base` is jTicket's public URL. */
export function backlogCopyText(item: { key: string; title: string; description: string; repo: string }, base: string): string {
  return [
    `# ${item.key}: ${item.title}`,
    '',
    item.description.trim() || '(no overview written yet)',
    '',
    '---',
    `This is a brain dump from my jTicket backlog (${base}/projects/${item.key})${item.repo ? `, about the codebase at ${item.repo}` : ''}.`,
    "Talk it through with me first: don't change any code or start any work.",
    `When I say to promote it ("promote this to a build project"), use the \`jpromote\` skill on ${item.key}.`,
  ].join('\n')
}

// ── What an item refuses ────────────────────────────────────────────────────

/** Why a ticket, doc, graph node or session can't go on this project — null when it can. */
export function backlogHoldsNothing(project: { key: string; mode?: string | null } | null | undefined): string | null {
  if (!project || !isBacklogItem(project)) return null
  return `${project.key} is a backlog item — it holds a title and an overview and nothing else. Promote it to a research, plan or build project first (POST /api/projects/${project.key}/promote)`
}

/** Why a PATCH to this project is refused — null when it isn't. */
export function backlogPatchRefusal(
  project: { key: string; mode: string; doneAt?: string | null },
  patch: { mode?: string; title?: unknown; description?: unknown },
): string | null {
  if (patch.mode !== undefined && patch.mode !== project.mode && (isBacklogItem(project) || patch.mode === BACKLOG_MODE)) {
    return isBacklogItem(project)
      ? `${project.key} is a backlog item and stays one — promoting it makes a new project: POST /api/projects/${project.key}/promote {mode, title, description}`
      : `${project.key} can't become a backlog item — write a new one: POST /api/projects {mode: "backlog", repo, title, description}`
  }
  if (isBacklogItem(project) && project.doneAt && (patch.title !== undefined || patch.description !== undefined)) {
    return `${project.key} has been promoted — it is kept as it was first written`
  }
  return null
}

/**
 * The project a request would act on through a sub-route an item doesn't have
 * — its ref, or null when the request is fine for any project. Every write
 * under /api/projects/:id/… (auto, reviews, done, integration-branch, …) is
 * work on a project; an item has only `promote`. Reads are left alone.
 */
export function projectActionRef(method: string, path: string): string | null {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null
  const m = /^\/api\/projects\/([^/?#]+)\/([^?#]+)/.exec(path)
  if (!m || m[2]!.replace(/\/+$/, '') === 'promote') return null
  try {
    return decodeURIComponent(m[1]!)
  } catch {
    return null
  }
}

// ── Promote ─────────────────────────────────────────────────────────────────

/** The types an item becomes: Research, Plan, Build. */
export const PROMOTE_MODES = ['research', 'plan', 'standard'] as const
export type PromoteMode = (typeof PROMOTE_MODES)[number]

export interface PromoteInput {
  mode: PromoteMode
  title: string
  description: string
}

/** A promote's body, checked: the type, and the title and overview the session wrote. */
export function promoteInput(body: unknown): { ok: true; input: PromoteInput } | { ok: false; why: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const modes = PROMOTE_MODES.map((m) => `${m} (${projectTypeLabel(m)})`).join(', ')
  if (!(PROMOTE_MODES as readonly unknown[]).includes(b.mode)) return { ok: false, why: `mode is the type it becomes — one of ${modes}` }
  const title = typeof b.title === 'string' ? b.title.trim() : ''
  if (!title) return { ok: false, why: "title is required — a name for the new project, not the item's own" }
  const description = typeof b.description === 'string' ? b.description.trim() : ''
  if (!description) return { ok: false, why: 'description is required — the new project\'s overview, written from what was agreed' }
  return { ok: true, input: { mode: b.mode as PromoteMode, title, description } }
}

/** Why an item can't be promoted — null when it can. `exists` says whether a project is still there. */
export function promoteItemBlocker(
  project: { key: string; mode: string; repo: string; promotedTo?: PromotedTo | null },
  exists: (projectId: string) => boolean,
): string | null {
  if (!isBacklogItem(project)) return `${project.key} is not a backlog item — only one of those is promoted`
  // A project deleted since leaves the item free to be promoted again.
  if (project.promotedTo && exists(project.promotedTo.projectId)) return `${project.key} was already promoted — it became ${project.promotedTo.key}`
  if (!project.repo.trim()) return `${project.key} has no codebase — set its repo first`
  return null
}
