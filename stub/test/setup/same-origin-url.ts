// The one pure step of `same-origin-fetch.ts`, kept apart so
// `test/unit/same-origin-url.test.ts` can pin it without a Nuxt environment.

/**
 * A fetch input on `origin` folded back to its path and query, so the nuxt
 * test environment's fetch — which serves in-process only what starts with
 * `/` — treats it as its own. Anything else comes back untouched: a path is
 * already the environment's, and a foreign origin is a real request.
 *
 * A `Request` on the origin comes back as its URL string plus the init the
 * environment itself would read off it (method, headers, body), because a
 * `Request` rebuilt from a path would re-absolutise it against the origin.
 */
export function foldSameOrigin(
  input: string | URL | Request,
  init: RequestInit | undefined,
  origin: string,
): [string | URL | Request, RequestInit | undefined] {
  if (input instanceof Request) {
    const path = pathOnOrigin(input.url, origin)
    if (path === null)
      return [input, init]
    return [path, {
      method: init?.method ?? input.method,
      headers: init?.headers ?? input.headers,
      body: init?.body ?? input.body,
      ...(init?.body === undefined && input.body ? { duplex: 'half' as const } : {}),
      ...init,
    } as RequestInit]
  }

  const url = input instanceof URL ? input.href : input
  const path = pathOnOrigin(url, origin)
  return [path ?? input, init]
}

/** `/path?query` when `url` is absolute and on `origin`; `null` otherwise. */
function pathOnOrigin(url: string, origin: string): string | null {
  if (url.startsWith('/'))
    return null
  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    return null
  }
  if (parsed.origin !== origin)
    return null
  return `${parsed.pathname}${parsed.search}`
}
