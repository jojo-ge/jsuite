/**
 * Line-level edits to `.env` text, shared by every `bin/` script that writes
 * one (`bin/wt-create` for a sandbox, `bin/slot` for a slot). Comments, blank
 * lines and every line not named are kept as they are.
 *
 * A key set on more than one line is set on **every** one of them.
 * Parsers disagree on which duplicate wins (dotenv keeps the last, a
 * first-match reader the first), so a value written to one line only takes
 * effect or not depending on who reads the file; written to all of them, it
 * takes effect whichever line a parser picks.
 */

/** The key a `.env` line sets, or `null` for a blank line, a comment, or a line with no `=`. */
export function envLineKey(raw: string): string | null {
  const line = raw.trim()
  if (!line || line.startsWith('#'))
    return null
  const eq = line.indexOf('=')
  return eq < 0 ? null : line.slice(0, eq).trim()
}

/**
 * `envText` with every line that sets a key of `values` rewritten to
 * `key=value`, in place. `unset` lists the keys no line sets, in `values`'
 * order, for the caller to append where it wants them.
 */
export function setEnvValues(envText: string, values: Record<string, string>): { text: string, unset: string[] } {
  const seen = new Set<string>()
  const text = envText.split('\n').map((raw) => {
    const key = envLineKey(raw)
    if (key === null || !Object.hasOwn(values, key))
      return raw
    seen.add(key)
    return `${key}=${values[key]}`
  }).join('\n')
  return { text, unset: Object.keys(values).filter(k => !seen.has(k)) }
}

/** `envText` with `key=value`: in place of every line that sets `key`, or appended when no line does. */
export function withEnvValue(envText: string, key: string, value: string): string {
  const { text, unset } = setEnvValues(envText, { [key]: value })
  return unset.length ? `${envText.trimEnd()}\n${key}=${value}\n` : text
}

/** A `.env` file's values: comments and blank lines skipped, `=` kept inside a value. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const key = envLineKey(raw)
    if (key !== null)
      out[key] = raw.slice(raw.indexOf('=') + 1).trim()
  }
  return out
}
