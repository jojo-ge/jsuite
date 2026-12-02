#!/usr/bin/env node
// Brand herdr and Ghostty with jTicket, from the files beside this script.
//
//   node apply.mjs [--herdr | --herdr-theme | --herdr-plugin] [--ghostty] [--dry-run]
//
//   --herdr          both parts below
//   --herdr-theme    herdr's colours (herdr-theme.toml → [theme], [theme.custom])
//   --herdr-plugin   the sidebar rows that show jTicket's metadata tokens and the
//                    keybindings for the jticket plugin's actions (herdr-sidebar.toml)
//   --ghostty        the `jticket` Ghostty theme, copied into Ghostty's themes
//                    directory and named by the config's `theme =` line
//   --dry-run        say what would change, write nothing
//   --example        print the herdr plugin fragment as a commented example
//                    (config.example.toml is this output) and exit
//
// `./jsuite setup` runs it only when the human says yes. It is idempotent: a
// second run with the same flags changes nothing. Every file it changes is
// backed up first, beside itself, as <file>.bak-<YYYYMMDD-HHMMSS> (the Ghostty
// theme file one level up, as jticket.theme.bak-<stamp>, so Ghostty doesn't
// list the copy as a theme).
//
// herdr's config.toml: the parts asked for are written into one region at the
// end, between `# >>> jticket >>>` and `# <<< jticket <<<`, which the script
// owns and rewrites whole. TOML forbids a table twice, so the tables a part
// owns are first taken out of the rest of the file — theme: [theme] and
// [theme.*]; plugin: [ui.sidebar.spaces], [ui.sidebar.agents] and its
// sub-tables, and every [[keys.command]] whose command is a `jticket.*` action.
// Every other line is left as it was. A part already in the region stays
// there when a later run asks only for the other one. The result must pass
// `herdr config check` (no issue the old file didn't already have) before it
// is written.
//
// Ghostty's config: the single `theme = …` line becomes `theme = jticket`, and
// colour settings that would override the theme (background, palette,
// bold-color, …) are commented out as `# [jticket] <line>` — kept, not
// deleted. Then `ghostty +validate-config` checks it; a failure puts the
// backup back.
//
// Overrides (tests, unusual layouts): --herdr-config PATH (or HERDR_CONFIG_PATH),
// --ghostty-config PATH, --ghostty-themes DIR, --no-validate.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

export const REGION_START = '# >>> jticket >>>'
export const REGION_END = '# <<< jticket <<<'
const PART_MARK = (part) => `# -- jticket:${part} --`

/** The herdr parts, in the order they are written. */
export const HERDR_PARTS = ['theme', 'plugin']

/** The fragment files, read once. */
export function readFragments(dir = HERE) {
  return {
    theme: readFileSync(join(dir, 'herdr-theme.toml'), 'utf8'),
    plugin: readFileSync(join(dir, 'herdr-sidebar.toml'), 'utf8'),
  }
}

// ── herdr ───────────────────────────────────────────────────────────────────

// A table header: `[a.b]` or `[[a.b]]`, bare keys only. Array rows such as
// `  ["state_icon", …],` never match: they hold quotes, commas or braces.
const HEADER_RE = /^\s*(\[\[?)\s*([A-Za-z0-9_.-]+)\s*\]\]?\s*(#.*)?$/

function ownsTable(part, name, kind, body) {
  if (part === 'theme') return kind === '[' && (name === 'theme' || name.startsWith('theme.'))
  if (part === 'plugin') {
    if (kind === '[') return name === 'ui.sidebar.spaces' || name === 'ui.sidebar.agents' || name.startsWith('ui.sidebar.agents.')
    return name === 'keys.command' && /^\s*command\s*=\s*["']jticket\./m.test(body)
  }
  return false
}

/** The file cut into the root (lines before any header) and one block per table, each carrying the comment lines directly above its header. */
function splitTables(text) {
  const lines = text.split('\n')
  const blocks = [{ name: null, kind: null, lines: [] }]
  for (const line of lines) {
    const m = HEADER_RE.exec(line)
    if (m) {
      // The comment lines right above a header (no blank between) belong to it.
      const prev = blocks[blocks.length - 1].lines
      const lead = []
      while (prev.length && /^\s*#/.test(prev[prev.length - 1])) lead.unshift(prev.pop())
      blocks.push({ name: m[2], kind: m[1], lines: [...lead, line] })
    } else {
      blocks[blocks.length - 1].lines.push(line)
    }
  }
  return blocks
}

/** The region's text and which parts it holds, and the file without it. */
export function takeRegion(text) {
  const start = text.indexOf(REGION_START)
  if (start < 0) return { rest: text, parts: [] }
  const endAt = text.indexOf(REGION_END, start)
  const end = endAt < 0 ? text.length : endAt + REGION_END.length
  const region = text.slice(start, end)
  const parts = HERDR_PARTS.filter((p) => region.includes(PART_MARK(p)))
  return { rest: text.slice(0, start) + text.slice(end), parts }
}

/**
 * herdr's config with jTicket's parts in it: pure, so a test can hold it to
 * idempotence. `parts` are the parts asked for; parts the region already
 * holds are kept.
 */
export function herdrConfigWith(text, parts, fragments) {
  const { rest, parts: had } = takeRegion(text.replace(/\r\n/g, '\n'))
  const want = HERDR_PARTS.filter((p) => parts.includes(p) || had.includes(p))
  const kept = splitTables(rest)
    .filter((b) => !(b.name && want.some((p) => ownsTable(p, b.name, b.kind, b.lines.join('\n')))))
    .flatMap((b) => b.lines)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
  const region = [
    REGION_START,
    '# Written by apps/jticket/herdr-plugin/theme/apply.mjs (./jsuite setup). The',
    '# script owns this block and rewrites it whole: edit the fragments in the repo,',
    '# not here. Each run backs this file up beside itself first.',
    ...want.flatMap((p) => ['', PART_MARK(p), fragments[p].trimEnd()]),
    REGION_END,
  ].join('\n')
  return (kept ? `${kept}\n\n` : '') + region + '\n'
}

/** The commented example `./jsuite setup` prints: the plugin fragment alone. */
export function exampleConfig(fragments) {
  return [
    '# jTicket in herdr — the sidebar rows and keybindings that show and drive it.',
    '#',
    '# Generated: `node apps/jticket/herdr-plugin/theme/apply.mjs --example`. To put',
    '# it into ~/.config/herdr/config.toml (and keep it current), run',
    '# `node apps/jticket/herdr-plugin/theme/apply.mjs --herdr-plugin` — or copy it',
    '# by hand, then `herdr config check` and `herdr server reload-config`.',
    '',
    fragments.plugin.trimEnd(),
    '',
  ].join('\n')
}

// ── Ghostty ────────────────────────────────────────────────────────────────

/** Settings the jticket theme sets; the same line in the user's config would win over it. */
export const GHOSTTY_MASKING_KEYS = [
  'background', 'foreground', 'cursor-color', 'cursor-text', 'selection-background',
  'selection-foreground', 'bold-color', 'palette', 'split-divider-color',
  'unfocused-split-fill', 'unfocused-split-opacity', 'window-theme',
]
const GHOSTTY_MASK = '# [jticket] '

/** Ghostty's config naming the jticket theme: pure. */
export function ghosttyConfigWith(text) {
  const out = []
  let themed = false
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const key = /^\s*([A-Za-z0-9-]+)\s*=/.exec(line)?.[1]
    if (key === 'theme') {
      if (!themed) out.push('theme = jticket')
      themed = true
    } else if (key && GHOSTTY_MASKING_KEYS.includes(key)) {
      out.push(GHOSTTY_MASK + line)
    } else {
      out.push(line)
    }
  }
  let result = out.join('\n').trimEnd()
  if (!themed) result += (result ? '\n' : '') + 'theme = jticket'
  return result + '\n'
}

// ── Files ──────────────────────────────────────────────────────────────────

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

const tilde = (p) => (p.startsWith(homedir()) ? '~' + p.slice(homedir().length) : p)

function readOr(path, fallback = '') {
  return existsSync(path) ? readFileSync(path, 'utf8') : fallback
}

/**
 * Write `next` to `path` unless it is already that. Prints one line and
 * returns what happened. `check(candidatePath)` may veto the write by
 * returning an error message.
 */
function writeIfChanged(label, path, next, { dryRun, check, backupTo }) {
  const current = readOr(path, null)
  if (current === next) {
    console.log(`${label} ${tilde(path)}: already current`)
    return 'current'
  }
  if (dryRun) {
    console.log(`${label} ${tilde(path)}: would change (dry run)`)
    return 'would-change'
  }
  const problem = check?.(next)
  if (problem) {
    console.error(`${label} ${tilde(path)}: not changed — ${problem}`)
    return 'failed'
  }
  mkdirSync(dirname(path), { recursive: true })
  let backup = null
  if (current !== null) {
    backup = backupTo ? backupTo(stamp()) : `${path}.bak-${stamp()}`
    mkdirSync(dirname(backup), { recursive: true })
    copyFileSync(path, backup)
  }
  writeFileSync(path, next, 'utf8')
  console.log(`${label} ${tilde(path)}: ${current === null ? 'created' : `changed — backed up to ${tilde(backup)}`}`)
  return 'changed'
}

function findBin(candidates) {
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 10_000 })
      return bin
    } catch { /* next */ }
  }
  return null
}

/** `herdr config check`'s issue lines for a config file ([] when clean), or null when herdr can't be run. */
function herdrIssues(bin, configPath) {
  let out
  try {
    out = execFileSync(bin, ['config', 'check'], { env: { ...process.env, HERDR_CONFIG_PATH: configPath }, encoding: 'utf8', timeout: 20_000 })
  } catch (err) {
    out = `${err.stdout ?? ''}${err.stderr ?? ''}`
  }
  return out.split('\n').map((l) => l.trim()).filter((l) => l && !/^config:/.test(l))
}

function applyHerdr(parts, opts) {
  const path = opts.herdrConfig
  const next = herdrConfigWith(readOr(path), parts, readFragments())
  const bin = opts.validate ? findBin([process.env.HERDR_BIN, 'herdr', join(homedir(), '.local/bin/herdr')].filter(Boolean)) : null
  const check = bin
    ? (candidate) => {
        // Checked beside the real file, so its relative paths (a sound file) resolve the same.
        const probe = join(dirname(path), `.${basename(path)}.jticket-check`)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(probe, candidate, 'utf8')
        try {
          const before = new Set(existsSync(path) ? herdrIssues(bin, path) : [])
          const fresh = herdrIssues(bin, probe).map((l) => l.replaceAll(probe, path)).filter((l) => !before.has(l))
          return fresh.length ? `herdr config check: ${fresh.join('; ')}` : null
        } finally {
          rmSync(probe, { force: true })
        }
      }
    : null
  return writeIfChanged('herdr', path, next, { dryRun: opts.dryRun, check })
}

function ghosttyConfigPath() {
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const appSupport = join(homedir(), 'Library/Application Support/com.mitchellh.ghostty')
  const candidates = [join(appSupport, 'config.ghostty'), join(appSupport, 'config'), join(xdg, 'ghostty/config.ghostty'), join(xdg, 'ghostty/config')]
  return candidates.find((p) => existsSync(p)) ?? join(xdg, 'ghostty/config.ghostty')
}

function applyGhostty(opts) {
  const themeTarget = join(opts.ghosttyThemes, 'jticket')
  // Not backed up beside itself: Ghostty would list the copy as a theme.
  const themeResult = writeIfChanged('ghostty theme', themeTarget, readFileSync(join(HERE, 'jticket'), 'utf8'), {
    dryRun: opts.dryRun,
    backupTo: (at) => join(dirname(opts.ghosttyThemes), `jticket.theme.bak-${at}`),
  })
  const path = opts.ghosttyConfig
  const before = readOr(path, null)
  const result = writeIfChanged('ghostty', path, ghosttyConfigWith(before ?? ''), { dryRun: opts.dryRun })
  if (result === 'changed' && opts.validate) {
    const bin = findBin(['ghostty', '/Applications/Ghostty.app/Contents/MacOS/ghostty'])
    if (bin) {
      try {
        execFileSync(bin, ['+validate-config', `--config-file=${path}`], { encoding: 'utf8', timeout: 20_000 })
      } catch (err) {
        if (before === null) rmSync(path, { force: true })
        else writeFileSync(path, before, 'utf8')
        console.error(`ghostty ${tilde(path)}: put back — ghostty +validate-config failed: ${String(err.stdout || err.stderr || err.message).trim()}`)
        return 'failed'
      }
    }
  }
  return themeResult === 'failed' ? 'failed' : result
}

// ── CLI ────────────────────────────────────────────────────────────────────

function usage(code) {
  const text = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')
  ;(code ? console.error : console.log)(text)
  process.exit(code)
}

export function main(argv = process.argv.slice(2)) {
  const opts = {
    dryRun: false,
    validate: true,
    herdrConfig: process.env.HERDR_CONFIG_PATH || join(homedir(), '.config/herdr/config.toml'),
    ghosttyConfig: null,
    ghosttyThemes: join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'ghostty/themes'),
  }
  const parts = new Set()
  let ghostty = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--herdr') HERDR_PARTS.forEach((p) => parts.add(p))
    else if (a === '--herdr-theme') parts.add('theme')
    else if (a === '--herdr-plugin') parts.add('plugin')
    else if (a === '--ghostty') ghostty = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--no-validate') opts.validate = false
    else if (a === '--herdr-config') opts.herdrConfig = argv[++i]
    else if (a === '--ghostty-config') opts.ghosttyConfig = argv[++i]
    else if (a === '--ghostty-themes') opts.ghosttyThemes = argv[++i]
    else if (a === '--example') {
      process.stdout.write(exampleConfig(readFragments()))
      return 0
    } else if (a === '--help' || a === '-h') usage(0)
    else {
      console.error(`unknown option: ${a}`)
      usage(2)
    }
  }
  if (!parts.size && !ghostty) usage(2)
  opts.ghosttyConfig ??= ghosttyConfigPath()
  const results = []
  if (parts.size) results.push(applyHerdr([...parts], opts))
  if (ghostty) results.push(applyGhostty(opts))
  return results.includes('failed') ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main()
