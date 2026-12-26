/**
 * Unwrap the single row a factory's `.returning()` is expected to produce.
 *
 * Under `noUncheckedIndexedAccess`, `const [row] = await ...returning()` types
 * `row` as possibly-undefined, which leaks out of every factory and into every
 * spec that uses one. Assert it here — once, loudly — instead of with a `!` that
 * would let a genuinely empty insert surface as a confusing null-deref later.
 */
export function firstRow<T>(rows: T[], what: string): T {
  const row = rows[0]
  if (!row)
    throw new Error(`${what}: insert returned no row`)
  return row
}
