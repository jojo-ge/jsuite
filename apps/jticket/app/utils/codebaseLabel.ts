/** A codebase's name for people: 'owner/name' when known, else the folder name. One rule for every picker, card and panel. */
export function codebaseLabel(c?: { slug?: string; path?: string } | null): string {
  if (!c?.path) return 'Codebase'
  return c.slug || c.path.split('/').filter(Boolean).pop() || c.path
}
