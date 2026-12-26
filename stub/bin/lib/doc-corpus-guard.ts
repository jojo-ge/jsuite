import fs from 'node:fs'
import path from 'node:path'
import type { CheckGuard } from './guard-registry.js'

/**
 * ADR-0010 (`docs/adr/0010-what-earns-a-doc-its-place.md`) decides what a
 * doc has to carry to stay, and says outright that no machine can judge that.
 * It keeps **reachability** as the backstop instead: the cheap mechanical
 * check that catches a link pointing at nothing, and a doc nothing points at.
 *
 * This is that backstop, and it is two checks over the tracked markdown:
 *
 * 1. **Every path a doc claims resolves.** A path is claimed in a markdown
 *    link, and as often in prose, in backticks: a guide that names a file in a
 *    folder that was renamed, or one that points into gitignored scratch. So a
 *    claim is either a markdown link or a **root-anchored path**: one with a
 *    directory in it, starting at a directory that exists at the repo root. A
 *    bare name in a sentence ("its `SKILL.md`") claims nothing and is left
 *    alone.
 * 2. **Every doc is reachable** from a document that stays. A doc nothing
 *    mentions is a doc nobody will find, and a corpus rots because deletions
 *    leave survivors stranded rather than dangling. A doc that nothing links
 *    either gets an entry in `ENTRY_POINT_DOCS` below, with its reason, or it
 *    gets deleted.
 *
 * Tracked-ness is the whole point of asking git rather than the filesystem.
 * A link into a gitignored folder resolves on its author's disk and on nobody
 * else's; only `git ls-files` can tell the difference between a file that is
 * there and a file that ships.
 *
 * That list arrives as an argument rather than being fetched inside the check,
 * because the two callers stand in different places. `check` runs on the
 * host, where git is; the unit suite runs in the `app` container, which, from
 * a sandbox, has no reachable gitdir. So `listTrackedFiles` (in
 * `tracked-files.ts`, shared by every register guard) is the host's edge, and
 * every spec hands the check the list it wants judged.
 *
 * Pure functions do the deciding; `collectDocReferences`/`assertDocCorpusIntact`
 * are the only parts that touch the disk.
 *
 * The ADR register has its own, narrower guard in `adr-register-guard.ts`:
 * numbers, not links, and it reads every tracked text file rather than just
 * the docs.
 * The two overlap on ADR links written inside markdown, and that is fine —
 * the register guard is the one that can say which file a number carries now.
 */

/** Where a doc names a path, and the line it names it on. */
export interface DocReference {
  /** As written, minus any `#fragment`. Resolution is the caller's job. */
  target: string
  /** Repo-relative, POSIX-separated, so the message is a clickable path. */
  file: string
  /** 1-based. */
  line: number
}

/**
 * Documents that nothing links **by design**, because they are loaded by
 * filename rather than found by following a link. Each is a genuine front
 * door, not a doc that lost its inbound link:
 *
 * - `README.md`: the repository's, rendered by the forge itself.
 * - `CLAUDE.md`: read by the agent harness on every session, by name.
 * - `CONTEXT.md`: the app's domain language, read by name.
 *
 * A doc another tool reads by name, such as a brand or design guide a skill
 * parses, is added here with that tool as its reason. Adding to this list is
 * how a doc opts out of the reachability rule, so it should stay short enough
 * to read in one glance.
 */
export const ENTRY_POINT_DOCS: ReadonlySet<string> = new Set([
  'CLAUDE.md',
  'CONTEXT.md',
  'README.md',
])

/**
 * A skill's own front page. The harness discovers skills by walking each
 * folder under `.claude/skills` and reading its `SKILL.md` frontmatter, so no
 * document links them and none ever will. Their `references/` are **not**
 * exempt — a reference file is reached from its `SKILL.md` or not at all.
 */
const SKILL_ENTRY_POINT = /^\.claude\/skills\/[^/]+\/SKILL\.md$/

/**
 * Directories whose markdown is not ours to keep or delete: a generated
 * project whose READMEs a tool writes, and would write again over any edit.
 * None yet. An app that adds one names it here, with the tool that writes it.
 */
const NON_DOC_DIRECTORIES: readonly string[] = []

/**
 * Docs whose prose paths are not this repo's to keep: a vendored upstream
 * skill, whose references name files in whatever project it is pointed at.
 * Editing it to satisfy a repo rule only diverges it from upstream. None yet;
 * an app that vendors one names its folder here, with the upstream it came
 * from.
 *
 * Their markdown **links** are still checked; a link is a promise either way.
 * This exempts the paths written in prose.
 */
const UNGOVERNED_PROSE_TREES: readonly string[] = []

/**
 * A path written as a shape rather than as a file — `docs/adr/NNNN-*.md`,
 * `server/services/<domain>.service.ts`, a `{placeholder}`. Docs teach with
 * these, and none of them is a broken link.
 */
const PATH_TEMPLATE = /[*<>{}]|NNNN/

/** A markdown inline link or image, which is the only form this corpus uses. */
const MARKDOWN_LINK = /!?\[[^\]]*\]\(([^)\s]+)\)/g

/**
 * A path that ends in `.md`, wherever it appears — inside a link, inside
 * backticks, or bare in a sentence. Reachability asks whether a reader can
 * *find* the doc, and a backticked path in a table does that as well as a
 * link does. Half the skill corpus points at its own references this way.
 *
 * `.md` and nothing else, on purpose. The same rule over `.ts` would flag the
 * framework-reference skills, whose prose is full of paths from *their*
 * upstream documentation (`server/api/hello.ts`, `app/app.config.ts`) that
 * were never meant to name a file here. Docs pointing at docs is the corpus
 * this guard is for.
 */
const MARKDOWN_PATH = /[\w@.][\w@./-]*\.md\b/g

/** Links that leave the repository, and links that stay on the page. */
function isLocalTarget(target: string): boolean {
  return !target.startsWith('#') && !target.startsWith('mailto:') && !target.includes('://')
}

/** The corpus: tracked markdown, minus the directories that aren't ours. */
export function listDocs(trackedFiles: string[]): string[] {
  return trackedFiles
    .filter(file => file.endsWith('.md'))
    .filter(file => !NON_DOC_DIRECTORIES.some(dir => file.startsWith(dir)))
    .sort()
}

/**
 * Every path git tracks, directories included — a link to `test/server/`
 * names a real place even though git only ever lists the files under it.
 */
export function indexTrackedPaths(trackedFiles: string[]): Set<string> {
  const paths = new Set<string>()
  for (const file of trackedFiles) {
    paths.add(file)
    for (let dir = path.posix.dirname(file); dir && dir !== '.'; dir = path.posix.dirname(dir))
      paths.add(dir)
  }
  return paths
}

/**
 * The repo-relative paths a target could mean, read from `file`.
 *
 * Two spellings are in use and both are correct. A doc links its neighbours
 * relative to itself (`references/brief-template.md`); a doc pointing into the
 * codebase writes the path from the repo root (`server/utils/errors.ts`),
 * because that is how the path reads everywhere else — in an import, in a
 * stack trace, in `git log`. Trying both is what lets a skill three
 * directories down cite `server/` without climbing out with `../../../`.
 */
export function resolveDocTarget(file: string, target: string): string[] {
  const trimmed = target.split('#')[0]!.replace(/\/+$/, '')
  if (!trimmed)
    return []
  const relative = path.posix.normalize(path.posix.join(path.posix.dirname(file), trimmed))
  const fromRoot = path.posix.normalize(trimmed)
  return relative === fromRoot ? [relative] : [relative, fromRoot]
}

/** Every local markdown link in `source`, in reading order. */
export function findLinksInDoc(source: string, file: string): DocReference[] {
  const links: DocReference[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(MARKDOWN_LINK)) {
      const target = match[1]!
      if (isLocalTarget(target) && !PATH_TEMPLATE.test(target))
        links.push({ target, file, line: i + 1 })
    }
  })
  return links
}

/** Every `*.md` path named in `source`, linked or merely written. */
export function findDocMentionsInDoc(source: string, file: string): DocReference[] {
  const mentions: DocReference[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(MARKDOWN_PATH)) {
      if (!PATH_TEMPLATE.test(match[0]))
        mentions.push({ target: match[0], file, line: i + 1 })
    }
  })
  return mentions
}

/**
 * The directories a repo-rooted path can start at. Read from what git tracks
 * rather than from disk, so a gitignored directory is not a valid anchor:
 * `docs/scratch/…` has to read as a claim about `docs/`, or a link into the
 * gitignored scratch would go on passing.
 */
export function listTopLevelDirectories(trackedFiles: string[]): Set<string> {
  const directories = new Set<string>()
  for (const file of trackedFiles) {
    const [first, ...rest] = file.split('/')
    if (rest.length)
      directories.add(first!)
  }
  return directories
}

/**
 * The mentions that read as a claim about where a file is, rather than as a
 * name in a sentence. Two things separate them: a claim has a directory in it,
 * and that directory exists at the repo root. `docs/scratch/plan.md`
 * qualifies; `references/brief-template.md`, written by a skill about
 * *another* skill's folder, does not, and neither does a bare `SKILL.md`.
 */
export function selectRootAnchoredMentions(mentions: DocReference[], topLevelDirectories: Set<string>): DocReference[] {
  return mentions.filter((mention) => {
    if (UNGOVERNED_PROSE_TREES.some(tree => mention.file.startsWith(tree)))
      return false
    const [first, ...rest] = mention.target.split('/')
    return rest.length > 0 && topLevelDirectories.has(first!)
  })
}

/** Whether a doc is allowed to have nothing pointing at it. */
export function isDocEntryPoint(file: string): boolean {
  return ENTRY_POINT_DOCS.has(file) || SKILL_ENTRY_POINT.test(file)
}

/**
 * Pure resolution check over everything a doc claims — its links and its
 * root-anchored paths alike. Grouped by target so one moved file reads as one
 * failure however many docs named it, and every site is listed so the fix is a
 * single pass. Sites are deduped: a link whose text *is* its target is read
 * twice, once as a link and once as a path, and it is still one place to fix.
 */
export function findUnresolvedLinks(links: DocReference[], trackedPaths: Set<string>): string | null {
  const unresolved = new Map<string, Set<string>>()
  for (const link of links) {
    if (resolveDocTarget(link.file, link.target).some(candidate => trackedPaths.has(candidate)))
      continue
    const sites = unresolved.get(link.target) ?? new Set<string>()
    sites.add(`${link.file}:${link.line}`)
    unresolved.set(link.target, sites)
  }

  const reasons = [...unresolved.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([target, sites]) => `${target}, named by ${[...sites].join(', ')}`)

  return reasons.length ? reasons.join('; ') : null
}

/**
 * Pure reachability check: walks out from the entry points along the mentions
 * and names whatever it never arrives at.
 *
 * Only docs that are themselves reachable pass their mentions on. A retired
 * corner of the corpus that still cross-links internally is exactly the shape
 * this is looking for, and counting its mentions would hide it.
 */
export function findUnreachableDocs(docs: string[], mentions: DocReference[]): string | null {
  const corpus = new Set(docs)
  const outbound = new Map<string, Set<string>>()
  for (const mention of mentions) {
    for (const candidate of resolveDocTarget(mention.file, mention.target)) {
      if (!corpus.has(candidate) || candidate === mention.file)
        continue
      const targets = outbound.get(mention.file) ?? new Set<string>()
      targets.add(candidate)
      outbound.set(mention.file, targets)
    }
  }

  const reached = new Set<string>()
  const pending = docs.filter(isDocEntryPoint)
  while (pending.length) {
    const doc = pending.pop()!
    if (reached.has(doc))
      continue
    reached.add(doc)
    for (const target of outbound.get(doc) ?? [])
      pending.push(target)
  }

  const stranded = docs.filter(doc => !reached.has(doc))
  return stranded.length ? stranded.join(', ') : null
}

/**
 * Impure edge: reads every doc once and returns both kinds of reference in it.
 * One read, because the links are a subset of the mentions and reading the
 * corpus twice would double the only part of this that touches disk.
 */
export function collectDocReferences(repoRoot: string, docs: string[]): { links: DocReference[], mentions: DocReference[] } {
  const links: DocReference[] = []
  const mentions: DocReference[] = []
  for (const doc of docs) {
    const source = fs.readFileSync(path.join(repoRoot, doc), 'utf8')
    links.push(...findLinksInDoc(source, doc))
    mentions.push(...findDocMentionsInDoc(source, doc))
  }
  return { links, mentions }
}

/**
 * Impure edge: reads the docs `trackedFiles` names and throws when either
 * check fails. The message names the offenders outright, so the failure is
 * actionable from `check`'s output alone.
 */
export function assertDocCorpusIntact(repoRoot: string, trackedFiles: string[]): void {
  const docs = listDocs(trackedFiles)
  const references = collectDocReferences(repoRoot, docs)

  const claimed = [
    ...references.links,
    ...selectRootAnchoredMentions(references.mentions, listTopLevelDirectories(trackedFiles)),
  ]
  const unresolved = findUnresolvedLinks(claimed, indexTrackedPaths(trackedFiles))
  if (unresolved)
    throw new Error(`A tracked doc names a path git does not track: ${unresolved}. Either the file moved, or the path points into something gitignored, which reads as a dead end on every machine but this one.`)

  const unreachable = findUnreachableDocs(docs, references.mentions)
  if (unreachable)
    throw new Error(`A tracked doc is reachable from nothing that stays: ${unreachable}. Link it from a doc that does stay, or delete it: see docs/adr/0010-what-earns-a-doc-its-place.md.`)
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Doc corpus',
  run: ({ repoRoot, tracked }) => assertDocCorpusIntact(repoRoot, tracked),
}
