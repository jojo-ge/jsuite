import type { FileRegisterEntry, LineHit } from './line-scan-guard.js'
import { defineLineGuard } from './line-scan-guard.js'
import type { CheckGuard } from './guard-registry.js'

/**
 * A client tells one refusal from another by its `ErrorCode`, never by the
 * HTTP status. A status is overloaded: one 404 is a row that is gone and
 * another a route that never existed, and one 400 can mean several refusals
 * that need different answers. A proxy or a limiter in front of the handler
 * answers statuses of its own, with no code.
 * `app/utils/failure.ts` lifts the code onto `RequestFailure` and
 * `failureCode`; a surface branches on that. Whether to offer a retry is
 * `retryMayClear` in the same file.
 *
 * **What counts.** In a `.ts` or `.vue` file under `app/` or `layers/ui/app/`,
 * specs and stories excluded: `statusCode`, `status` or a `failureStatus(…)`
 * call compared with `===`, `!==`, `==`, `!=`, `<`, `<=`, `>` or `>=` to a
 * three-digit literal. So is a status read under another name, when the file
 * binds that name to it — `const code = failureStatus(err)` or
 * `let httpStatus = failure.statusCode` — anywhere in the file (a page that
 * ranges a status it holds as `code` is caught too).
 *
 * **What it cannot see.** The literal on the left (`404 === status`), a status
 * held in a `Set` and read with `.has`, a `switch` on a status, a status
 * destructured (`const { statusCode: code } = err`) or passed into a function
 * that compares it, and a name bound by another file.
 *
 * **The register.** A file that reads a status by design is a whole-file
 * entry, with its reason: the one reader of a refusal, which decides how a
 * status reads, and a 2xx check on a wire that carries no code.
 * An entry whose file no longer compares a status fails too.
 *
 * The walk and the message live in `bin/lib/line-scan-guard.ts`; this file
 * gives `defineLineGuard` a `find` of its own.
 */

const ROOTS = ['app/', 'layers/ui/app/']

export const ERROR_STATUS_BRANCH_REGISTER: readonly FileRegisterEntry[] = [
  {
    file: 'app/utils/failure.ts',
    reason: 'The one reader of a refusal: it decides how a 422 and a 5xx read before any code exists on the failure.',
  },
]

export function isErrorStatusBranchScanned(file: string): boolean {
  return ROOTS.some(root => file.startsWith(root))
    && /\.(?:ts|vue)$/.test(file)
    && !/\.(?:test|spec|stories)\.ts$/.test(file)
}

/** `const code = failureStatus(err)`, `let httpStatus = failure.statusCode`: the name a file holds a status under. */
const STATUS_BINDING = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:failureStatus\([^)]*\)|[\w$]+(?:\??\.[\w$]+)*\??\.(?:statusCode|status)\b(?!\s*[.([]))/g

/** The comparison as written, its subject a status by any of the file's names for one. */
const COMPARISON = String.raw`\s*(?:[!=]==?|[<>]=?)\s*\d{3}\b`

/** An identifier as a pattern: `$` is the one character of one that a RegExp reads. */
function identifierPattern(name: string): string {
  return name.replaceAll('$', String.raw`\$`)
}

/**
 * Every status comparison in one source, by line: `status`, `statusCode` and a
 * `failureStatus(…)` call under their own names, and any other name the
 * source binds a status to (`STATUS_BINDING`), read anywhere in the file.
 */
function findStatusComparisons(source: string): LineHit[] {
  const bound = new Set<string>()
  for (const match of source.matchAll(STATUS_BINDING)) {
    if (match[1] !== 'status' && match[1] !== 'statusCode')
      bound.add(match[1]!)
  }
  const aliases = [...bound].map(name => String.raw`(?<![\w$.])${identifierPattern(name)}`)
  const subjects = [String.raw`\b(?:statusCode|status)`, String.raw`\bfailureStatus\([^)]*\)`, ...aliases]
  const pattern = new RegExp(`((?:${subjects.join('|')})${COMPARISON})`, 'g')

  const hits: LineHit[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(pattern))
      hits.push({ line: i + 1, token: match[1]! })
  })
  return hits
}

export const {
  find: findErrorStatusBranches,
  collect: collectErrorStatusBranches,
  assert: assertNoErrorStatusBranches,
} = defineLineGuard({
  scope: isErrorStatusBranchScanned,
  // The token is the comparison as written: `status === 401`, `failureStatus(err) === 404`, `code >= 500`.
  find: findStatusComparisons,
  title: 'A client branch on an HTTP status',
  instead: 'Branch on the server\'s ErrorCode instead: `failure.code` on a RequestFailure, or `failureCode(err)` from '
    + 'app/utils/failure.ts, compared with a name from `ErrorCode` (shared/api-error.ts). A refusal the server cannot '
    + 'tell apart yet needs a code of its own in shared/api-error.ts and server/utils/errors.ts.',
  register: {
    entries: ERROR_STATUS_BRANCH_REGISTER,
    staleTitle: 'Error-status register entry with no status branch left in its file (remove it)',
  },
})

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Error-status branches',
  run: ({ repoRoot, tracked }) => assertNoErrorStatusBranches(repoRoot, tracked),
}
