// Codebases — a KnownRepo used as the navigation root.
//
// A "codebase" is not a new entity: it IS a remembered repo (store.repos),
// identified by its resolved absolute path. Membership is derived, never
// stored: a project belongs to the codebase whose path its `repo` field
// expands to. A repo that was forgotten while projects still point at it is a
// codebase jTicket knows all the same (knownCodebases). These helpers make
// those rules — and the `?repo=` query param the list endpoints accept —
// canonical.
import type { Project, Store } from './store'
import { expandHome } from './github'
import { coerceVerifyCeiling, type VerifyCeiling } from '../../app/utils/runPlan'

/** The membership rule: a project's repo, resolved — '' when unset. */
export function projectRepoPath(p: Pick<Project, 'repo'>): string {
  return p.repo?.trim() ? expandHome(p.repo) : ''
}

/** The project's codebase's verifyCeiling — 'full' when it has no codebase or never set one. */
export function verifyCeilingFor(store: Store, p: Project): VerifyCeiling {
  const path = projectRepoPath(p)
  return coerceVerifyCeiling(path ? store.repos.find((r) => r.path === path)?.verifyCeiling : undefined)
}

/**
 * Resolve a `?repo=` query value to a codebase path. A path ('/…' or '~/…')
 * resolves by expansion; anything else is tried as a known repo's slug
 * ('owner/name') — mirroring how projectId params accept an id or a key.
 */
export function resolveRepoParam(store: Store, raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (s.startsWith('/') || s.startsWith('~')) return expandHome(s)
  return store.repos.find((r) => r.slug === s)?.path ?? s
}

export interface KnownCodebase {
  path: string
  /** `owner/name`, '' when jTicket doesn't know it. */
  slug: string
}

/** The codebases jTicket knows: every remembered repo, then each one only a project points at (its repo was forgotten). */
export function knownCodebases(store: Store): KnownCodebase[] {
  const known = new Map(store.repos.map((r) => [r.path, { path: r.path, slug: r.slug }]))
  for (const p of store.projects) {
    const path = projectRepoPath(p)
    if (path && !known.has(path)) known.set(path, { path, slug: '' })
  }
  return [...known.values()]
}

/** A path or slug without its trailing slashes ('/' stays). */
const bare = (ref: string) => ref.replace(/(?<=.)\/+$/, '')

/** The codebase jTicket knows that `ref` names — by path, `~/…` or slug, a trailing slash or not — or undefined for a stranger. */
export function findKnownCodebase(store: Store, ref: unknown): KnownCodebase | undefined {
  const path = resolveRepoParam(store, bare(String(ref ?? '').trim()))
  const known = knownCodebases(store)
  return known.find((c) => c.path === path) ?? known.find((c) => bare(c.path) === bare(path))
}

/** Ids of the codebase's projects — the set every ?repo= filter reduces to. */
export function projectIdsForRepo(store: Store, resolvedPath: string): Set<string> {
  const ids = store.projects.filter((p) => projectRepoPath(p) === resolvedPath).map((p) => p.id)
  return new Set(ids)
}

/**
 * The codebase's TODO project, if it exists. Oldest wins, so a hand-made
 * duplicate can never make get-or-create flip between answers.
 */
export function findTodoProject(store: Store, resolvedPath: string): Project | undefined {
  return store.projects
    .filter((p) => p.mode === 'todo' && projectRepoPath(p) === resolvedPath)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
}
