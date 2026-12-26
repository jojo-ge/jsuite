/**
 * One value placed in an API URL, as a path segment or a query value. Every
 * interpolation in an `/api/` template literal goes through it.
 *
 * vue-router hands back decoded params, so a made-up link can carry a `/`, a
 * `?`, a `#` or a `..` in an id. Placed raw, that value moves the app's own
 * request to another API path. Encoded, it stays one segment.
 *
 * `encodeURIComponent` leaves `.` alone, and the URL parser drops a `.` or
 * `..` segment even when it is percent-encoded (`%2e%2e`). So a value that
 * encodes to one of those two has its dots escaped twice: the request keeps
 * its path, and the server reads a `%2E` id that matches nothing.
 *
 * An encoded `?` needs the server too. h3 decodes `%3F` before it routes
 * and cuts the path there, so the server refuses an encoded `?` in an
 * `/api/` path (`server/middleware/routePathGuard.ts`). This function does not
 * escape it twice, because it also encodes query values, where `%3F` is right.
 *
 * It returns `string`, so a getter such as `() => <api literal>` keeps its
 * template type and Nitro's route types still reach the mapper.
 */
export function apiParam(value: string | number): string {
  const encoded = encodeURIComponent(value)
  return encoded === '.' || encoded === '..'
    ? encoded.replaceAll('.', '%252E')
    : encoded
}
