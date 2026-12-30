// A section of a roll-up PR's description that jTicket writes and writes over:
// held between two HTML comments GitHub doesn't show, so a later push finds
// its own section again and leaves every other word of the description alone.
// Two are written this way: Still to walk (stillToWalk.ts) and the release
// notice (contracts.ts). Pure.

export interface PrSection {
  /** The lines between the section's marks. */
  wrap: (lines: readonly string[]) => string
  /**
   * A description with the section set to `section`: written over where it
   * stands, added at the end when there is none, taken out when `section` is
   * ''. Everything else stays as it is, and a description whose section
   * already says this comes back untouched.
   */
  write: (body: string, section: string) => string
}

/** One line, and no comment mark that could hide the rest of the section. */
export const sectionLine = (s: string): string => s.replace(/<!--|-->/g, '').replace(/\s+/g, ' ').trim()

export function prSection(name: string): PrSection {
  const start = `<!-- jticket:${name} (jTicket writes this section again at each push) -->`
  const end = `<!-- /jticket:${name} -->`
  // From a start mark to the nearest end mark with no other start between them: a start whose end
  // was deleted by hand must not take the text after it along. The blank line before it goes with it.
  const SECTION = new RegExp(`((?:\\r?\\n){0,2})(<!-- jticket:${name}[^>]*-->(?:(?!<!-- jticket:${name})[\\s\\S])*?<!-- \\/jticket:${name} -->)`, 'g')
  return {
    wrap: (lines) => [start, ...lines, end].join('\n'),
    write(body, section) {
      const lf = (s: string) => s.replace(/\r\n/g, '\n')
      let written = false
      const out = body.replace(SECTION, (_all, before: string, old: string) => {
        if (written || !section) return ''
        written = true
        // GitHub's own editor saves CRLF: the same words are no change.
        return before + (lf(old) === section ? old : section)
      })
      if (written || !section) return out
      return out.trim() ? `${out.replace(/\s+$/, '')}\n\n${section}` : section
    },
  }
}
