// Reading a shell line: cutting it into the commands it runs, taking off what
// only groups or introduces them, and saying what each one invokes and which
// files it writes. The one place that cuts and peels a line: verification.ts
// (which gates ran, and how they ended), sessionMetrics.ts (when coding
// began), friction.ts, gateFigures.ts and verificationRules.ts all read lines
// through it.
//
// Pure, and it imports nothing, so the store can load it without the
// transcript reader. A heuristic over command text, not a shell: a line is
// never run, and a word that can't be told is left as typed.

// ── Cutting a line up ───────────────────────────────────────────────────────

/** Split a shell line at `&&`, `||`, `;`, `|`, `&` and newlines outside quotes, leaving comments out (a `;` inside a sed script or a `-c "…"` string stays put). */
export function shellSegments(command: string): string[] {
  return splitShell(command).map((p) => p.text)
}

/** A segment, with the operator that follows it ('' after the last). */
export interface ShellPart {
  text: string
  then: string
}

/** Cut a shell line into its segments, each with what follows it (`shellSegments` says where). */
export function splitShell(command: string): ShellPart[] {
  // Heredoc bodies are data, not commands: cut each one (from its `<<WORD`
  // line's end to the terminator line) and join backslash-newline continuations.
  command = command
    .replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, (m) => m.slice(0, m.indexOf('\n')))
    .replace(/\\\r?\n/g, ' ')
  const out: ShellPart[] = []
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
    } else if (ch === '#' && /^$|\s$/.test(cur)) {
      // A comment, to the end of its line: no command, and an apostrophe in it opens no string.
      while (i + 1 < command.length && command[i + 1] !== '\n') i++
    } else if ((ch === '&' || ch === '|') && command[i + 1] === ch) {
      out.push({ text: cur, then: ch + ch })
      cur = ''
      i++
      // A `&` alone sends what is before it to the background; in `2>&1`, `&>f` and `<&3` it is the redirect's.
    } else if (ch === ';' || ch === '|' || ch === '\n' || (ch === '&' && !/[<>]/.test(command[i - 1] ?? '') && command[i + 1] !== '>')) {
      out.push({ text: cur, then: ch })
      cur = ''
    } else cur += ch
  }
  out.push({ text: cur, then: '' })
  return out.map((p) => ({ ...p, text: p.text.replace(/\s+/g, ' ').trim() })).filter((p) => p.text)
}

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
export const unquote = (token: string) => {
  const m = /^(["'])([\s\S]*)\1$/.exec(token)
  if (!m) return token
  return m[1] === '"' ? m[2]!.replace(/\\(["\\$`])/g, '$1') : m[2]!
}

/** A command, without what only groups or introduces it. */
export interface PeeledSegment {
  /** What it opens on, in order: keywords (`do`, `if`, `!`), a function's `name()`, and groups, `(` or `{`. Last, a `(` for each `$(` it leaves open. */
  leads: string[]
  /** The command itself, its own redirects with it. */
  text: string
  /** One per group it closes, innermost first: the redirects on that group (`) > out.log`), '' when it has none. */
  closes: string[]
}

const LEAD = /^(?:(?:do|then|else|elif|if|while|until|!|case)(?=\s|$)|[A-Za-z_][\w-]*\s*\(\)|\((?!\()|\{)\s*/
/** A lead that opens a group. */
export const OPENS_GROUP = /^[({]$/
/** A function's name: the group after it is its body. */
export const OPENS_FUNCTION = /\(\)$/
/** Nothing but redirects, `<<EOF`, `<<< "$x"` and `< <(cmd)` too. Written so any text matches in one way only: it must not backtrack. */
const ONLY_REDIRECTS = /^\s*(?:(?:\d*|&)(?:>>?|<{1,3})(?:\s*(?:"[^"]*"|'[^']*'|[^\s"'<>])+|\s+[<>]\([^()]*\))(?:\s+|$))*$/

/**
 * Take the group openers and keywords off the front of a segment and the
 * closers off its end: `(cd x`, `do ./tnt check`, `if ! pnpm test`,
 * `run() { pnpm test`, `pnpm test) > out.log`. `for` stays: its segment is
 * the loop's list, not a command. A `)` that closes something of the
 * segment's own (`$(mktemp)`) stays too.
 */
export function peelSegment(segment: string): PeeledSegment {
  const leads: string[] = []
  let text = segment
  for (let m = LEAD.exec(text); m; m = LEAD.exec(text)) {
    leads.push(m[0].trim())
    text = text.slice(m[0].length)
  }
  // The closers with nothing of the segment's to close, outside quotes.
  const ends: number[] = []
  let depth = 0
  let q = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '\\' && q !== "'") i++
    else if (q) q = ch === q ? '' : q
    else if (ch === '"' || ch === "'") q = ch
    else if (ch === '(') depth++
    else if (ch === ')' && depth) depth--
    else if (ch === ')' || (ch === '}' && !/\S/.test(text[i - 1] ?? '') && !/[^\s)]/.test(text[i + 1] ?? ''))) ends.push(i)
  }
  for (; depth; depth--) leads.push('(')
  const closes: string[] = []
  for (let at = ends.pop(); at !== undefined && ONLY_REDIRECTS.test(text.slice(at + 1)); at = ends.pop()) {
    closes.unshift(text.slice(at + 1).trim())
    text = text.slice(0, at).trimEnd()
  }
  return { leads, text, closes }
}

/** What `sh -c "…"` runs, wherever in a command it stands (`docker exec app sh -c "…"`); null when there is none. */
export function shellString(words: string[]): string | null {
  const shell = words.findIndex((w) => SHELLS.has(w))
  if (shell < 0) return null
  let i = shell + 1
  // `-o pipefail`, `-euo pipefail`: the option's name is the next word.
  while (words[i]?.startsWith('-') && !/^-[a-z]*c$/.test(words[i]!)) i += /^-[a-z]*o$/.test(words[i]!) ? 2 : 1
  return /^-[a-z]*c$/.test(words[i] ?? '') && words[i + 1] !== undefined ? unquote(words[i + 1]!) : null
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
  /** The script a runner wrapper hands over to, with its arguments (`./tnt test-be a.ts` → `bin/test-be a.ts`), quotes emptied; '' when it isn't one. */
  script: string
  /** The command without its arguments, however it was launched (`commandFamilies`); '' for inline code. */
  family: string
}

/** Commands that read, move or report on things — never a verification run, whatever their arguments name. */
const DATA_COMMANDS = new Set([
  'cat', 'bat', 'less', 'more', 'head', 'tail', 'wc', 'nl', 'tee', 'sort', 'uniq', 'cut', 'tr', 'paste', 'column', 'rev', 'xxd', 'od', 'strings',
  'grep', 'egrep', 'fgrep', 'rg', 'ugrep', 'ag', 'ack', 'sed', 'awk', 'gawk', 'perl', 'jq', 'yq', 'diff', 'cmp', 'comm',
  'echo', 'printf', 'ls', 'find', 'fd', 'tree', 'stat', 'file', 'du', 'df', 'which', 'type', 'whereis', 'readlink', 'realpath', 'basename', 'dirname',
  'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'ln', 'chmod', 'chown', 'tar', 'zip', 'unzip', 'gzip', 'gunzip',
  'cd', 'pushd', 'popd', 'export', 'unset', 'set', 'alias', 'source', '.', 'read', 'shift', 'local', 'declare', 'let', 'trap', 'true', 'false', 'test', '[', '[[', ':', 'return', 'exit', 'break', 'continue', 'done', 'fi', 'esac',
  'sleep', 'wait', 'kill', 'pkill', 'pgrep', 'ps', 'lsof', 'top', 'date', 'open', 'pbcopy', 'pbpaste', 'curl', 'wget', 'ssh', 'scp', 'rsync',
  'git', 'gh', 'jt', 'herdr', 'code',
])
/** `sudo x`, `nohup x`, … — the program is what follows (and its own flags). */
const WRAPPERS = new Set(['sudo', 'nohup', 'command', 'exec', 'nice', 'caffeinate', 'env', 'stdbuf', 'unbuffer', 'time'])
/** The wrappers' flags whose value is the next word (`env -u VAR`, `nice -n 10`). */
const WRAPPER_VALUE_FLAGS: Record<string, RegExp> = { env: /^(?:-[uC]|--unset|--chdir)$/, nice: /^(?:-n|--adjustment)$/, sudo: /^(?:-[ugC]|--user|--group)$/, caffeinate: /^-[tw]$/, stdbuf: /^-[ioe]$/ }
const TIMEOUTS = new Set(['timeout', 'gtimeout'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash'])
const CONTAINERS = new Set(['docker', 'podman', 'docker-compose', 'nerdctl'])
const CONTAINER_VALUE_FLAGS = new Set(['-e', '--env', '--env-file', '-u', '--user', '-w', '--workdir', '--index', '--name', '-v', '--volume', '-p', '--publish', '--network', '--entrypoint'])
/** Programs that run another: the runner is the first word after them that isn't theirs. */
const LAUNCHERS = new Set(['pnpm', 'npm', 'yarn', 'bun', 'bunx', 'npx', 'pnpx', 'node', 'deno', 'tsx', 'python', 'python3', 'uv', 'poetry', 'pipx', 'make', 'just', 'cargo', 'go', 'bundle', 'rake', 'turbo', 'nx', 'dotenv', 'cross-env'])
/** An interpreter whose next argument is the script it runs — part of the verb, not a target. */
export const INTERPRETERS = /^(node|tsx|ts-node|bun|deno|python3?|bash|sh|zsh)$/
const LAUNCHER_WORDS = new Set(['exec', 'run', 'dlx', 'x', '--'])
const LAUNCHER_VALUE_FLAGS = new Set(['--filter', '-F', '-C', '--dir', '--prefix', '--workspace', '--cwd', '--project'])
const PACKAGE_MANAGERS = new Set(['pnpm', 'npm', 'yarn', 'bun'])
const PACKAGE_CHORES = new Set([
  'view', 'info', 'show', 'ls', 'list', 'll', 'why', 'outdated', 'install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'dedupe', 'prune',
  'config', 'cache', 'store', 'link', 'unlink', 'pack', 'publish', 'init', 'create', 'audit', 'rebuild', 'import', 'fetch', 'bin', 'root', 'prefix', 'help', 'login', 'logout', 'whoami', 'pm', 'patch', 'patch-commit', 'approve-builds', 'self-update', 'setup', 'env',
])
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/
/** A redirect, at the start of its word. */
export const REDIRECT = /^(?:\d*|&)(?:>>?|<)/
const MAX_NESTING = 3

/**
 * What one segment of a shell line executes. Usually one invocation; a
 * `sh -c "a && b"` (bare, or behind `docker … exec <service>`) gives one per
 * command inside it; a segment that only moves data around (cat, grep, jq,
 * git, jt, a `[ … ]` test, a bare assignment) gives none.
 */
export function invocationsOf(segment: string, top = segment, depth = 0): Invocation[] {
  const peeled = (text: string) => shellWords(peelSegment(text).text)
  let toks = peeled(segment)
  // Each round takes one thing off the front; what is left may open on another (`time (cd x`).
  for (;; toks = peeled(toks.join(' '))) {
    const t = toks[0]
    // `for f in a b`: the loop's list; what it runs is in the segments after it.
    if (t === undefined || t === 'for') return []
    // `f=$(ls a || ls b)` is cut at the `||` inside it: what this segment runs is the substitution's command.
    const sub = /^(?:[A-Za-z_][A-Za-z0-9_]*=)?\$\((.*)$/.exec(t)
    if (sub && !t.endsWith(')')) {
      if (sub[1]) toks[0] = sub[1]
      else toks.shift()
      continue
    }
    if (ENV_ASSIGN.test(t)) {
      toks.shift()
      continue
    }
    if (WRAPPERS.has(t)) {
      toks.shift()
      while (toks[0]?.startsWith('-')) {
        const flag = toks.shift()!
        if (WRAPPER_VALUE_FLAGS[t]?.test(flag)) toks.shift()
      }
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
    const inner = shellString(toks)
    if (inner !== null) return depth < MAX_NESTING ? shellSegments(inner).flatMap((seg) => invocationsOf(seg, top, depth + 1)) : []
    toks.shift()
    while (toks[0]?.startsWith('-')) toks.shift()
    if (!toks.length) return []
  }

  // Redirects are plumbing.
  const args: string[] = []
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (REDIRECT.test(t)) {
      if (/^(?:\d*|&)(?:>>?|<)$/.test(t)) i++ // a bare operator: its target is the next word
      continue
    }
    // `x=$(pnpm test) y`, `a) pnpm test`: a closer in the middle of the segment sticks to its word.
    const word = /^[^('"`]*\)$/.test(t) ? t.replace(/\)+$/, '') : t
    if (word) args.push(word)
  }
  if (!args.length) return []

  // The launcher prefix (`pnpm --filter x exec`, `python -m`), then the program.
  let p = 0
  if (LAUNCHERS.has(args[0]!)) {
    p = 1
    while (p < args.length) {
      const t = args[p]!
      if (LAUNCHER_VALUE_FLAGS.has(t)) p += 2
      // `npx tsx a.mts`: an interpreter behind a launcher is one more of them.
      else if (t.startsWith('-') || LAUNCHER_WORDS.has(t) || INTERPRETERS.test(t)) p++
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
  const name = wrappedScript(args, p)
  const script = name ? [name, ...blanks.slice(p + 2)].join(' ') : ''
  return [{ segment: top, text: args.join(' '), blank: blanks.join(' '), head, script, family: name || familyOf(args, p) }]
}

/** Runner wrappers called by their bare name; any extensionless `./<word>` is read as one too. */
const RUNNER_WRAPPERS = /^(?:.*\/)?(?:tnt|jsuite)$/

/** `./tnt check` runs `bin/check.ts`: the script a wrapper's first argument names, or ''. */
function wrappedScript(args: string[], p: number): string {
  const program = unquote(args[p] ?? '')
  const name = args[p + 1] ?? ''
  if (!/^\.\/[\w-]+$/.test(program) && !RUNNER_WRAPPERS.test(program)) return ''
  return /^[A-Za-z][\w-]*$/.test(name) ? `bin/${name}` : ''
}

/** Runners whose next word is what they run on, not a subcommand worth telling apart (`vitest run`, `eslint src`). */
const ARG_RUNNERS = new Set(['vitest', 'jest', 'pytest', 'eslint', 'prettier', 'tsc', 'vue-tsc', 'mypy', 'pyright'])
const BARE_WORD = /^[A-Za-z][\w:-]*$/

/** A command's family: its program, with the subcommand or launcher that makes it what it is, and none of its arguments. */
function familyOf(args: string[], p: number): string {
  const raw = args[p]
  // `python3 -c "…"`, `node -`: inline code is not one command run again.
  if (raw === undefined || /\s|^\$[@*\d]/.test(unquote(raw))) return ''
  const program = unquote(raw).replace(/^\.\//, '').replace(/^.*node_modules\/\.bin\//, '')
  const own = /(?:^|\/)(bin\/[\w.-]+)$/.exec(program)?.[1]
  if (own) return own.replace(/\.(?:[cm]?[jt]s|sh|py|rb)$/, '')
  if (program.includes('/') || ARG_RUNNERS.has(program)) return program
  const launched = p > 0 && !/^(?:npx|pnpx|bunx)$/.test(args[0]!) && !args.slice(1, p).some((t) => /^(?:exec|dlx|x|-m)$/.test(t))
  if (launched) return `${args[0]} ${program}`
  const sub = args[p + 1] ?? ''
  return BARE_WORD.test(sub) ? `${program} ${sub}` : program
}

/** Every command a (compound) shell line invokes, in order. */
export function commandInvocations(command: string): Invocation[] {
  return shellSegments(command).flatMap((seg) => invocationsOf(seg))
}

/**
 * The families of the commands a line runs, each once: `cd x && ./tnt test-be
 * a.test.ts | tail` and `bin/test-be.ts --only b` are both `bin/test-be`. []
 * for a line that only reads or moves things (cat, git, jt).
 */
export function commandFamilies(command: string): string[] {
  return [...new Set(commandInvocations(command).map((i) => i.family).filter(Boolean))]
}

// ── What a shell line writes ────────────────────────────────────────────────

/** A file a segment writes. */
export interface ShellWrite {
  /** As typed, without its quotes; from `lineWrites`, with the line's variables and `cd`s followed. */
  path: string
  /** `output`: `>`, `>>` or `tee`; `stream`: a numbered or `&>` redirect; `file`: the last argument of cp, mv or `sed -i`. */
  by: 'output' | 'stream' | 'file'
  /** How many of the groups the segment closes were closed first: 0 for the command's own, 1 for `) > f`'s. */
  groupsClosed: number
}

/** `> f`, `>>f`, `x>f`, and `2>f`, `&>f` (the first group is then the stream); not `2>&1`, `->`, `=>` or `>(…)`. */
const WRITES_TO = /^(?:(\d+|&)|[^'"<>]*[^'"<>&\d=-])?>>?([^>&(].*)?$/

/** The files one segment writes, in order. What a `sh -c "…"` in it writes is not among them (`lineWrites` follows it). */
export function filesWritten(segment: string): ShellWrite[] {
  const { text, closes } = peelSegment(segment)
  return [text, ...closes].flatMap((part, groupsClosed) => {
    const out: ShellWrite[] = []
    // `x=$(pnpm test > f)`: the substitution's closer sticks to the file.
    const add = (word: string, by: ShellWrite['by']) => out.push({ path: unquote(word.includes('(') ? word : word.replace(/\)+$/, '')), by, groupsClosed })
    const words = shellWords(part)
    const plain: string[] = []
    let writesLast = false
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!
      if (/^\d*<|^\d*>&/.test(w)) continue // `2>&1`, `<<EOF`
      const redirect = WRITES_TO.exec(w)
      if (redirect) {
        const to = redirect[2] ?? words[++i]
        if (to) add(to, redirect[1] ? 'stream' : 'output')
        continue
      }
      if (w === 'tee') {
        while (words[i + 1]?.startsWith('-')) i++
        if (words[i + 1]) add(words[++i]!, 'output')
        continue
      }
      if ((w === 'cp' || w === 'mv') && words.length > i + 2) writesLast = true
      else if (w === 'sed' && /^(?:-[a-zA-Z]*i|--in-place)/.test(words[i + 1] ?? '')) writesLast = true
      plain.push(w)
    }
    if (writesLast) add(plain.at(-1)!, 'file')
    return out
  })
}

/** Where a command stands: the directory the line's last `cd` named ('' for the line's own), and the variables the line has set. */
interface ShellScope {
  dir: string
  vars: ReadonlyMap<string, string>
}

const withVars = (text: string, { vars }: ShellScope) => text.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, name) => vars.get(name) ?? all)

/** A path as seen from the directory the line stands in; one that starts at `/`, `~`, an unknown variable or a substitution is its own. */
function pathFrom(dir: string, path: string): string {
  let full = !dir || /^[/~$`]/.test(path) ? path : `${dir}/${path}`
  for (let was = ''; was !== full; ) [was, full] = [full, full.replace(/(^|\/)(?!\.\.?\/)[^/]+\/\.\.(?:\/|$)/, '$1')]
  return full
}

/**
 * The files a whole line writes, in order. Variables the line itself sets are
 * followed, and so is a `cd` — to the end of the subshell it is in: `(…)`, or
 * a group or loop that is piped or in the background. One in an `if`, a
 * `case`, a function's body or a group after `&&` may not have run, so it
 * ends there too.
 */
export function lineWrites(command: string, from: ShellScope = { dir: '', vars: new Map() }): ShellWrite[] {
  const out: ShellWrite[] = []
  let scope = from
  /** The groups and blocks still open: where the line stood before each, and whether what it changes ends with it. */
  const open: { before: ShellScope; ends: boolean }[] = []
  let prev = ''

  for (const { text: segment, then } of splitShell(command)) {
    /** Close the last one, and say where its own redirects are opened: where the line stood before it. */
    const close = () => {
      const block = open.pop()
      if (block?.ends || (block && /^[|&]$/.test(then))) scope = block.before
      return block?.before ?? scope
    }
    // After `&&` or `||` a group may not run; after a pipe it runs in a subshell.
    const afterChain =/^(?:&&|\|\|?)$/.test(prev)
    prev = then
    const { leads, text, closes } = peelSegment(segment)
    const words = shellWords(text)
    leads.forEach((lead, i) => {
      // The other branch starts where the first one did.
      if (lead === 'else' || lead === 'elif') scope = open.at(-1)?.before ?? scope
      else if (OPENS_GROUP.test(lead)) open.push({ before: scope, ends: lead === '(' || afterChain || OPENS_FUNCTION.test(leads[i - 1] ?? '') })
      else if (/^(?:if|case|while|until)$/.test(lead)) open.push({ before: scope, ends: lead === 'if' || lead === 'case' })
    })
    if (words[0] === 'for') open.push({ before: scope, ends: false })

    // `done > f` is opened before the loop starts; any other segment's own redirect, where its `cd` or assignment leaves the line.
    const blockStart = /^(?:fi|esac|done)$/.test(words[0] ?? '') ? close() : null
    for (const w of words[0] === 'export' ? words.slice(1) : words) {
      const set = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w)
      if (!set) break
      scope = { ...scope, vars: new Map(scope.vars).set(set[1]!, withVars(unquote(set[2]!), scope)) }
    }
    const to = words[0] === 'cd' ? words.slice(1).find((w) => !/^-./.test(w)) : undefined
    if (to) scope = { ...scope, dir: to === '-' ? '' : pathFrom(scope.dir, withVars(unquote(to), scope)) }
    const inner = shellString(words)
    // Behind another program (`docker exec app sh -c`) it may stand anywhere.
    if (inner !== null) out.push(...lineWrites(inner, SHELLS.has(words[0]!) ? scope : { ...scope, dir: '' }))
    const at = [blockStart ?? scope, ...closes.map(close)]
    for (const w of filesWritten(segment)) out.push({ ...w, path: pathFrom(at[w.groupsClosed]!.dir, withVars(w.path, at[w.groupsClosed]!)) })
  }
  return out
}
