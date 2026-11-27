// Classifying the Bash calls a session made into verification runs — tests,
// end-to-end suites, lint, typecheck, guard scripts, builds — and saying how
// long each took, how broad it was, and whether it passed.
//
// Two layers, output first: a runner's own summary ("Test Files 3 passed
// (3)", "12 passed in 1.4s") is the ground truth for breadth and duration,
// whatever the command line said. The command decides the category and, when
// the output is silent, the breadth: a path, a name pattern or a changed-files
// flag means a filtered run; a bare `pnpm test` means the whole suite.
//
// A command is a run only when it INVOKES a runner: the compound line is cut
// into segments (`&&`, `||`, `;`, `|`, newlines), each segment is reduced to
// what it actually executes (shell keywords, env assignments, `sudo`/`timeout`
// wrappers, `docker … exec <service>` and `sh -c "…"` peeled off), and a rule
// has to match there — at the program word, not somewhere in its arguments.
// A runner's name in a commit message, a `jt set … resolution=` text, a log
// file handed to cat/perl/wc, or a script made executable with chmod is not a
// run; neither is a loop that waits on a gate's log (the wait shows up as a
// slow call instead).
//
// Rules are data (regex sources), so a codebase can add its own in Codebase
// settings; the defaults cover the usual runners. Everything here is a
// heuristic over command text — reported as such, never as fact.
import type { TranscriptToolCall } from './transcripts'

export type VerificationCategory = 'test' | 'e2e' | 'lint' | 'typecheck' | 'guards' | 'build'
export const VERIFICATION_CATEGORIES: VerificationCategory[] = ['test', 'e2e', 'lint', 'typecheck', 'guards', 'build']

export interface VerificationRule {
  id: string
  category: VerificationCategory
  /**
   * A regex source matched (case-insensitive) against each command the line
   * invokes (see `invocationsOf`), quoted strings and redirects blanked. A
   * default rule must match at the program word (or its subcommand); a
   * codebase's own rule may match anywhere in the invocation.
   */
  pattern: string
}

export type VerificationScope = 'whole' | 'filtered' | 'unknown'

export interface VerificationRun {
  toolUseId: string
  at: string
  /** Wall time the agent waited (call → result); null when the result never landed. */
  wallMs: number | null
  category: VerificationCategory
  rule: string
  /** Which runner the output or command looked like ('' when unknown). */
  runner: string
  scope: VerificationScope
  command: string
  /** From the exit (is_error) and the runner summary; null when neither said. */
  passed: boolean | null
  timedOut: boolean
  background: boolean
  /** The runner's own duration, when it printed one. */
  reportedMs: number | null
  files: number | null
  tests: number | null
  failed: number | null
  /** Verification that ran inside something else — a pre-commit hook on `git commit`. */
  hidden: boolean
}

/** First match wins, so the specific (e2e, guards) sit above the general (test). */
export const DEFAULT_VERIFICATION_RULES: VerificationRule[] = [
  { id: 'playwright', category: 'e2e', pattern: String.raw`\bplaywright\s+test\b|\btest:e2e\b|\be2e\b.*\btest\b|\bcypress\s+run\b` },
  { id: 'vitest-e2e-config', category: 'e2e', pattern: String.raw`\bvitest\b.*\s-c\s+\S*e2e` },
  { id: 'bin-e2e', category: 'e2e', pattern: String.raw`(^|[\s/])bin/(test[-_])?e2e\b` },
  { id: 'guards', category: 'guards', pattern: String.raw`(^|[\s/])bin/check(\.ts|\.js|\.mjs)?\b|\bpnpm\s+(run\s+)?check\b|\bnpm\s+run\s+check\b` },
  { id: 'typecheck', category: 'typecheck', pattern: String.raw`\b(vue-)?tsc\b|\bnuxi\s+typecheck\b|\btypecheck\b|\bmypy\b|\bpyright\b` },
  { id: 'lint', category: 'lint', pattern: String.raw`\beslint\b|\bbiome\s+(check|lint)\b|\bruff\s+(check|format)\b|\bprettier\b.*--check|\boxlint\b|\bgolangci-lint\b|\bclippy\b|\bpnpm\s+(run\s+)?lint\b|\bnpm\s+run\s+lint\b` },
  { id: 'build', category: 'build', pattern: String.raw`\bnuxi?\s+build\b|\bnext\s+build\b|\bvite\s+build\b|\bpnpm\s+(run\s+)?build\b|\bnpm\s+run\s+build\b|\bcargo\s+build\b|\bgo\s+build\b` },
  { id: 'vitest', category: 'test', pattern: String.raw`\bvitest\b` },
  { id: 'jest', category: 'test', pattern: String.raw`\bjest\b` },
  { id: 'pytest', category: 'test', pattern: String.raw`\bpytest\b|python[3]?\s+-m\s+pytest\b` },
  { id: 'node-test', category: 'test', pattern: String.raw`\bnode\s+(--test\b|.*--test\b)|\bbun\s+test\b|\bdeno\s+test\b` },
  { id: 'cargo-go', category: 'test', pattern: String.raw`\bcargo\s+test\b|\bgo\s+test\b` },
  { id: 'npm-test', category: 'test', pattern: String.raw`\b(pnpm|npm|yarn|bun)\s+(run\s+)?test(:\w+)?\b` },
  // A codebase's own test scripts: bin/test, bin/test-unit, bin/test-fe.ts …
  { id: 'bin-test', category: 'test', pattern: String.raw`(^|[\s/])bin/test([-_][\w-]+)?\b` },
]

const FILTER_FLAGS = /(^|\s)(-t|-g|-k|--testNamePattern|--grep|--changed|--related|--only|--filter|--spec|--file)(\s|=|$)/
const PATH_ARG = /(^|\s)(\.\/|\/)?[\w@./-]+\.(test|spec)\.[cm]?[jt]sx?(\s|$)|(^|\s)(\.\/)?[\w./-]*(tests?|__tests__|spec)\/[\w./-]+(\s|$)|(^|\s)(\.\/)?[\w./-]*test_[\w]+\.py(\s|$)/
const TIMEOUT_TEXT = /Command timed out after|\btimed out\b.*\b(after|ms|s)\b|exit code 124\b/i
// `git commit`, `git -C dir -c k=v commit` — the subcommand, not a path that ends in "commit" (.husky/pre-commit).
const COMMIT = /\bgit\b(?:\s+(?:-[cC]\s+\S+|--[\w-]+(?:=\S+)?))*\s+commit\b/
const HOOK_MARKERS = /husky|lint-staged|pre-commit|Test Files|Tests:|passed in [\d.]+s|✖ \d+ problems?/
const HIDDEN_COMMIT_MS = 5000

/** Strip `cd x && ` / `cd x; ` prefixes and env assignments so rules see the verb. */
export function commandVerb(command: string): string {
  let c = command.trim()
  for (;;) {
    const m = /^(?:cd\s+\S+\s*(?:&&|;)\s*|[A-Z_][A-Z0-9_]*=\S+\s+)/.exec(c)
    if (!m) break
    c = c.slice(m[0].length)
  }
  return c
}

export interface CompiledRule {
  rule: VerificationRule
  re: RegExp
  /** A codebase's own rule (not one of the defaults): it may match anywhere in an invocation, not only at the program word. */
  own: boolean
}

const DEFAULT_RULE_SET: ReadonlySet<VerificationRule> = new Set(DEFAULT_VERIFICATION_RULES)

/** Compile a rule set, dropping any pattern that doesn't compile (a bad codebase override must not break the page). */
export function compileRules(rules: VerificationRule[]): CompiledRule[] {
  const out: CompiledRule[] = []
  for (const rule of rules) {
    try {
      out.push({ rule, re: new RegExp(rule.pattern, 'i'), own: !DEFAULT_RULE_SET.has(rule) })
    } catch {
      /* skipped */
    }
  }
  return out
}

// ── What a shell line invokes ───────────────────────────────────────────────

/** One command a shell line executes, reduced to the program and its arguments. */
export interface Invocation {
  /** The top-level segment it came from, as typed. */
  segment: string
  /** The program and its arguments, as typed (wrappers, keywords and env assignments peeled off). */
  text: string
  /** `text` with quoted strings emptied and redirects dropped — what rules are matched against. */
  blank: string
  /** How far into `blank` the program word reaches (launcher prefix, program, a bare subcommand): a default rule must match before this. */
  head: number
}

/** Commands that read, move or report on things — never a verification run, whatever their arguments name. */
const DATA_COMMANDS = new Set([
  'cat', 'bat', 'less', 'more', 'head', 'tail', 'wc', 'nl', 'tee', 'sort', 'uniq', 'cut', 'tr', 'paste', 'column', 'rev', 'xxd', 'od', 'strings',
  'grep', 'egrep', 'fgrep', 'rg', 'ugrep', 'ag', 'ack', 'sed', 'awk', 'gawk', 'perl', 'jq', 'yq', 'diff', 'cmp', 'comm',
  'echo', 'printf', 'ls', 'find', 'fd', 'tree', 'stat', 'file', 'du', 'df', 'which', 'type', 'whereis', 'readlink', 'realpath', 'basename', 'dirname',
  'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'ln', 'chmod', 'chown', 'tar', 'zip', 'unzip', 'gzip', 'gunzip',
  'cd', 'pushd', 'popd', 'export', 'unset', 'set', 'alias', 'source', '.', 'read', 'true', 'false', 'test', '[', '[[', ':', 'return', 'exit', 'break', 'continue', 'done', 'fi', 'esac',
  'sleep', 'wait', 'kill', 'pkill', 'pgrep', 'ps', 'lsof', 'top', 'date', 'open', 'pbcopy', 'pbpaste', 'curl', 'wget', 'ssh', 'scp', 'rsync',
  'git', 'gh', 'jt', 'herdr', 'code',
])
const SHELL_KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', 'time', '!', '{', '(', 'for', 'case'])
/** `sudo x`, `nohup x`, … — the program is what follows (and its own flags). */
const WRAPPERS = new Set(['sudo', 'nohup', 'command', 'exec', 'nice', 'caffeinate', 'env', 'stdbuf', 'unbuffer', 'time'])
const TIMEOUTS = new Set(['timeout', 'gtimeout'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash'])
const CONTAINERS = new Set(['docker', 'podman', 'docker-compose', 'nerdctl'])
const CONTAINER_VALUE_FLAGS = new Set(['-e', '--env', '--env-file', '-u', '--user', '-w', '--workdir', '--index', '--name', '-v', '--volume', '-p', '--publish', '--network', '--entrypoint'])
/** Programs that run another: the runner is the first word after them that isn't theirs. */
const LAUNCHERS = new Set(['pnpm', 'npm', 'yarn', 'bun', 'bunx', 'npx', 'pnpx', 'node', 'deno', 'tsx', 'python', 'python3', 'uv', 'poetry', 'pipx', 'make', 'just', 'cargo', 'go', 'bundle', 'rake', 'turbo', 'nx', 'dotenv', 'cross-env'])
const LAUNCHER_WORDS = new Set(['exec', 'run', 'dlx', 'x', '--'])
const LAUNCHER_VALUE_FLAGS = new Set(['--filter', '-F', '-C', '--dir', '--prefix', '--workspace', '--cwd', '--project'])
const PACKAGE_MANAGERS = new Set(['pnpm', 'npm', 'yarn', 'bun'])
const PACKAGE_CHORES = new Set([
  'view', 'info', 'show', 'ls', 'list', 'll', 'why', 'outdated', 'install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'dedupe', 'prune',
  'config', 'cache', 'store', 'link', 'unlink', 'pack', 'publish', 'init', 'create', 'audit', 'rebuild', 'import', 'fetch', 'bin', 'root', 'prefix', 'help', 'login', 'logout', 'whoami', 'pm', 'patch', 'patch-commit', 'approve-builds', 'self-update', 'setup', 'env',
])
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/
const REDIRECT = /^(?:\d*|&)(?:>>?|<)/
const MAX_NESTING = 3

/** Split on whitespace outside quotes; tokens keep their quotes. */
export function shellWords(text: string): string[] {
  const out: string[] = []
  let cur = ''
  let q: '"' | "'" | '' = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (q) {
      cur += ch
      if (ch === '\\' && q === '"') cur += text[++i] ?? ''
      else if (ch === q) q = ''
    } else if (ch === '"' || ch === "'") {
      q = ch
      cur += ch
    } else if (ch === '\\') {
      cur += ch + (text[++i] ?? '')
    } else if (/\s/.test(ch)) {
      if (cur) out.push(cur)
      cur = ''
    } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

const blankQuotes = (token: string) => token.replace(/"(?:[^"\\]|\\.)*"?/g, '""').replace(/'[^']*'?/g, "''")
const unquote = (token: string) => {
  const m = /^(["'])([\s\S]*)\1$/.exec(token)
  if (!m) return token
  return m[1] === '"' ? m[2]!.replace(/\\(["\\$`])/g, '$1') : m[2]!
}

/**
 * What one segment of a shell line executes. Usually one invocation; a
 * `sh -c "a && b"` (bare, or behind `docker … exec <service>`) gives one per
 * command inside it; a segment that only moves data around (cat, grep, jq,
 * git, jt, a `[ … ]` test, a bare assignment) gives none.
 */
export function invocationsOf(segment: string, top = segment, depth = 0): Invocation[] {
  const toks = shellWords(segment)
  for (;;) {
    let t = toks[0]
    if (t === undefined) return []
    // `(cd x`, `{ cmd` — a group opener stuck to its first word.
    if (t.length > 1 && (t[0] === '(' || t[0] === '{') && t[1] !== '(') {
      toks[0] = t = t.slice(1)
    }
    // `f=$(ls a || ls b)` is cut at the `||` inside it: what this segment runs is the substitution's command.
    const sub = /^(?:[A-Za-z_][A-Za-z0-9_]*=)?\$\((.*)$/.exec(t)
    if (sub && !t.endsWith(')')) {
      if (sub[1]) toks[0] = sub[1]
      else toks.shift()
      continue
    }
    if (SHELL_KEYWORDS.has(t) || ENV_ASSIGN.test(t)) {
      toks.shift()
      continue
    }
    if (WRAPPERS.has(t)) {
      toks.shift()
      while (toks[0]?.startsWith('-')) toks.shift()
      continue
    }
    if (TIMEOUTS.has(t)) {
      toks.shift()
      while (toks[0]?.startsWith('-')) {
        // `-s KILL`, `-k 5s` carry a value; `--signal=KILL`, `--foreground` don't.
        const flag = toks.shift()!
        if (/^-[sk]$/.test(flag)) toks.shift()
      }
      toks.shift() // the duration
      continue
    }
    break
  }

  const first = toks[0]!
  // `docker compose … exec -T app <cmd>`, `docker exec $C <cmd>`, `$DC exec app <cmd>`: the command runs inside.
  const containerish = CONTAINERS.has(first) || /^"?\$\{?=?[A-Za-z_]/.test(first)
  if (containerish) {
    const at = toks.findIndex((t, i) => i > 0 && (t === 'exec' || t === 'run'))
    if (at > 0) {
      let i = at + 1
      while (i < toks.length && toks[i]!.startsWith('-')) i += CONTAINER_VALUE_FLAGS.has(toks[i]!) ? 2 : 1
      i++ // the service / container / image
      const inner = toks.slice(i).join(' ')
      return inner && depth < MAX_NESTING ? invocationsOf(inner, top, depth + 1) : []
    }
    // `docker compose ps`, `docker logs`, `docker compose up -d` — housekeeping.
    if (CONTAINERS.has(first)) return []
  }
  // `sh -c "…"`, `bash -lc '…'`: what runs is the string. `bash script.sh` runs the script.
  if (SHELLS.has(first)) {
    const c = toks.findIndex((t, i) => i > 0 && /^-[a-z]*c$/.test(t))
    if (c > 0 && toks[c + 1] !== undefined) {
      if (depth >= MAX_NESTING) return []
      return shellSegments(unquote(toks[c + 1]!)).flatMap((seg) => invocationsOf(seg, top, depth + 1))
    }
    toks.shift()
    while (toks[0]?.startsWith('-')) toks.shift()
    if (!toks.length) return []
  }

  // Redirects are plumbing, and a trailing `&` / `)` is punctuation.
  const args: string[] = []
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (REDIRECT.test(t)) {
      if (/^(?:\d*|&)(?:>>?|<)$/.test(t)) i++ // a bare operator: its target is the next word
      continue
    }
    if (t === '&' || t === ')' || t === '}') continue
    // `(cd x && pnpm test)`: the group's closer sticks to the last word.
    args.push(/^[^('"`]+\)+$/.test(t) ? t.replace(/\)+$/, '') : t)
  }
  if (!args.length) return []

  // The launcher prefix (`pnpm --filter x exec`, `python -m`), then the program.
  let p = 0
  if (LAUNCHERS.has(args[0]!)) {
    p = 1
    while (p < args.length) {
      const t = args[p]!
      if (LAUNCHER_VALUE_FLAGS.has(t)) p += 2
      else if (t.startsWith('-') || LAUNCHER_WORDS.has(t)) p++
      else break
    }
    // `npm view vitest version`, `pnpm install`, `pnpm why eslint`: the package manager's own business.
    if (PACKAGE_MANAGERS.has(args[0]!) && PACKAGE_CHORES.has(args[p] ?? '')) return []
  } else if (!args[0]!.includes('/') && DATA_COMMANDS.has(args[0]!)) {
    return []
  }
  // The head reaches through the program word — and a bare subcommand after it (`nuxt typecheck`, `tnt verification-sweep`).
  const blanks = args.map(blankQuotes)
  let last = Math.min(p, blanks.length - 1)
  if (last + 1 < blanks.length && /^[A-Za-z][\w:-]*$/.test(blanks[last + 1]!)) last++
  const head = blanks.slice(0, last + 1).join(' ').length
  return [{ segment: top, text: args.join(' '), blank: blanks.join(' '), head }]
}

/** Every command a (compound) shell line invokes, in order. */
export function commandInvocations(command: string): Invocation[] {
  return shellSegments(command).flatMap((seg) => invocationsOf(seg))
}

/** Does the rule fire on this invocation — at its program word for a default rule, anywhere for a codebase's own. */
function invokes(c: CompiledRule, inv: Invocation): boolean {
  const m = c.re.exec(inv.blank)
  if (!m) return false
  return c.own || m.index < inv.head
}

/**
 * Classify one tool call. Returns null for anything that isn't a Bash
 * verification run (or a commit that hid one).
 */
export function classifyVerification(call: TranscriptToolCall, compiled = compileRules(DEFAULT_VERIFICATION_RULES)): VerificationRun | null {
  if (call.name !== 'Bash') return null
  const command = typeof call.input.command === 'string' ? call.input.command : ''
  if (!command) return null
  const verb = commandVerb(command)
  const output = call.resultText
  const timedOut = TIMEOUT_TEXT.test(output)

  // Rule order decides (the specific sit above the general); within a rule, the first command that invokes it.
  const invocations = commandInvocations(command)
  let match: { rule: VerificationRule; re: RegExp } | null = null
  let ran: Invocation | null = null
  for (const c of compiled) {
    const inv = invocations.find((i) => invokes(c, i))
    if (inv) {
      match = c
      ran = inv
      break
    }
  }
  let hidden = false
  if (!match && COMMIT.test(verb)) {
    // A slow commit, or one whose output reads like a runner: a hook ran verification.
    const slow = (call.durationMs ?? 0) >= HIDDEN_COMMIT_MS
    if (!(slow || HOOK_MARKERS.test(output))) return null
    const cat = /Test Files|Tests:|passed in [\d.]+s/.test(output) ? 'test' : /eslint|✖ \d+ problems?|lint-staged|prettier/i.test(output) ? 'lint' : 'guards'
    match = { rule: { id: 'pre-commit', category: cat as VerificationCategory, pattern: '' }, re: COMMIT }
    hidden = true
  }
  if (!match) return null

  // What ran: the invocation the rule fired on (a hidden hook has only the commit itself — its message says nothing about the run).
  const commit = hidden ? shellSegments(command).find((seg) => COMMIT.test(seg)) : undefined
  const ranText = ran?.text ?? blankQuotes(commit ?? verb)
  const summary = parseRunnerOutput(output)
  const runner = summary.runner || runnerFromCommand(ranText)
  const errored = call.isError || /\b(FAIL|failed)\b/.test(summary.statusLine ?? '')
  let passed: boolean | null = null
  if (summary.failed !== null) passed = summary.failed === 0 && !call.isError
  else if (call.resultAt) passed = !call.isError && !timedOut
  if (timedOut) passed = false

  let scope: VerificationScope = 'unknown'
  const filteredByCommand = FILTER_FLAGS.test(ranText) || PATH_ARG.test(ranText)
  if (filteredByCommand) scope = 'filtered'
  else if (match.rule.category === 'test' || match.rule.category === 'e2e') scope = 'whole'
  else scope = 'whole'
  // The output outranks the command: a "whole" run that touched one file was filtered.
  if (scope === 'whole' && summary.files !== null && summary.files <= 1 && (match.rule.category === 'test' || match.rule.category === 'e2e')) scope = 'filtered'

  return {
    toolUseId: call.id,
    at: call.at,
    wallMs: call.durationMs,
    category: match.rule.category,
    rule: match.rule.id,
    runner,
    scope,
    // The segment that ran it — for a hidden hook, the commit — not the cd/env/heredoc chain around it.
    command: focusCommand(ran?.segment ?? commit ?? command, runner) || command.slice(0, 300),
    passed: errored && passed === null ? false : passed,
    timedOut,
    background: call.background,
    reportedMs: summary.durationMs,
    files: summary.files,
    tests: summary.tests,
    failed: summary.failed,
    hidden,
  }
}

interface RunnerSummary {
  runner: string
  files: number | null
  tests: number | null
  failed: number | null
  durationMs: number | null
  statusLine: string | null
}

const toMs = (v: string, unit: string) => {
  const x = parseFloat(v)
  if (!Number.isFinite(x)) return null
  return unit === 'ms' ? x : unit === 'm' ? x * 60_000 : x * 1000
}

/** Pull counts and duration out of a runner's summary. Vitest, Jest, pytest, Playwright, ESLint, tsc. */
export function parseRunnerOutput(out: string): RunnerSummary {
  const none: RunnerSummary = { runner: '', files: null, tests: null, failed: null, durationMs: null, statusLine: null }
  if (!out) return none
  // Vitest:  Test Files  1 failed | 3 passed (4)   /   Tests  12 passed (12)   /   Duration  1.23s
  let m = /Test Files\s+([^\n(]*)\((\d+)\)/.exec(out)
  if (m) {
    const files = parseInt(m[2]!, 10)
    const tm = /\n\s*Tests\s+([^\n(]*)\((\d+)\)/.exec(out)
    const failedFiles = /(\d+) failed/.exec(m[1]!)
    const failedTests = tm ? /(\d+) failed/.exec(tm[1]!) : null
    const dm = /Duration\s+([\d.]+)(ms|s|m)\b/.exec(out)
    return {
      runner: 'vitest',
      files,
      tests: tm ? parseInt(tm[2]!, 10) : null,
      failed: failedTests ? parseInt(failedTests[1]!, 10) : failedFiles ? parseInt(failedFiles[1]!, 10) : 0,
      durationMs: dm ? toMs(dm[1]!, dm[2]!) : null,
      statusLine: m[0],
    }
  }
  // Jest:  Test Suites: 1 failed, 3 passed, 4 total   /   Tests: … total   /   Time: 1.2 s
  m = /Test Suites:\s*([^\n]*?)(\d+) total/.exec(out)
  if (m) {
    const tm = /Tests:\s*([^\n]*?)(\d+) total/.exec(out)
    const f = tm ? /(\d+) failed/.exec(tm[1]!) : /(\d+) failed/.exec(m[1]!)
    const dm = /Time:\s*([\d.]+)\s*(ms|s|m)\b/.exec(out)
    return { runner: 'jest', files: parseInt(m[2]!, 10), tests: tm ? parseInt(tm[2]!, 10) : null, failed: f ? parseInt(f[1]!, 10) : 0, durationMs: dm ? toMs(dm[1]!, dm[2]!) : null, statusLine: m[0] }
  }
  // Playwright:  12 passed (1.2m)   /   2 failed
  m = /(\d+) passed \(([\d.]+)(ms|s|m)\)/.exec(out)
  if (m && /playwright|spec\.ts|Running \d+ tests? using/i.test(out)) {
    const f = /(\d+) failed/.exec(out)
    const total = parseInt(m[1]!, 10) + (f ? parseInt(f[1]!, 10) : 0)
    return { runner: 'playwright', files: null, tests: total, failed: f ? parseInt(f[1]!, 10) : 0, durationMs: toMs(m[2]!, m[3]!), statusLine: m[0] }
  }
  // pytest:  === 12 passed, 1 failed in 1.23s ===   /   collected 13 items
  m = /=+\s*([^\n=]*?\b(?:passed|failed|error|errors)\b[^\n=]*?)\s+in\s+([\d.]+)s/.exec(out)
  if (m) {
    const passed = /(\d+) passed/.exec(m[1]!)
    const failed = /(\d+) failed/.exec(m[1]!)
    const errors = /(\d+) errors?/.exec(m[1]!)
    const collected = /collected (\d+) items?/.exec(out)
    const tests = collected ? parseInt(collected[1]!, 10) : (passed ? parseInt(passed[1]!, 10) : 0) + (failed ? parseInt(failed[1]!, 10) : 0)
    return { runner: 'pytest', files: null, tests, failed: (failed ? parseInt(failed[1]!, 10) : 0) + (errors ? parseInt(errors[1]!, 10) : 0), durationMs: toMs(m[2]!, 's'), statusLine: m[0] }
  }
  // ESLint:  ✖ 3 problems (2 errors, 1 warning)
  m = /✖ (\d+) problems? \((\d+) errors?/.exec(out)
  if (m) return { runner: 'eslint', files: null, tests: null, failed: parseInt(m[2]!, 10), durationMs: null, statusLine: m[0] }
  // tsc:  Found 2 errors.
  m = /Found (\d+) errors?/.exec(out)
  if (m) return { runner: 'tsc', files: null, tests: null, failed: parseInt(m[1]!, 10), durationMs: null, statusLine: m[0] }
  return none
}

function runnerFromCommand(verb: string): string {
  const m = /\b(vitest|jest|pytest|playwright|cypress|eslint|biome|ruff|prettier|tsc|vue-tsc|mypy|pyright|cargo|go)\b/.exec(verb)
  if (m) return m[1]!
  // A codebase's own script is its own runner: bin/check, bin/test-fe.
  const script = /(?:^|[\s/])(bin\/(?:check|(?:test[-_])?e2e|test(?:[-_][\w-]+)?))\b/.exec(verb)
  return script ? script[1]! : ''
}

/** Split a shell line at `&&`, `||`, `;`, `|` and newlines outside quotes (a `;` inside a sed script or a `-c "…"` string stays put). */
export function shellSegments(command: string): string[] {
  // Heredoc bodies are data, not commands: cut each one (from its `<<WORD`
  // line's end to the terminator line) and join backslash-newline continuations.
  command = command
    .replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, (m) => m.slice(0, m.indexOf('\n')))
    .replace(/\\\r?\n/g, ' ')
  const out: string[] = []
  let cur = ''
  let q: '"' | "'" | '' = ''
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (q) {
      cur += ch
      if (ch === '\\' && q === '"') cur += command[++i] ?? ''
      else if (ch === q) q = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      q = ch
      cur += ch
    } else if (ch === '\\') {
      cur += ch + (command[++i] ?? '')
    } else if ((ch === '&' || ch === '|') && command[i + 1] === ch) {
      out.push(cur)
      cur = ''
      i++
    } else if (ch === ';' || ch === '|' || ch === '\n') {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

/**
 * The part of a compound command that ran the verification: drop `cd …`,
 * VAR=… prefixes and housekeeping, and keep the first segment that names the
 * runner (else a tool-like one, else the longest). Agents wrap runs in
 * cd/env/cleanup chains that would otherwise make every command unique.
 */
export function focusCommand(command: string, runner = ''): string {
  const segments = shellSegments(command)
    .map((seg) => seg.replace(/^(?:do|then|else|\{)\s+/, '').replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, '').trim())
    .filter((seg) => seg && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(seg) && !/^cd\s/.test(seg) && !/^(?:export|set|true|rm|mkdir|sleep|echo|cat|ls|tail|head|grep|sed|awk|wait|kill|pkill|test|\[)\b/.test(seg))
  if (!segments.length) return command.replace(/\s+/g, ' ').trim().slice(0, 120)
  const named = runner ? segments.find((seg) => new RegExp(`\\b${runner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(seg)) : undefined
  const toolish = named ?? segments.find((seg) => /\b(?:vitest|jest|mocha|pytest|playwright|cypress|eslint|biome|ruff|tsc|vue-tsc|nuxi|mypy|pyright|cargo|go|make|npm|pnpm|yarn|bun|npx|docker|python3?|node|rake|bundle|gradle|mvn)\b/.test(seg))
  const pick = toolish ?? segments.reduce((a, b) => (b.length > a.length ? b : a))
  return pick.slice(0, 120)
}
