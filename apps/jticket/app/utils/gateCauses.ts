// What made a gate run fail, read off its output: the lint rules that fired,
// the type error codes with their files, the test files that failed. Gate
// health (gateFigures.ts) adds them up per gate — which rule keeps failing,
// in how many sessions — which is what tells the operator a rule belongs in
// the steering file, should be auto-fixed, or should go.
//
// Causes are read from output shapes recognised here and never guessed: a
// line in a shape this module doesn't know yields nothing, and output with no
// such line yields no causes. The verification classifier
// (server/utils/verification.ts) calls `gateCausesOf` on each failed run, so
// the causes ride in the run — and in the session digest, which outlives the
// transcript.
//
// Pure — tested in tests/gateCauses.test.ts over sample outputs of each shape.

export type GateCauseKind = 'lint-rule' | 'type-error' | 'test-file'

export interface GateCause {
  kind: GateCauseKind
  /** The rule id (`no-unused-vars`, `lint/suspicious/noExplicitAny`, `F401`), the error code (`TS2322`), or the test file. */
  id: string
  /** The file it fired in ('' when the output didn't say). */
  file: string
  /** The line that said so, cut short. */
  excerpt: string
}

/** At most this many causes are kept from one run. */
export const CAUSES_PER_RUN = 30
const EXCERPT_CAP = 240

// Strip ANSI colours: runners colour their output in a terminal-like pane.
// eslint-disable-next-line no-control-regex
export const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g

const clean = (p: string) => p.trim().replace(/^\.\//, '')

/** Every cause the output names, in order, each (kind, id, file) once. */
export function gateCausesOf(output: string): GateCause[] {
  if (!output) return []
  const text = output.replace(ANSI, '').replace(/\r/g, '')
  const out: GateCause[] = []
  const seen = new Set<string>()
  const add = (kind: GateCauseKind, id: string, file: string, line: string) => {
    const k = `${kind}\0${id}\0${file}`
    if (!id || seen.has(k) || out.length >= CAUSES_PER_RUN) return
    seen.add(k)
    out.push({ kind, id, file: clean(file), excerpt: line.trim().slice(0, EXCERPT_CAP) })
  }

  // ESLint's stylish format names the file on a line of its own, then its problems under it, up to a blank line.
  let eslintFile = ''
  for (const line of text.split('\n')) {
    let m: RegExpExecArray | null
    if (!line.trim()) {
      eslintFile = ''
      continue
    }

    // ── Lint ──
    // ESLint stylish: a file header, then "  12:5  error  message  rule-id".
    if (/^(?:\/|\.{0,2}\/?)[\w@.+/-]+\.[cm]?[jt]sx?$|^(?:\/|\.{0,2}\/?)[\w@.+/-]+\.(?:vue|svelte|astro)$/.test(line.trim()) && !/\s/.test(line.trim())) {
      eslintFile = line.trim()
      continue
    }
    m = /^\s+\d+:\d+\s+error\s+.+?\s{2,}((?:@[\w-]+\/)?[\w-]+(?:\/[\w-]+)*)\s*$/.exec(line)
    if (m) {
      add('lint-rule', m[1]!, eslintFile, line)
      continue
    }
    // ESLint compact / unix: "file.ts:12:5: message [Error/rule-id]"
    m = /^(\S+?):\d+:\d+:\s.*\[Error\/((?:@[\w-]+\/)?[\w-]+(?:\/[\w-]+)*)\]\s*$/.exec(line)
    if (m) {
      add('lint-rule', m[2]!, m[1]!, line)
      continue
    }
    // Biome: "src/a.ts:12:5 lint/suspicious/noExplicitAny ━━━━"
    m = /^(\S+?):\d+:\d+\s+(lint\/[\w]+\/[\w]+)\b/.exec(line)
    if (m) {
      add('lint-rule', m[2]!, m[1]!, line)
      continue
    }
    // Ruff: "pkg/a.py:12:5: F401 [*] `os` imported but unused"
    m = /^(\S+?\.pyi?):\d+:\d+:\s([A-Z]{1,4}\d{2,4})\b/.exec(line)
    if (m) {
      add('lint-rule', m[2]!, m[1]!, line)
      continue
    }

    // ── Types ──
    // tsc / vue-tsc: "src/a.ts(12,5): error TS2322: …" or "src/a.ts:12:5 - error TS2322: …"
    m = /^(\S+?)(?:\(\d+,\d+\)|:\d+:\d+)\s*[:-]\s*error\s+(TS\d{3,5})\b/.exec(line.trim())
    if (m) {
      add('type-error', m[2]!, m[1]!, line)
      continue
    }
    // mypy: "pkg/a.py:12: error: … [arg-type]"
    m = /^(\S+?\.pyi?):\d+(?::\d+)?:\s+error:\s.*\[([\w-]+)\]\s*$/.exec(line.trim())
    if (m) {
      add('type-error', `mypy:${m[2]!}`, m[1]!, line)
      continue
    }

    // ── Tests ──
    // Vitest / Jest: " FAIL  tests/a.test.ts > suite > case" or " FAIL  src/a.test.ts"
    m = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\b/.exec(line)
    if (m) {
      add('test-file', clean(m[1]!), m[1]!, line)
      continue
    }
    // Vitest's summary per file: " ❯ tests/a.test.ts (4 tests | 1 failed)"
    m = /^\s*[❯>]\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+\(\d+ tests?\s*\|\s*\d+ failed/.exec(line)
    if (m) {
      add('test-file', clean(m[1]!), m[1]!, line)
      continue
    }
    // pytest: "FAILED tests/test_a.py::test_x - AssertionError"
    m = /^FAILED\s+(\S+?\.py)::/.exec(line.trim())
    if (m) {
      add('test-file', clean(m[1]!), m[1]!, line)
      continue
    }
    // Playwright: "  1) [chromium] › tests/e2e/login.spec.ts:12:5 › logs in"
    m = /^\s*\d+\)\s+(?:\[[^\]]+\]\s+›\s+)?(\S+\.(?:spec|test)\.[cm]?[jt]sx?):\d+:\d+\s+›/.exec(line)
    if (m) {
      add('test-file', clean(m[1]!), m[1]!, line)
      continue
    }
  }
  return out
}
