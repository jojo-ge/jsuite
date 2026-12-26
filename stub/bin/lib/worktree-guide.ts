import fs from 'node:fs'
import path from 'node:path'

/**
 * The worktree guide (`docs/worktree-guide.md`) is what every session that
 * makes a worktree in the app reads, and jTicket serves it to them. It is
 * prose, so nothing in the code it describes holds it true: a renamed command
 * or a moved script leaves the guide sending every session to something that
 * is not there. This module reads what the guide claims, and
 * `test/unit/worktree-guide.test.ts` fails on any claim that names nothing.
 *
 * The guide claims three kinds of thing, anywhere in it, fenced blocks too
 * (its fences are the commands sessions copy):
 *
 * - **A command**, `./<app> <command> …`: `bin/<command>.ts` (or `.sh`) must
 *   exist, as the runner looks for it. Its first argument, when it is a bare
 *   word, is a subcommand (`slot destroy-sandbox`, `fleet state`) and must be
 *   a string literal in that script, `'destroy-sandbox'`: a mention in a
 *   comment is not one. Every `--flag` it passes must appear in
 *   the script or in a `./lib/` module the script imports.
 * - **A `bin/` path**: the file or folder must exist.
 * - **A source**: each backticked path in its `## Sources` list must exist.
 *   jTicket hashes those files to tell when the guide may be stale.
 *
 * A command or an argument written as a shape — `./<app> <command>`,
 * `<branch>`, `pool-<name>` — names nothing and is left alone.
 */

/** Where the guide lives, from the app's root. */
export const GUIDE_FILE = 'docs/worktree-guide.md'

/** One `./<app> <command> …` the guide names. */
export interface GuideCommand {
  command: string
  /** The first argument when it is a bare word: a subcommand. */
  sub: string | null
  flags: string[]
  /** 1-based. */
  line: number
}

/** Where a command's arguments stop: a code span's end, a shell operator, a comment, a closing quote or subshell. */
const COMMAND_END = /`|&&|\|\||[;|)"#]/

/** A path or a command written as a shape, as `bin/lib/doc-corpus-guard.ts` reads one, plus a shell variable. */
const PATH_TEMPLATE = /[*<>{}$]|NNNN/

/** A bare word, as a subcommand is written: no shape, no path, no value. */
const BARE_WORD = /^[a-z][a-z0-9-]*$/

/** Every command the guide names, in reading order. */
export function guideCommands(source: string, app: string): GuideCommand[] {
  // A lookahead, so a second command on the same line (`… && ./app …`) is found too.
  const runner = new RegExp(`\\./${app}(?=\\s+[^\\s\`])`, 'g')
  const commands: GuideCommand[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(runner)) {
      const [command, ...args] = text.slice(match.index + match[0].length).split(COMMAND_END)[0]!.trim().split(/\s+/)
      if (!command || PATH_TEMPLATE.test(command))
        continue
      const sub = args[0] !== undefined && BARE_WORD.test(args[0]) ? args[0] : null
      const flags = args.filter(arg => /^--[a-z]/.test(arg)).map(arg => arg.split('=')[0]!)
      commands.push({ command, sub, flags, line: i + 1 })
    }
  })
  return commands
}

/** Every `bin/` path the guide names, with its 1-based line. */
export function guideBinPaths(source: string): { target: string, line: number }[] {
  const paths: { target: string, line: number }[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(/(?<![\w./-])bin\/[\w./*<>{}-]*/g)) {
      const target = match[0].replace(/[.]+$/, '')
      if (!PATH_TEMPLATE.test(target))
        paths.push({ target, line: i + 1 })
    }
  })
  return paths
}

/** The paths the guide's `## Sources` section lists: one backticked path a bullet. */
export function guideSources(source: string): string[] {
  const lines = source.split('\n')
  const start = lines.findIndex(line => /^##\s+Sources\s*$/.test(line))
  if (start < 0)
    return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => /^#{1,2}\s/.test(line))
  return (end < 0 ? rest : rest.slice(0, end))
    .map(line => /^\s*[-*]\s+`([^`]+)`/.exec(line)?.[1])
    .filter((target): target is string => !!target)
}

/** The script `./<app> <command>` runs, from the app's root, or null when there is none. */
function commandScript(root: string, command: string): string | null {
  return ['ts', 'sh'].map(ext => `bin/${command}.${ext}`).find(file => fs.existsSync(path.join(root, file))) ?? null
}

/** A script's text, and the texts of the `./lib/` modules it imports, where its flags may be parsed. */
function scriptTexts(root: string, script: string): { script: string, libs: string[] } {
  const text = fs.readFileSync(path.join(root, script), 'utf8')
  const libs = [...text.matchAll(/from '\.\/lib\/([\w-]+)\.js'/g)]
    .map(match => path.join(root, 'bin/lib', `${match[1]}.ts`))
    .filter(file => fs.existsSync(file))
    .map(file => fs.readFileSync(file, 'utf8'))
  return { script: text, libs }
}

/** `text` as a RegExp source that matches it literally. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Whether `flag` is written in `text` as a whole flag, not as the start of a longer one. */
function mentionsFlag(text: string, flag: string): boolean {
  return new RegExp(`${literal(flag)}(?![\\w-])`).test(text)
}

/**
 * Every claim of the guide at `root`/`file` that names nothing, as
 * `file:line: why`; the guide's own absence is one problem. `app` is the
 * runner's name, app.json's `name`.
 */
export function guideProblems(root: string, app: string, file = GUIDE_FILE): string[] {
  const guidePath = path.join(root, file)
  if (!fs.existsSync(guidePath))
    return [`${file}: the guide is missing`]
  const source = fs.readFileSync(guidePath, 'utf8')
  const problems: string[] = []

  if (!fs.existsSync(path.join(root, app)))
    problems.push(`${file}: no runner ./${app} at the app's root`)

  for (const { command, sub, flags, line } of guideCommands(source, app)) {
    const at = `${file}:${line}`
    if (command.includes('/')) {
      problems.push(`${at}: ./${app} ${command}: the runner takes a command name, not a path`)
      continue
    }
    const script = commandScript(root, command)
    if (!script) {
      problems.push(`${at}: ./${app} ${command} has no script bin/${command}.ts`)
      continue
    }
    const texts = scriptTexts(root, script)
    if (sub && !new RegExp(`(['"])${literal(sub)}\\1`).test(texts.script))
      problems.push(`${at}: ./${app} ${command} has no subcommand ${sub} in ${script}`)
    for (const flag of flags) {
      if (![texts.script, ...texts.libs].some(text => mentionsFlag(text, flag)))
        problems.push(`${at}: ./${app} ${command} takes no ${flag}: ${script} never names it`)
    }
  }

  for (const { target, line } of guideBinPaths(source)) {
    if (!fs.existsSync(path.join(root, target)))
      problems.push(`${file}:${line}: ${target} does not exist`)
  }

  const sources = guideSources(source)
  if (!sources.length)
    problems.push(`${file}: no ## Sources section listing the files the guide rests on`)
  for (const target of sources) {
    if (!fs.existsSync(path.join(root, target)))
      problems.push(`${file}: the source ${target} does not exist`)
  }

  return problems
}
