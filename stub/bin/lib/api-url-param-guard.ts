import type { LineHit, LineRegisterEntry } from './line-scan-guard.js'
import { defineLineGuard } from './line-scan-guard.js'
import type { CheckGuard } from './guard-registry.js'

/**
 * A value placed in a client API URL goes through `apiParam` from
 * `app/utils/api-param.ts`, which encodes it as one segment.
 * vue-router hands back decoded params, so a made-up link with a `/`, a `?` or
 * a `..` in an id moves a raw interpolation's request to another API path.
 * The server binds ids as SQL parameters, so the harm stays in the client: the
 * app's own request lands where the link says.
 * `apiParam` escapes a bare `.` or `..` twice, since the URL parser drops
 * `%2e%2e` too. An encoded `?` needs the server as well: h3 decodes `%3F`
 * before it routes and cuts the path there, so
 * `server/middleware/routePathGuard.ts` refuses one in an `/api/` path with a
 * 400.
 *
 * **What counts.** Under `app/` and `layers/`, specs and stories excluded, a
 * template literal that starts `` `/api/ `` and has an interpolation that is
 * not one whole `apiParam(…)` call: `${id}`, `${encodeURIComponent(id)}` and
 * `${apiParam(a) + b}` all fail. The token is the interpolated expression.
 * Comments are read too, so an example in a comment shows the encoded form.
 *
 * **What it cannot see.** A literal that breaks across lines, a URL built by
 * `+` or held in a variable first, and a literal that does not start with
 * `/api/` (a base URL in front of it).
 *
 * The register starts empty. An entry is a site kept raw on purpose, with its
 * reason; an entry whose site is gone fails too. The walk and the message live
 * in `bin/lib/line-scan-guard.ts`; this guard brings a `find` of its own.
 */

export const API_URL_PARAM_REGISTER: readonly LineRegisterEntry[] = []

const ROOTS = ['app/', 'layers/']

const SOURCE = /\.(?:ts|vue)$/

/** Pure. Whether `expression` is exactly one `apiParam(…)` call, nothing before or after it. */
export function isOneApiParamCall(expression: string): boolean {
  const trimmed = expression.trim()
  if (!trimmed.startsWith('apiParam('))
    return false
  let depth = 0
  for (let i = 'apiParam'.length; i < trimmed.length; i++) {
    const char = trimmed[i]
    if (char === '(')
      depth++
    else if (char === ')' && --depth === 0)
      return i === trimmed.length - 1
  }
  return false
}

/**
 * Pure. Reads the template literal that opens at `start` (its backtick) on one
 * line: every interpolation's expression, and where the literal ends. An
 * unclosed literal ends at the line's end.
 */
function readLiteral(text: string, start: number): { expressions: string[], end: number } {
  const expressions: string[] = []
  let i = start + 1
  while (i < text.length && text[i] !== '`') {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === '$' && text[i + 1] === '{') {
      let depth = 1
      let j = i + 2
      while (j < text.length && depth > 0) {
        if (text[j] === '{')
          depth++
        else if (text[j] === '}')
          depth--
        j++
      }
      expressions.push(text.slice(i + 2, j - 1))
      i = j
      continue
    }
    i++
  }
  return { expressions, end: i + 1 }
}

/** Pure scan of one source: every raw interpolation in an `/api/` literal, in source order. */
export function findRawApiParams(source: string): LineHit[] {
  const hits: LineHit[] = []
  source.split('\n').forEach((text, index) => {
    let at = text.indexOf('`')
    while (at !== -1) {
      const { expressions, end } = readLiteral(text, at)
      if (text.startsWith('`/api/', at)) {
        for (const expression of expressions) {
          if (!isOneApiParamCall(expression))
            hits.push({ line: index + 1, token: `\${${expression}}` })
        }
      }
      at = text.indexOf('`', end)
    }
  })
  return hits
}

export const {
  isScanned: isApiUrlParamScanned,
  collect: collectRawApiParams,
  assert: assertApiUrlParamsEncoded,
} = defineLineGuard({
  scope: file => ROOTS.some(root => file.startsWith(root))
    && SOURCE.test(file)
    && !file.endsWith('.test.ts')
    && !file.endsWith('.stories.ts'),
  find: findRawApiParams,
  title: 'A value in an /api/ URL that does not go through apiParam',
  instead: 'Wrap each interpolation in apiParam from app/utils/api-param.ts (`${apiParam(id)}`), which encodes it '
    + 'as one segment, so a route param holding a / or .. cannot move the request to another API path. '
    + 'A value kept raw on purpose is an entry in API_URL_PARAM_REGISTER, with its reason.',
  register: {
    entries: API_URL_PARAM_REGISTER,
    staleTitle: 'API URL param register entries with no raw interpolation left (remove them)',
  },
})

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'API URL params',
  run: ({ repoRoot, tracked }) => assertApiUrlParamsEncoded(repoRoot, tracked),
}
