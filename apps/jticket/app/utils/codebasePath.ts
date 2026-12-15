/**
 * A codebase path as one spelling: trimmed, `~` expanded, no trailing slash —
 * so `~/x/shop`, `/home/me/x/shop/` and `/home/me/x/shop` are one codebase. The
 * one rule: applied wherever a path enters the store (project.repo, graph.repo,
 * node.repo, a known repo's path) and to stored values on load, so an exact
 * match between two stored paths is correct by construction. On the client,
 * with no HOME to read, `~` is left as it is.
 */
export function codebasePath(repo: string | null | undefined, home: string | undefined = globalThis.process?.env?.HOME): string {
  const s = String(repo ?? '').trim()
  return (home ? s.replace(/^~(?=\/|$)/, home) : s).replace(/\/+$/, '')
}
