import fs from 'node:fs'
import path from 'node:path'
import type { CheckGuard } from './guard-registry.js'

/**
 * A route takes its path segments from the `params` option of
 * `defineApiHandler`, which parses them and answers 404 for one that names no
 * row (ADR-0005). Reading one by hand gets an unchecked string that goes
 * straight into a query, and the non-null assertion on it says nothing true.
 * No route reads one, so there is no register: any read fails the check.
 *
 * **What counts.** Under `server/routes/`, the name `getRouterParam` or
 * `getRouterParams` anywhere in a file, an import or an alias included, and
 * `context.params`, which is what those helpers read.
 *
 * **What it cannot see.** A helper in another directory that reads a param and
 * takes the event.
 *
 * Pure function decides; `collectRouteParamReads` and `assertNoRouteParamReads`
 * touch disk. The tracked list is an argument for the reason `doc-corpus-guard`
 * takes one: `bin/check` runs on the host where git is, the unit suite in a
 * container where it is not.
 */

const ROUTES_DIR = 'server/routes/'

/** One read on one line. */
export interface RouteParamRead {
  /** 1-based. */
  line: number
  token: string
}

/** A read, with the repo-relative, POSIX-separated file it was found in. */
export type RouteParamSite = RouteParamRead & { file: string }

const READS = /\bgetRouterParams?\b|\bcontext\.params\b/g

/** Pure scan of one route module's source, in source order. */
export function findRouteParamReads(source: string): RouteParamRead[] {
  return source.split('\n').flatMap((text, index) =>
    [...text.matchAll(READS)].map(match => ({ line: index + 1, token: match[0] })),
  )
}

/** Impure edge: reads every tracked `.ts` file under `server/routes/` that is on disk. */
export function collectRouteParamReads(repoRoot: string, trackedFiles: string[]): RouteParamSite[] {
  const found: RouteParamSite[] = []
  for (const file of trackedFiles) {
    if (!file.startsWith(ROUTES_DIR) || !file.endsWith('.ts'))
      continue
    const filePath = path.join(repoRoot, file)
    if (!fs.existsSync(filePath))
      continue
    for (const read of findRouteParamReads(fs.readFileSync(filePath, 'utf8')))
      found.push({ file, ...read })
  }
  return found
}

const INSTEAD = 'Declare the segments instead: defineApiHandler(handler, { params: idParamsSchema }), with the schema '
  + 'from server/schemas/params.ts, and destructure `params` from the context.'

/** Impure edge for `bin/check`. Throws one message naming every site, by file and line. */
export function assertNoRouteParamReads(repoRoot: string, trackedFiles: string[]): void {
  const found = collectRouteParamReads(repoRoot, trackedFiles)
  if (found.length === 0)
    return
  const lines = found.map(hit => `${hit.file}:${hit.line} — ${hit.token}`)
  throw new Error(`A route param read by hand under server/routes/:\n  ${lines.join('\n  ')}\n\n${INSTEAD}`)
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Route params',
  run: ({ repoRoot, tracked }) => assertNoRouteParamReads(repoRoot, tracked),
}
