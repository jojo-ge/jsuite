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
// into segments (`&&`, `||`, `;`, `|`, `&`, newlines), each segment is reduced to
// what it actually executes (shell keywords, env assignments, `sudo`/`timeout`
// wrappers, `docker … exec <service>` and `sh -c "…"` peeled off:
// shellLine.ts, which cuts and peels a line for every reader), and a rule has
// to match there — at the program word, not somewhere in its arguments.
// A runner's name in a commit message, a `jt set … resolution=` text, a log
// file handed to cat/perl/wc, or a script made executable with chmod is not a
// run, and neither is a `git commit`, whatever its hook printed. A loop that
// waits on a run (`until grep -q … sweep.log; do sleep 10; done`, `while pgrep
// -f bin/check`) is not a run of its own: its wait is added to the run it
// waits on (`verificationRunsOf`).
//
// A line that runs several gates (`./tnt test-unit > a.log; ./tnt check`) is
// one run per gate. The transcript times the call, not its parts, so they
// share its time evenly, and each keeps the call's own start and span beside
// its estimate (`call`).
//
// A gate, alone on its line or not, has an outcome only where the line shows
// it (`readOutcomes`): the exit it echoes (`echo "check $?"`), the line's own
// exit when that is the gate's, or the runner's summary. After `./tnt check >
// c.log; echo done` or `./tnt check | tail`, the exit is the echo's, or the tail's.
// A green summary says nothing where a red one may be missing: beside the part of a
// long output that wasn't kept, or when it is Vitest's Tests line alone.
//
// A codebase's runner wrapper (`./tnt check`, `tnt test-be`, `./jsuite x`)
// runs `bin/<name>`, so it is matched as that script too.
//
// Rules are data (regex sources), so a codebase can add its own in Codebase
// settings; the defaults cover the usual runners. Everything here is a
// heuristic over command text — reported as such, never as fact.
import type { TranscriptToolCall } from './transcripts'
import { gateCausesOf, type GateCause } from '../../app/utils/gateCauses'
import { INTERPRETERS, OPENS_FUNCTION, OPENS_GROUP, REDIRECT, commandInvocations, filesWritten, invocationsOf, peelSegment, shellSegments, shellString, shellWords, splitShell, unquote, type Invocation, type ShellPart } from './shellLine'
import type { VerificationCategory, VerificationRule } from './verificationRules'

export type VerificationScope = 'whole' | 'filtered' | 'unknown'

/** The measured start and span of a call that ran several gates, as each of its runs (the nth `of` them) keeps it: to its end, or to where the last loop that waited on a job it left running let go. */
export interface CallSpan {
  at: string
  /** null when nothing said when it ended. */
  wallMs: number | null
  n: number
  of: number
}

export interface VerificationRun {
  toolUseId: string
  at: string
  /** Wall time the run took (call → result; for a background run, launch → its notice); null when neither landed. The part sums use: with `call`, an even share of the call's time (with the wait loops on this gate, `waitedMs`). */
  wallMs: number | null
  /** Set when the call ran several gates: this is the nth of them, so its own `at` and `wallMs` are estimates, and what was measured is here. */
  call?: CallSpan
  category: VerificationCategory
  rule: string
  /** Which runner the output or command looked like ('' when unknown). */
  runner: string
  scope: VerificationScope
  command: string
  /** The gate's own exit, else its runner's summary; null when the line showed neither (`readOutcomes`). */
  passed: boolean | null
  timedOut: boolean
  background: boolean
  /** The runner's own duration, when it printed one. */
  reportedMs: number | null
  files: number | null
  tests: number | null
  failed: number | null
  /** Time spent in wait loops on this run after it was launched (already in `wallMs`). */
  waitedMs: number
  /**
   * What a failed run's output says made it fail — lint rules, type error
   * codes, failing test files (app/utils/gateCauses.ts); [] for a run that
   * didn't fail or whose output is in no shape jTicket reads. Kept in the
   * session digest, so Gate health still has them after the transcript goes.
   */
  causes?: GateCause[]
  /** How many file edits the session had made before this run started (sessionMetrics.ts) — two runs with the same count had no edit between them. */
  editsBefore?: number
}

/** First match wins, so the specific (e2e, guards) sit above the general (test). */
export const DEFAULT_VERIFICATION_RULES: VerificationRule[] = [
  { id: 'playwright', category: 'e2e', pattern: String.raw`\bplaywright\s+test\b|\btest:e2e\b|\be2e\b.*\btest\b|\bcypress\s+run\b` },
  { id: 'vitest-e2e-config', category: 'e2e', pattern: String.raw`\bvitest\b.*\s-c\s+\S*e2e` },
  { id: 'bin-e2e', category: 'e2e', pattern: String.raw`(^|[\s/])bin/(test[-_])?e2e\b` },
  { id: 'tnt-sweep', category: 'guards', pattern: String.raw`(^|[\s/])tnt\s+verification-sweep\b` },
  // Its --dry-run checks nothing.
  { id: 'jsuite-verify', category: 'guards', pattern: String.raw`(^|[\s/])jsuite\s+verify\b(?!.*\s--dry-run\b)` },
  { id: 'guards', category: 'guards', pattern: String.raw`(^|[\s/])bin/check(\.ts|\.js|\.mjs)?\b|\bpnpm\s+(run\s+)?check\b|\bnpm\s+run\s+check\b` },
  { id: 'typecheck', category: 'typecheck', pattern: String.raw`\b(vue-)?tsc\b|\bnuxi\s+typecheck\b|\btypecheck\b|\bmypy\b|\bpyright\b` },
  { id: 'lint', category: 'lint', pattern: String.raw`\beslint\b|\bbiome\s+(check|lint)\b|\bruff\s+(check|format)\b|\bprettier\b.*--check|\boxlint\b|\bgolangci-lint\b|\bclippy\b|\bpnpm\s+(run\s+)?lint\b|\bnpm\s+run\s+lint\b|(^|[\s/])bin/lint([-_][\w-]+)?\b` },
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

const FILTER_FLAGS = /(^|\s)(-t|-g|-k|--testNamePattern|--grep|--changed|--related|--only|--filter|--spec|--file|--light)(\s|=|$)/
const PATH_ARG = /(^|\s)(\.\/|\/)?[\w@./-]+\.(test|spec)\.[cm]?[jt]sx?(\s|$)|(^|\s)(\.\/)?[\w./-]*(tests?|__tests__|spec)\/[\w./-]+(\s|$)|(^|\s)(\.\/)?[\w./-]*test_[\w]+\.py(\s|$)/
/** What a gate counts a branch's changes from (`jsuite verify --base proj/PROJ-7-x`): a ref with slashes, not a path it runs on. */
const BASE_REF = /\s--base(\s+|=)\S+/g
/**
 * Whether a command names what it runs on: a positional path after the verb
 * (`bin/test-fe.ts layers/ui/components/`, `pnpm vitest run src/cart/`) or a
 * variable standing for one (`bin/test-unit.ts $spec`, `${=FILES}`, `"${SPECS[@]}"`). A redirect's target,
 * a flag and anything after a pipe or `&&` are not one; neither is the script
 * itself (`bin/check.ts`, `node bin/test.ts`).
 */
export function namesTarget(ranText: string): boolean {
  const tokens = ranText.trim().split(/\s+/)
  let scriptSeen = false
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.replace(/^['"]|['"]$/g, '')
    if (/^(\||\|\||&&|;)$/.test(t)) break
    if (/^\d?>>?$|^&>$/.test(t)) {
      i++
      continue
    }
    if (/^\d?>/.test(t) || t.startsWith('-') || !t) continue
    const pathy = t.includes('/') && !/^https?:/.test(t)
    if (i === 0 || (i === 1 && INTERPRETERS.test(tokens[0]!))) {
      if (pathy) scriptSeen = true
      continue
    }
    if (pathy && !scriptSeen && i > 0 && tokens.slice(0, i).every((x) => !x.includes('/')) && INTERPRETERS.test(tokens[i - 1]!)) {
      scriptSeen = true
      continue
    }
    if (pathy || /^\$(\{?=?\w+(\[[@*]\])?\}?|@|\*|\{@\})$/.test(t)) return true
  }
  return false
}

/** The harness cut the call short: it says so on a line of its own. */
const CALL_TIMED_OUT = /^Command timed out after/m
/** What a gate printed says it ran out of time; the harness's own line is about the call. */
const saysTimedOut = (output: string) => /\btimed out\b.*\b(after|ms|s)\b|exit code 124\b/i.test(output.replace(/Command timed out after[^\n]*/g, ''))
/** What the harness puts before the output of a call that failed. */
const CALL_EXIT = /^Exit code (\d+)(?:\n|$)/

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

// ── The gates a line runs ───────────────────────────────────────────────────

/** Does the rule fire on this invocation — at its program word for a default rule, anywhere for a codebase's own. */
function invokes(c: CompiledRule, inv: Invocation): boolean {
  const fires = (text: string, head: number) => {
    const m = c.re.exec(text)
    return !!m && (c.own || m.index < head)
  }
  return fires(inv.blank, inv.head) || (!!inv.script && fires(inv.script, inv.family.length))
}

/** A gate a line runs: its rule, the command that runs it, and which of the line's parts (`splitShell`) that is. */
interface Gate {
  rule: VerificationRule
  inv: Invocation
  part: number
}

/** The gates a line runs, in order. For each command, rule order decides (the specific sit above the general). */
function gatesOf(parts: ShellPart[], compiled: CompiledRule[]): Gate[] {
  return parts.flatMap(({ text }, part) =>
    invocationsOf(text)
      .filter((inv) => !/\s--help(\s|$)/.test(inv.blank))
      .flatMap((inv) => {
        const hit = compiled.find((c) => invokes(c, inv))
        return hit ? [{ rule: hit.rule, inv, part }] : []
      }),
  )
}

/** One tool call's runs: one per gate its line runs, in order; [] for anything that isn't a Bash call invoking a known runner. */
export function classifyVerification(call: TranscriptToolCall, compiled = compileRules(DEFAULT_VERIFICATION_RULES)): VerificationRun[] {
  return launchOf(call, compiled)?.runs ?? []
}

/** A call that ran gates, kept for the wait loops that come after it. */
interface Launch {
  call: TranscriptToolCall
  parts: ShellPart[]
  gates: Gate[]
  /** One per gate, in the same order. */
  runs: VerificationRun[]
  /** The files each gate writes its output to, in the same order. */
  files: string[][]
  /** The runs whose own exit is known: it stands over any summary. */
  exits: Set<VerificationRun>
}

function launchOf(call: TranscriptToolCall, compiled: CompiledRule[]): Launch | null {
  if (call.name !== 'Bash') return null
  const command = typeof call.input.command === 'string' ? call.input.command : ''
  if (!command || isWaitLoop(command)) return null
  const parts = splitShell(command)
  const gates = gatesOf(parts, compiled)
  if (!gates.length) return null
  const files = filesOf(parts, gates)
  // The call's result is the whole line's, so each run starts from the command alone…
  const runs = gates.map((g, i) => {
    // Gates inside one `sh -c "…"` share a part: there the command is the gate's own.
    const alone = gates.filter((x) => x.part === g.part).length === 1
    const run = runOf(call, command, g.rule, alone ? g.inv : { ...g.inv, segment: g.inv.text })
    return gates.length > 1 ? { ...run, call: { at: call.at, wallMs: call.durationMs, n: i + 1, of: gates.length } } : run
  })
  const launch: Launch = { call, parts, gates, files, runs, exits: new Set() }
  if (runs.length > 1) shareTime(launch, call.durationMs)
  // …and takes from the output and the exit what is shown to be its own.
  const code = call.background ? (call.exitCode ?? null) : CALL_TIMED_OUT.test(call.resultText) ? 'cut' : !call.resultAt ? null : call.isError ? Number(CALL_EXIT.exec(call.resultText)?.[1] ?? 1) : 0
  readOutcomes(launch, { ...outputOf(call), text: call.resultText.replace(CALL_EXIT, '') }, code, printedBy(parts, gates, files))
  return launch
}

/** Split a call's time evenly between its gates, one after another: together they are the call's, whatever each really took. */
function shareTime({ call, runs }: Launch, total: number | null) {
  const each = total === null ? 0 : Math.floor(total / runs.length)
  runs.forEach((run, i) => {
    run.at = total === null ? call.at : new Date(Date.parse(call.at) + i * each).toISOString()
    run.wallMs = total === null ? null : i === runs.length - 1 ? total - i * each : each
  })
  setSpan(runs, total)
}

/** Record how long a several-gate call took on each of its runs. */
function setSpan(runs: VerificationRun[], wallMs: number | null) {
  for (const run of runs) if (run.call) run.call.wallMs = wallMs
}

/** A gate's run as its command tells it: what came of it is for `readOutcomes` to say. */
function runOf(call: TranscriptToolCall, command: string, rule: VerificationRule, ran: Invocation): VerificationRun {
  const runner = runnerFromCommand(ran.text) || runnerFromCommand(ran.script)
  const target = ran.text.replace(BASE_REF, '')
  return {
    toolUseId: call.id,
    at: call.at,
    wallMs: call.durationMs,
    category: rule.category,
    rule: rule.id,
    runner,
    scope: FILTER_FLAGS.test(target) || PATH_ARG.test(target) || namesTarget(target) ? 'filtered' : 'whole',
    // The segment that ran it, not the cd/env/heredoc chain around it.
    command: focusCommand(ran.segment, runner) || command.slice(0, 300),
    passed: null,
    timedOut: false,
    background: call.background,
    reportedMs: null,
    files: null,
    tests: null,
    failed: null,
    waitedMs: 0,
    causes: [],
  }
}

const ranOneFile = (category: VerificationCategory, summary: RunnerSummary) => summary.files !== null && summary.files <= 1 && (category === 'test' || category === 'e2e')

// ── What a line shows of its gates ──────────────────────────────────────────

/** Whose exit a status (`$?`) is: 0 says every gate in it passed; anything else that one failed — its one gate, when nothing else in the chain could have (`clean`). */
interface Exit {
  gates: number[]
  clean: boolean
}
const NO_GATE: Exit = { gates: [], clean: true }
const UNKNOWN_EXIT: Exit = { gates: [], clean: false }

/** An `echo "unit $?"`: what its line of output looks like (a group per status it prints), and whose exits those are. */
interface EchoedExit {
  pattern: string
  exits: Exit[]
}

/** A lead whose command is asked, not run for its exit. */
const CONDITION = /^(?:if|elif|while|until|!|case)$/

/** Commands whose own failure isn't a reason for a chain's red exit. */
const QUIET_COMMANDS = new Set(['cd', 'echo', 'printf', 'export', 'source', '.', 'mkdir', 'true', ':', 'sleep'])

/**
 * Follow `$?` through a line: which gates' exits it prints, and whose exit
 * the line's own is. Knows `&&` chains, pipes (the last command's exit),
 * `rc=$?`, a job's `p=$!` … `wait $p`, `exit $rc` and `sh -c "…"`. Whatever
 * may not have run, or may have ended the line early, is unknown.
 */
function traceExits(parts: ShellPart[], gates: Gate[]): { echoed: EchoedExit[]; last: Exit } {
  const echoed: EchoedExit[] = []
  const vars = new Map<string, Exit>()
  const jobs = new Map<string, Exit>()
  /** The groups still open; true for one that may not run (`a && (…`, a function's body). */
  const groups: boolean[] = []
  let status = NO_GATE
  let job = UNKNOWN_EXIT
  /** The line may end before its last command: an `exit` on the way, or `set -e`. */
  let mayStop = false
  /** …with a green exit, whatever its gates did. */
  let mayStopGreen = false
  let prev = ''
  // What the chain before a pipeline already holds.
  let base = NO_GATE
  const named = (word: string) => /^\$\{?(\w+)\}?$/.exec(word)?.[1] ?? ''
  const valueOf = (word: string): Exit | null => (/^\$(?:\?|\{\?\})$/.test(word) ? status : vars.get(named(word)) ?? null)

  parts.forEach(({ text, then }, part) => {
    const mine = gates.flatMap((g, i) => (g.part === part ? [i] : []))
    const chained = prev === '&&' || prev === '||'
    // `(cmd`, `{ cmd`, `do cmd` … `cmd)`: the group is not the command's.
    const { leads, text: ran, closes } = peelSegment(text)
    const words = shellWords(ran)
    const opens = leads.filter((l) => OPENS_GROUP.test(l)).length
    for (let i = closes.length; i < opens; i++) groups.push(chained || leads.some((l) => OPENS_FUNCTION.test(l)))

    if (/^(?:local|export|declare|typeset)$/.test(words[0] ?? '')) words.shift()
    const first = words[0] ?? ''
    const sets = words.map((w) => /^([A-Za-z_]\w*)=(.*)$/.exec(w))
    let own: Exit = QUIET_COMMANDS.has(first) ? NO_GATE : UNKNOWN_EXIT
    if (leads.some((l) => CONDITION.test(l))) {
      // A command that is a condition doesn't hand its exit on.
      own = UNKNOWN_EXIT
    } else if (mine.length) {
      own = exitInside(words, gates, mine)
    } else if (!first) {
      // Only a group's closer: its exit is that of what it closes. A `do` or `then` alone has none.
      if (closes.length) own = status
    } else if (sets.every(Boolean)) {
      for (const [, name, value] of sets as RegExpExecArray[]) {
        // `a || rc=$?` sets it only when `a` failed.
        vars.set(name!, (!chained && valueOf(unquote(value!))) || UNKNOWN_EXIT)
        if (value === '$!') jobs.set(name!, job)
      }
      own = NO_GATE
    } else if (first === 'echo') {
      const line = echoedExit(words.slice(1), valueOf)
      if (line) echoed.push(line)
    } else if (first === 'wait') {
      const target = unquote(words.at(-1)!)
      own = words.length === 1 ? NO_GATE : target === '$!' ? job : jobs.get(named(target)) ?? UNKNOWN_EXIT
    } else if (first === 'exit') {
      own = words[1] ? valueOf(unquote(words[1])) ?? UNKNOWN_EXIT : status
      if (part < parts.length - 1) mayStop = true
      if (part < parts.length - 1 && words[1] === '0') mayStopGreen = true
    } else if (first === 'set') {
      if (/^-\w*e/.test(words[1] ?? '')) mayStop = true
      own = NO_GATE
    } else if (/^(?:fi|esac|done)$/.test(first)) {
      // What was set in there may not have been, or only the last time round.
      vars.clear()
    }

    if (prev !== '|') base = prev === '&&' ? status : NO_GATE
    if (then !== '|') {
      // `gate || exit 1` hands the gate's exit on, red or green.
      const handsOn = prev === '||' && first === 'exit' && /^[1-9]\d*$/.test(words[1] ?? '')
      let held = handsOn ? status : prev === '||' ? UNKNOWN_EXIT : { gates: [...base.gates, ...own.gates], clean: base.clean && own.clean }
      for (let i = opens; i < closes.length; i++) if (groups.pop()) held = UNKNOWN_EXIT
      if (then === '&') job = held
      status = then === '&' ? NO_GATE : held
    }
    prev = then
  })
  return { echoed, last: mayStopGreen ? UNKNOWN_EXIT : mayStop ? { ...status, clean: false } : status }
}

/** Whose exit a command that runs gates has: its one gate's, or for `sh -c "…"` that of the string's last command. */
function exitInside(words: string[], gates: Gate[], mine: number[]): Exit {
  const string = shellString(words)
  if (string === null) return mine.length === 1 ? { gates: mine, clean: true } : UNKNOWN_EXIT
  const inner = splitShell(string)
  const { last } = traceExits(inner, mine.map((i) => ({ ...gates[i]!, part: inner.findIndex((p) => invocationsOf(p.text).some((x) => x.text === gates[i]!.inv.text)) })))
  return { ...last, gates: last.gates.map((i) => mine[i]!) }
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The line an `echo` prints, as a pattern; null when it names no status, or has no word of its own to be told by. */
function echoedExit(args: string[], valueOf: (word: string) => Exit | null): EchoedExit | null {
  const exits: Exit[] = []
  let literal = ''
  let open = false
  const words: string[] = []
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!
    if (REDIRECT.test(w)) {
      if (/^(?:\d*|&)(?:>>?|<)$/.test(w)) i++
      continue
    }
    if (!words.length && /^-[neE]+$/.test(w)) continue
    if (/^'.*'$/.test(w)) {
      words.push(escapeRe(unquote(w)))
      literal += unquote(w)
      continue
    }
    const said = /^".*"$/.test(w) ? unquote(w) : w.replace(/["']/g, '')
    let out = ''
    let at = 0
    for (const m of said.matchAll(/\$\?|\$\{[^}]*\}|\$\([^)]*\)?|\$\w+|`[^`]*`/g)) {
      const before = said.slice(at, m.index)
      literal += before
      out += escapeRe(before)
      const exit = valueOf(m[0])
      if (exit) exits.push(exit)
      else open = true
      out += exit ? String.raw`(\d{1,3})` : '.*?'
      at = m.index + m[0].length
    }
    literal += said.slice(at)
    words.push(out + escapeRe(said.slice(at)))
  }
  // `echo "$f $?"` has no word of its own to be told by.
  if (!exits.length || (open && !/[A-Za-z]/.test(literal))) return null
  return { pattern: words.join(' ').replace(/ +/g, '[ \\t]+'), exits }
}

/** Which gates can print what: a codebase's check may run any of the others. */
const PRINTED_BY: Record<'tests' | 'lint' | 'types', VerificationCategory[]> = {
  tests: ['test', 'e2e', 'guards'],
  lint: ['lint', 'guards'],
  types: ['typecheck', 'build', 'guards'],
}
const CAUSE_OF = { 'test-file': 'tests', 'lint-rule': 'lint', 'type-error': 'types' } as const

/** What a call printed, and whether the middle of it was left out. */
interface Output {
  text: string
  truncated: boolean
}
const outputOf = (call: TranscriptToolCall): Output => ({ text: call.resultText, truncated: !!call.truncated })

/**
 * Fill in what some output shows of a line's runs: the exits it echoes
 * (`echo "unit $?"`), the line's own exit where that is a gate's (`code`;
 * null = unknown), and runners' summaries (`printed`: the gates whose output
 * is in it, in order). With several gates, summaries count when there is one
 * for each time a gate that prints that kind was printed; a line's only gate
 * printed them all. `readBy` is the wait loop's line when the output is a
 * loop's: what that one echoes is not the gate's. A run none of it speaks for
 * keeps `passed: null`.
 */
function readOutcomes(launch: Launch, output: Output, code: number | 'cut' | null, printed: number[], readBy: ShellPart[] = []) {
  const { parts, gates, runs, exits } = launch
  const settle = (exit: Exit, status: number) => {
    if (exit.gates.length === 1 && refused(runs[exit.gates[0]!]!, status)) {
      // Known, and no result: a later command's exit is not taken for it.
      exits.add(runs[exit.gates[0]!]!)
      return
    }
    if (status === 0) {
      for (const run of exit.gates.map((g) => runs[g]!)) {
        if (!exits.has(run)) run.passed = true
        exits.add(run)
      }
    } else if (exit.clean && exit.gates.length === 1) {
      const run = runs[exit.gates[0]!]!
      run.passed = false
      exits.add(run)
      if (status === 124) run.timedOut = true
    }
  }
  const { echoed, last } = traceExits(parts, gates)
  const sideBySide = parts.some((p) => p.then === '&')
  const repeats = mayRepeat(parts)
  const foreign = new Set(traceExits(readBy, []).echoed.map((e) => e.pattern))
  for (const pattern of new Set(echoed.map((e) => e.pattern))) {
    if (foreign.has(pattern)) continue
    const echoes = echoed.filter((e) => e.pattern === pattern)
    const shown = [...output.text.matchAll(new RegExp(`^${pattern}[ \\t]*$`, 'gm'))]
    // One echo in a loop prints a line each time round. Otherwise, with a line more or less, or jobs that say the same, they can't be told apart.
    const loop = repeats && echoes.length === 1 && /[A-Za-z]/.test(pattern.replace(/\\[td]/g, ''))
    if (!loop && (shown.length !== echoes.length || (sideBySide && echoes.length > 1))) continue
    shown.forEach((line, i) =>
      (loop ? echoes[0]! : echoes[i]!).exits.forEach((exit, n) => {
        const status = parseInt(line[n + 1]!, 10)
        // A round that failed may be in the part left out.
        if (status || !loop || !output.truncated) settle(exit, status)
      }),
    )
  }
  if (code === 'cut') {
    // The last gate was running when every gate before it is known to have ended, and nothing after it could have been.
    const cut = runs.at(-1)!
    const after = parts.slice(gates.at(-1)!.part + 1)
    const lastToRun = !sideBySide && after.every((p) => !/^sleep\b/.test(p.text) && !invocationsOf(p.text).length)
    if (lastToRun && runs.every((r) => (r === cut) === (r.passed === null))) Object.assign(cut, { passed: false, timedOut: true })
  } else if (code !== null) settle(last, code)

  if (runs.length === 1) {
    if (printed.length) readOwnOutput(launch, runs[0]!, output)
  } else {
    const summaries = runnerSummaries(output.text)
    for (const [kind, categories] of Object.entries(PRINTED_BY)) {
      const found = summaries.filter((x) => x.kind === kind)
      const printers = printed.map((i) => runs[i]!).filter((r) => categories.includes(r.category))
      // A check may run several suites, or none: with another gate's beside it, its summaries can't be told from that one's.
      if (found.length !== printers.length || (new Set(printers).size > 1 && printers.some((r) => r.category === 'guards'))) continue
      printers.forEach((run, i) => takeSummary(run, found[i]!.summary, exits.has(run), output.truncated))
    }
  }
  takeCauses(runs, output.text)
}

/** Whether a line may run a command more than once: in a loop, or a function. */
const mayRepeat = (parts: ShellPart[]) => parts.some((p) => /^(?:for|while|until)\s|^[\w-]+\s*\(\)/.test(p.text))

/** jSuite's gate exits 2 when it refused to run — the main checkout, a stale install, a spec that isn't there: nothing was checked, so neither green nor red. */
const refused = (run: VerificationRun, status: number) => run.rule === 'jsuite-verify' && status === 2

/** Fill in what an output that is one gate's alone says of it: the exit its log ends on (`[exit 1]`), and its summaries. */
function readOwnOutput({ parts, exits }: Launch, run: VerificationRun, { text, truncated }: Output) {
  const marked = [...text.matchAll(/\[exit (\d+)\]/g)].at(-1)
  // jSuite's gate ends on its own verdict over every step: the summary of one suite in it says nothing of the rest.
  const verdict = run.rule === 'jsuite-verify' ? [...text.matchAll(/^(GREEN: \d+ of \d+ steps|RED: \S.*)$/gm)].at(-1) : undefined
  if ((marked || verdict) && !exits.has(run) && !(marked && refused(run, Number(marked[1])))) {
    run.passed = marked ? marked[1] === '0' : verdict![1]!.startsWith('GREEN')
    exits.add(run)
  }
  // A check prints one for each suite it runs, and one red is enough.
  const all = runnerSummaries(text).filter((x) => PRINTED_BY[x.kind].includes(run.category))
  // Two Tests lines from a gate that ran once: one may be another log's (`…; grep "Tests " base.log`).
  const own = all.filter((x) => x.lone).length > 1 && !mayRepeat(parts) ? all.filter((x) => !x.lone) : all
  const shown = own.find((x) => x.summary.failed) ?? own.find((x) => x.kind === 'tests') ?? own[0]
  if (shown) takeSummary(run, shown.summary, exits.has(run), truncated)
  if (run.passed === false && saysTimedOut(text)) run.timedOut = true
}

/** Give what an output says failed to the one red gate that can have printed it. */
function takeCauses(runs: VerificationRun[], output: string) {
  for (const cause of gateCausesOf(output)) {
    const suspects = runs.filter((r) => r.passed !== true && PRINTED_BY[CAUSE_OF[cause.kind]].includes(r.category))
    if (suspects.length !== 1 || suspects[0]!.passed !== false) continue
    // The same log may be read more than once.
    const causes = (suspects[0]!.causes ??= [])
    if (!causes.some((c) => c.kind === cause.kind && c.id === cause.id && c.file === cause.file)) causes.push(cause)
  }
}

/** Commands that name a file without printing it. */
const SILENT_READERS = /^(?:echo|printf|tee|rm|touch|\[|test)(?:\s|$)|\bgrep\s+(?:-\w+\s+)*-\w*[qc]/

/**
 * Which gates' output a line prints, in order, by index: each gate that
 * doesn't send it to a file, and each gate's log where a later command reads
 * it. [] when several run side by side, whose output comes in any order.
 */
function printedBy(parts: ShellPart[], gates: Gate[], files: string[][]): number[] {
  if (files.length > 1 && parts.some((p) => p.then === '&')) return []
  return parts.flatMap(({ text, then }, part) => {
    const mine = gates.flatMap((g, i) => (g.part === part ? [i] : []))
    if (mine.length) return mine.filter(() => !shellWords(text).some((w) => /^[1&]?>>?(?!&)/.test(w)) && !(then === '|' && /^tee\s[^|]*>/.test(parts[part + 1]?.text ?? '')))
    const { leads, text: ran } = peelSegment(text)
    if (leads.some((l) => CONDITION.test(l)) || SILENT_READERS.test(ran)) return []
    const written = new Set(outputFiles([text]))
    return shellWords(text).map((w) => baseName(unquote(w)).replace(/\)+$/, '')).filter((w) => !written.has(w)).flatMap((w) => files.flatMap((fs, i) => (fs.includes(w) ? [i] : [])))
  })
}

/** A run's own summary. Its exit stands where it is known, and a red summary under a green one is somebody else's; with no exit, one red summary is enough. Beside a `gap`, where a red one may have stood, a green one counts only for a run known to have passed. */
function takeSummary(run: VerificationRun, summary: RunnerSummary, exitKnown: boolean, gap: boolean) {
  if (summary.failed ? exitKnown && run.passed : run.failed) return
  if (gap && !summary.failed && !(exitKnown && run.passed)) return
  // A Tests line alone adds nothing to a summary already read.
  if (summary.failed === null && run.failed !== null) return
  run.runner = summary.runner || run.runner
  run.files = summary.files
  run.tests = summary.tests
  run.failed = summary.failed
  run.reportedMs = summary.durationMs
  if (summary.failed !== null && !exitKnown) run.passed = summary.failed === 0
  // The output outranks the command: a "whole" run that touched one file was filtered.
  if (run.scope === 'whole' && ranOneFile(run.category, summary)) run.scope = 'filtered'
}

// ── Wait loops ──────────────────────────────────────────────────────────────

/** `until …; do sleep N; done`, `while pgrep …; do sleep N; done`: a line that polls for something else to finish. */
export function isWaitLoop(command: string): boolean {
  const segs = shellSegments(command)
  return segs.some((seg) => /^(?:until|while)\s/.test(seg)) && segs.some((seg) => /^(?:do\s+)?sleep\s/.test(seg))
}

/** Does a line end with jobs of its own still going (`a & b &`, with no `wait`)? */
const leavesJobs = (parts: ShellPart[]) => parts.some((p) => p.then === '&') && !parts.some((p) => /^wait\b/.test(p.text))

/** A wait loop that took this long slept at least once. */
const SLEPT_MS = 1000

const LOG_WORD = /^[\w@./~$-]*[\w-]\.(?:log|out|txt|output)$/
const baseName = (p: string) => p.replace(/^.*\//, '')

/** The files shell segments write their output to, by name: redirects and `tee`s. */
const outputFiles = (segments: string[]): string[] =>
  segments.flatMap(filesWritten).filter((w) => w.by !== 'file' && w.path !== '/dev/null').map((w) => baseName(w.path))

/** The files each gate of a line writes: for one of several, its own part's and the pipeline's it feeds. */
function filesOf(parts: ShellPart[], gates: Gate[]): string[][] {
  if (gates.length === 1) return [outputFiles(parts.map((p) => p.text))]
  return gates.map(({ part }) => {
    let end = part
    while (parts[end]!.then === '|' && end < parts.length - 1) end++
    return outputFiles(parts.slice(part, end + 1).map((p) => p.text))
  })
}

/** The file a background call's own output goes to ('' when it has none). */
const taskFile = (call: TranscriptToolCall) => baseName(/Output is being written to:\s*(\S+)/.exec(call.resultText)?.[1] ?? '')

/** What a wait loop polls: the log files it reads, and the commands its `pgrep -f` / `ps | grep` patterns name. */
function waitTargets(command: string): { files: string[]; patterns: string[] } {
  const files: string[] = []
  const patterns: string[] = []
  const segs = shellSegments(command)
  for (let s = 0; s < segs.length; s++) {
    const words = shellWords(segs[s]!).map(unquote)
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!
      if (LOG_WORD.test(w)) files.push(baseName(w))
      if (w === 'pgrep' || (w === 'grep' && /^(?:ps|pgrep)\b/.test(segs[s - 1] ?? ''))) {
        const pat = words.slice(i + 1).find((x) => !x.startsWith('-') && !/^>/.test(x))
        if (pat) patterns.push(pat)
      }
    }
  }
  return { files, patterns }
}

/**
 * Every verification run in a session's calls, in order. A wait loop is never
 * a run of its own: its wait counts toward the run it waits on — the latest
 * earlier run writing the log it polls, else the latest earlier run of the
 * runner its `pgrep` pattern names, else (nothing launched in sight) a run of
 * that named runner made from the loop itself. The loop's output fills in what
 * a backgrounded run never printed (counts, pass/fail). `folded` holds the
 * wait loops' call ids.
 */
export function verificationRunsOf(calls: TranscriptToolCall[], compiled = compileRules(DEFAULT_VERIFICATION_RULES)): { runs: VerificationRun[]; byCall: Map<string, VerificationRun[]>; folded: Set<string> } {
  const runs: VerificationRun[] = []
  const byCall = new Map<string, VerificationRun[]>()
  const folded = new Set<string>()
  // Every run so far, by the call that launched it (a run made from its wait loop has no gates of its own to read).
  const launches: { launch: Launch; task: string }[] = []
  for (const call of calls) {
    if (call.name !== 'Bash') continue
    const command = typeof call.input.command === 'string' ? call.input.command : ''
    if (!command) continue
    if (!isWaitLoop(command)) {
      const launch = launchOf(call, compiled)
      if (launch) {
        runs.push(...launch.runs)
        byCall.set(call.id, launch.runs)
        launches.push({ launch, task: taskFile(call) })
      }
      continue
    }
    const { files, patterns } = waitTargets(command)
    const polled = launches.findLast((l) => (l.task && files.includes(l.task)) || l.launch.files.some((fs) => fs.some((f) => files.includes(f))))
    // The gates of the line whose logs the loop reads: none of them when it reads the call's own output, which is every gate's.
    const read = polled ? polled.launch.runs.filter((_, i) => polled.launch.files[i]!.some((f) => files.includes(f))) : []
    let target = read.at(-1) ?? polled?.launch.runs.at(-1)
    let named: { rule: VerificationRule; inv: Invocation } | null = null
    if (!target) {
      for (const pat of patterns) {
        const invs = commandInvocations(pat)
        const c = compiled.find((c) => invs.some((i) => invokes(c, i)))
        if (c) {
          named = { rule: c.rule, inv: invs.find((i) => invokes(c, i))! }
          break
        }
      }
      if (named) target = [...runs].reverse().find((r) => r.rule === named!.rule.id)
    }
    if (target) {
      const w = call.durationMs ?? 0
      const { launch } = launches.find((l) => l.launch.runs.includes(target!))!
      const several = launch.runs.length > 1
      target.waitedMs += w
      // A background run's time already spans the wait, up to its notice; without one it ran at least until the loop let go.
      const untilLetGo = Date.parse(call.resultAt) - Date.parse(launch.call.at) || 0
      if (!target.background) target.wallMs = (target.wallMs ?? 0) + w
      else if (!several || launch.call.durationMs === null) shareTime(launch, Math.max(spanOf(launch), untilLetGo))
      // A job the line left running outlives its call. A loop that never slept found it already over, and says nothing of when.
      if (leavesJobs(launch.parts) && w >= SLEPT_MS) setSpan(launch.runs, Math.max(target.call?.wallMs ?? 0, untilLetGo))
      const loop = splitShell(command)
      // The call's own output holds what its line printed; otherwise it is the logs the loop's line reads. A line's only gate wrote whatever the loop shows of it.
      const printed = !several ? [0] : polled && files.includes(polled.task) ? printedBy(launch.parts, launch.gates, launch.files) : printedBy(loop, [], launch.files)
      readOutcomes(launch, outputOf(call), null, printed, loop)
      if (several && read.length === 1 && target.passed === null) {
        readOwnOutput(launch, target, outputOf(call))
        takeCauses(launch.runs, call.resultText)
      }
      folded.add(call.id)
      byCall.set(call.id, [target])
    } else if (named) {
      const run = runOf(call, named.inv.text, named.rule, named.inv)
      run.waitedMs = call.durationMs ?? 0
      const launch: Launch = { call, parts: [], gates: [], files: [], runs: [run], exits: new Set() }
      // The loop's exit, and its timeout, are its own.
      readOutcomes(launch, outputOf(call), null, [0])
      runs.push(run)
      launches.push({ launch, task: '' })
      folded.add(call.id)
      byCall.set(call.id, [run])
    }
  }
  return { runs, byCall, folded }
}

/** The time a launch's runs have between them so far. */
const spanOf = ({ runs }: Launch) => runs.reduce((n, r) => n + (r.wallMs ?? 0), 0)

interface RunnerSummary {
  runner: string
  files: number | null
  tests: number | null
  failed: number | null
  durationMs: number | null
}

/** Vitest's count of tests: a line of its own, after no more than what `grep -n`, `uniq -c` or a container's name puts before it. */
const VITEST_TESTS = /^(?:\S*[:|-]|[ \t]*\d+|[\w-]+[ \t]+\|)?[ \t]*Tests[ \t]+(\d+ (?:failed|passed|skipped|todo|expected fail)\b[^\n(]*)\((\d+)\)/m
const vitestDuration = (out: string) => {
  const m = /Duration\s+([\d.]+)(ms|s|m)\b/.exec(out)
  return m ? toMs(m[1]!, m[2]!) : null
}

const toMs = (v: string, unit: string) => {
  const x = parseFloat(v)
  if (!Number.isFinite(x)) return null
  return unit === 'ms' ? x : unit === 'm' ? x * 60_000 : x * 1000
}

/** Pull counts and duration out of a runner's summary. Vitest, Jest, pytest, Playwright, ESLint, tsc. */
export function parseRunnerOutput(out: string): RunnerSummary {
  const none: RunnerSummary = { runner: '', files: null, tests: null, failed: null, durationMs: null }
  if (!out) return none
  // Vitest:  Test Files  1 failed | 3 passed (4)   /   Tests  12 passed (12)   /   Duration  1.23s
  let m = /Test Files\s+([^\n(]*)\((\d+)\)/.exec(out)
  if (m) {
    const files = parseInt(m[2]!, 10)
    const tm = VITEST_TESTS.exec(out)
    const failedFiles = /(\d+) failed/.exec(m[1]!)
    const failedTests = tm ? /(\d+) failed/.exec(tm[1]!) : null
    return {
      runner: 'vitest',
      files,
      tests: tm ? parseInt(tm[2]!, 10) : null,
      failed: failedTests ? parseInt(failedTests[1]!, 10) : failedFiles ? parseInt(failedFiles[1]!, 10) : 0,
      durationMs: vitestDuration(out),
    }
  }
  // Jest:  Test Suites: 1 failed, 3 passed, 4 total   /   Tests: … total   /   Time: 1.2 s
  m = /Test Suites:\s*([^\n]*?)(\d+) total/.exec(out)
  if (m) {
    const tm = /Tests:\s*([^\n]*?)(\d+) total/.exec(out)
    const f = tm ? /(\d+) failed/.exec(tm[1]!) : /(\d+) failed/.exec(m[1]!)
    const dm = /Time:\s*([\d.]+)\s*(ms|s|m)\b/.exec(out)
    return { runner: 'jest', files: parseInt(m[2]!, 10), tests: tm ? parseInt(tm[2]!, 10) : null, failed: f ? parseInt(f[1]!, 10) : 0, durationMs: dm ? toMs(dm[1]!, dm[2]!) : null }
  }
  // Playwright:  12 passed (1.2m)   /   2 failed
  m = /(\d+) passed \(([\d.]+)(ms|s|m)\)/.exec(out)
  if (m && /playwright|spec\.ts|Running \d+ tests? using/i.test(out)) {
    const f = /(\d+) failed/.exec(out)
    const total = parseInt(m[1]!, 10) + (f ? parseInt(f[1]!, 10) : 0)
    return { runner: 'playwright', files: null, tests: total, failed: f ? parseInt(f[1]!, 10) : 0, durationMs: toMs(m[2]!, m[3]!) }
  }
  // pytest:  === 12 passed, 1 failed in 1.23s ===   /   collected 13 items
  m = /=+\s*([^\n=]*?\b(?:passed|failed|error|errors)\b[^\n=]*?)\s+in\s+([\d.]+)s/.exec(out)
  if (m) {
    const passed = /(\d+) passed/.exec(m[1]!)
    const failed = /(\d+) failed/.exec(m[1]!)
    const errors = /(\d+) errors?/.exec(m[1]!)
    const collected = /collected (\d+) items?/.exec(out)
    const tests = collected ? parseInt(collected[1]!, 10) : (passed ? parseInt(passed[1]!, 10) : 0) + (failed ? parseInt(failed[1]!, 10) : 0)
    return { runner: 'pytest', files: null, tests, failed: (failed ? parseInt(failed[1]!, 10) : 0) + (errors ? parseInt(errors[1]!, 10) : 0), durationMs: toMs(m[2]!, 's') }
  }
  // ESLint:  ✖ 3 problems (2 errors, 1 warning)
  m = /✖ (\d+) problems? \((\d+) errors?/.exec(out)
  if (m) return { runner: 'eslint', files: null, tests: null, failed: parseInt(m[2]!, 10), durationMs: null }
  // tsc:  Found 2 errors.
  m = /Found (\d+) errors?/.exec(out)
  if (m) return { runner: 'tsc', files: null, tests: null, failed: parseInt(m[1]!, 10), durationMs: null }
  return none
}

interface SummaryLine {
  kind: keyof typeof PRINTED_BY
  re: RegExp
  /** The summary ends at this line. */
  upTo?: boolean
}

/** Where each runner's summary starts — or, for one whose counts come before its last line (`upTo`), ends — and what kind of gate prints it. */
const SUMMARY_LINES: SummaryLine[] = [
  { kind: 'tests', re: /Test Files\s+[^\n(]*\(\d+\)/g },
  { kind: 'tests', re: /Test Suites:[^\n]*\d+ total/g },
  { kind: 'tests', re: /\d+ passed \([\d.]+(?:ms|s|m)\)/g, upTo: true },
  { kind: 'tests', re: /=+\s*[^\n=]*?\b(?:passed|failed|errors?)\b[^\n=]*?\s+in\s+[\d.]+s/g, upTo: true },
  { kind: 'lint', re: /✖ \d+ problems? \(\d+ errors?/g },
  { kind: 'types', re: /Found \d+ errors?/g },
]

/** Vitest's Tests line is a summary of its own only in an output with no Test Files line: `… | sort -u` prints it above the one it belongs to. */
const LONE_TESTS_LINE: SummaryLine = { kind: 'tests', re: new RegExp(VITEST_TESTS, 'gm') }

/** What that line says alone (`… | grep "Tests "`, a short `tail`). A red one says the run failed; a green one doesn't say it passed (`failed: null`): a file that failed to load has no tests to count. */
function parseTestsLine(out: string): RunnerSummary {
  const m = VITEST_TESTS.exec(out)!
  const failed = /(\d+) failed/.exec(m[1]!)
  return { runner: 'vitest', files: null, tests: parseInt(m[2]!, 10), failed: failed ? parseInt(failed[1]!, 10) : null, durationMs: vitestDuration(out) }
}

/** Every runner summary in an output that several gates may have written to, in order (`lone`: a Tests line alone). */
function runnerSummaries(output: string): { kind: keyof typeof PRINTED_BY; summary: RunnerSummary; lone: boolean }[] {
  const lines = /Test Files\s/.test(output) ? SUMMARY_LINES : [...SUMMARY_LINES, LONE_TESTS_LINE]
  const marks = lines.flatMap((line) => [...output.matchAll(line.re)].map((m) => ({ line, from: m.index, to: m.index + m[0].length }))).sort((a, b) => a.from - b.from)
  return marks.flatMap(({ line, from, to }, i) => {
    const lone = line === LONE_TESTS_LINE
    const summary = (lone ? parseTestsLine : parseRunnerOutput)(line.upTo ? output.slice(marks[i - 1]?.to ?? 0, to) : output.slice(from, marks[i + 1]?.from))
    return summary.runner ? [{ kind: line.kind, summary, lone }] : []
  })
}

function runnerFromCommand(verb: string): string {
  const m = /\b(vitest|jest|pytest|playwright|cypress|eslint|biome|ruff|prettier|tsc|vue-tsc|mypy|pyright|cargo|go)\b/.exec(verb)
  if (m) return m[1]!
  if (/(?:^|[\s/])tnt\s+verification-sweep\b/.test(verb)) return 'tnt verification-sweep'
  if (/(?:^|[\s/])jsuite\s+verify\b/.test(verb)) return 'jsuite verify'
  // A codebase's own script is its own runner: bin/check, bin/test-fe.
  const script = /(?:^|[\s/])(bin\/(?:check|(?:test[-_])?e2e|test(?:[-_][\w-]+)?))\b/.exec(verb)
  return script ? script[1]! : ''
}

/**
 * The part of a compound command that ran the verification: drop `cd …`,
 * VAR=… prefixes and housekeeping, and keep the first segment that names the
 * runner (else a tool-like one, else the longest). Agents wrap runs in
 * cd/env/cleanup chains that would otherwise make every command unique.
 */
export function focusCommand(command: string, runner = ''): string {
  const segments = shellSegments(command)
    .map((seg) => peelSegment(peelSegment(seg).text.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, '')).text.trim())
    .filter((seg) => seg && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(seg) && !/^cd\s/.test(seg) && !/^(?:export|set|true|rm|mkdir|sleep|echo|cat|ls|tail|head|grep|sed|awk|wait|kill|pkill|test|\[)\b/.test(seg))
  if (!segments.length) return command.replace(/\s+/g, ' ').trim().slice(0, 120)
  const named = runner ? segments.find((seg) => new RegExp(`\\b${escapeRe(runner)}\\b`, 'i').test(seg)) : undefined
  const toolish = named ?? segments.find((seg) => /\b(?:vitest|jest|mocha|pytest|playwright|cypress|eslint|biome|ruff|tsc|vue-tsc|nuxi|mypy|pyright|cargo|go|make|npm|pnpm|yarn|bun|npx|docker|python3?|node|rake|bundle|gradle|mvn)\b/.test(seg))
  const pick = toolish ?? segments.reduce((a, b) => (b.length > a.length ? b : a))
  return pick.slice(0, 120)
}
