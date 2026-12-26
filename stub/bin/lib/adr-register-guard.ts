import fs from 'node:fs'
import path from 'node:path'
import type { CheckGuard } from './guard-registry.js'

/**
 * The ADR register is two things that must agree: the files in `docs/adr/`,
 * and the citations through the code and the docs that lean on them, by
 * number (`ADR-NNNN`) and by path (a link to the file itself). The rules the
 * register keeps are in `docs/adr/README.md`.
 *
 * Two cheap checks catch most of what goes wrong: **no two files share a
 * number**, and **every number cited from the tree has a file behind it**.
 * The second is what catches a deletion: the citations outlive the file and
 * start pointing at nothing. And two branches that each take the next free
 * number meet as two files on one number, which the first catches at the
 * merge.
 *
 * Numbers are not the whole register. A link to `0005-old-slug.md` breaks
 * while the number behind it still resolves, when a record is renamed. So a
 * third check reads the **paths**: every link into the register must land on
 * a file, and when only the slug went stale it names the file that number
 * carries now, so repointing is mechanical.
 *
 * All three judge the **tracked** tree, handed in as the list `git ls-files`
 * gives (`tracked-files.ts`), the way every other guard `check` runs does. A
 * walk of the directory would read whatever is on one machine's disk, build
 * output and package stores included. A file that is on disk but not yet
 * `git add`ed is invisible here, as it is to the doc-corpus guard; add it and
 * run again.
 *
 * What none of the three can see: a citation of a number that now names a
 * different decision. That is why a number is never issued twice.
 *
 * Pure functions do the deciding; `collectAdrReferences`/`assertAdrRegisterIntact`
 * are the only parts that touch the filesystem.
 */

export interface AdrCitation {
  /** Zero-padded to four digits, so `ADR-9` and `ADR-0009` compare equal. */
  number: string
  /** Repo-relative, POSIX-separated, so the message is a clickable path. */
  file: string
  /** 1-based. */
  line: number
}

/** A link into the register (or, from inside it, out of it), resolved to a path. */
export interface AdrPathReference {
  /** Repo-relative and POSIX-separated, whatever vantage it was written from. */
  target: string
  /** Repo-relative, POSIX-separated, so the message is a clickable path. */
  file: string
  /** 1-based. */
  line: number
}

/** The register's own naming rule: `NNNN-slug.md`. `README.md` is not an ADR. */
const ADR_FILENAME = /^(\d{4})-.+\.md$/

/**
 * Short forms are matched too (`ADR-9`) and zero-padded before lookup: writing
 * fewer digits is a typo worth catching, not a citation worth exempting.
 */
const ADR_CITATION = /\bADR-(\d{1,4})\b/g

/** Where the register lives, repo-relative and POSIX-separated. */
const ADR_DIRECTORY = 'docs/adr'

/**
 * A path into the register, matched on its **tail**. Many links are written
 * relative to the citing file — a skill three directories down climbs back out
 * with `../../../` before naming the same file — and every one of those
 * spellings ends in the identical repo-rooted path. Matching the tail sidesteps
 * the prefix instead of resolving it.
 *
 * The delimiter class carries every character a path is wrapped in, not just
 * `)` — a markdown link whose text *is* the path,
 * `[docs/adr/README.md](docs/adr/README.md)`, has no `)` between the two
 * spellings, so a class that only stopped at `)` swallowed the `](` and read
 * one impossible path where there are two good ones.
 */
const ADR_PATH = new RegExp(`${ADR_DIRECTORY}/[^\\s()[\\]'"\`]+\\.md`, 'g')

/** A markdown inline link's target, which is how the register links itself. */
const MARKDOWN_LINK = /\]\(([^)\s]+)\)/g

/**
 * A path that stands for the naming rule rather than naming a file — the
 * README says two `NNNN-*.md` files may not share a number, and that sentence
 * is not a broken link.
 */
const PATH_TEMPLATE = /[*]|NNNN/

/** The register's own filenames, for saying what a number carries *now*. */
const ADR_TARGET_NUMBER = new RegExp(`^${ADR_DIRECTORY}/(\\d{4})-`)

/** Tracked, text by extension, but generated and enormous — nothing cites an ADR here. */
const IGNORED_FILES = new Set([
  'pnpm-lock.yaml',
])

/** Everything a human writes prose or code in. Anything else is not a citation site. */
const SCANNED_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.js',
  '.json',
  '.md',
  '.mjs',
  '.ts',
  '.tsx',
  '.vue',
  '.yaml',
  '.yml',
])

/**
 * The specs that must name numbers no ADR will ever carry, and paths no file
 * will ever sit at, in order to prove that a dangling citation and a broken
 * link fail. Skipping them is the alternative to assembling those fixtures
 * from fragments so the literal never appears, and a readable spec is worth
 * more than two files' worth of coverage.
 *
 * `doc-corpus-guard.test.ts` is here for the second reason only: it is the
 * spec for the sibling guard that checks links across the whole doc corpus,
 * and its fixtures name ADRs made up for the example.
 */
const SELF_REFERENTIAL_FILES = new Set([
  'bin/lib/__tests__/adr-register-guard.test.ts',
  'bin/lib/__tests__/doc-corpus-guard.test.ts',
])

/**
 * Groups ADR filenames by the number they claim. Names that don't follow
 * `NNNN-slug.md` are not ADRs and are dropped — `README.md` is the register,
 * not an entry in it.
 */
export function indexAdrFiles(fileNames: string[]): Map<string, string[]> {
  const index = new Map<string, string[]>()
  for (const name of fileNames) {
    const match = ADR_FILENAME.exec(name)
    if (!match)
      continue
    const claimants = index.get(match[1]!) ?? []
    claimants.push(name)
    index.set(match[1]!, claimants)
  }
  return index
}

/**
 * Pure duplicate check. Returns a message naming every collided number and all
 * its claimants — a merge of two branches can collide on several at once, and
 * stopping at the first would hide the rest.
 */
export function findDuplicateAdrNumbers(index: Map<string, string[]>): string | null {
  const collisions = [...index.entries()]
    .filter(([, claimants]) => claimants.length > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([number, claimants]) => `${number} is claimed by ${claimants.join(' and ')}`)

  return collisions.length ? collisions.join('; ') : null
}

/** Every `ADR-NNNN` in `source`, in reading order, with the line it sits on. */
export function findCitationsInSource(source: string, file: string): AdrCitation[] {
  const citations: AdrCitation[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(ADR_CITATION))
      citations.push({ number: match[1]!.padStart(4, '0'), file, line: i + 1 })
  })
  return citations
}

/**
 * Pure dangling check. Groups by number so one retired ADR reads as one
 * failure, and lists every site so the fix is a single pass.
 */
export function findDanglingCitations(citations: AdrCitation[], index: Map<string, string[]>): string | null {
  const dangling = new Map<string, string[]>()
  for (const citation of citations) {
    if (index.has(citation.number))
      continue
    const sites = dangling.get(citation.number) ?? []
    sites.push(`${citation.file}:${citation.line}`)
    dangling.set(citation.number, sites)
  }

  const reasons = [...dangling.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([number, sites]) => `ADR-${number} has no file in docs/adr/ but is cited at ${sites.join(', ')}`)

  return reasons.length ? reasons.join('; ') : null
}

/**
 * Every link into the register in `source`, resolved to a repo-relative path.
 *
 * Two spellings reach the same files. From anywhere in the tree a path is
 * written from the repo root — possibly behind a `../../` climb, which is why
 * only the tail is matched. From **inside** the register the links are bare
 * siblings (`0005-the-handler-context-supplies-the-database-and-the-time.md`), so those resolve
 * against the register's own directory; a link there that is already spelled
 * from the root is left to the first matcher rather than counted twice.
 */
export function findPathReferencesInSource(source: string, file: string): AdrPathReference[] {
  const references: AdrPathReference[] = []
  const insideRegister = file.startsWith(`${ADR_DIRECTORY}/`)

  source.split('\n').forEach((text, i) => {
    const line = i + 1

    for (const match of text.matchAll(ADR_PATH)) {
      if (!PATH_TEMPLATE.test(match[0]))
        references.push({ target: match[0], file, line })
    }

    if (!insideRegister)
      return

    for (const match of text.matchAll(MARKDOWN_LINK)) {
      const [target] = match[1]!.split('#')
      if (!target || target.includes('://') || target.startsWith('mailto:'))
        continue
      if (target.includes(`${ADR_DIRECTORY}/`) || PATH_TEMPLATE.test(target))
        continue
      references.push({ target: path.posix.join(ADR_DIRECTORY, target), file, line })
    }
  })

  return references
}

/**
 * Pure broken-path check, given a predicate for what is on disk. Grouped by
 * target so one renamed file reads as one failure, and when the number behind
 * it still has a file the message names that file — a stale slug is repointed
 * by reading the error, without going to the register to look it up.
 */
export function findBrokenAdrPaths(
  references: AdrPathReference[],
  index: Map<string, string[]>,
  exists: (target: string) => boolean,
): string | null {
  const broken = new Map<string, string[]>()
  for (const reference of references) {
    if (exists(reference.target))
      continue
    const sites = broken.get(reference.target) ?? []
    sites.push(`${reference.file}:${reference.line}`)
    broken.set(reference.target, sites)
  }

  const reasons = [...broken.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([target, sites]) => {
      const number = ADR_TARGET_NUMBER.exec(target)?.[1]
      const claimants = number ? index.get(number) : undefined
      const moved = claimants ? ` (${number} is now ${claimants.join(' and ')})` : ''
      return `${target} is not there${moved}, linked from ${sites.join(', ')}`
    })

  return reasons.length ? reasons.join('; ') : null
}

/**
 * The register's filenames: the tracked entries directly under `docs/adr/`.
 * A directory git tracks nothing in is an empty register.
 */
export function listAdrFileNames(trackedFiles: string[]): string[] {
  const prefix = `${ADR_DIRECTORY}/`
  return trackedFiles
    .filter(file => file.startsWith(prefix) && !file.slice(prefix.length).includes('/'))
    .map(file => file.slice(prefix.length))
    .sort()
}

/**
 * The tracked files a citation can sit in: prose and code by extension, minus
 * the lockfiles and the two specs that cite on purpose.
 */
export function selectCitationSites(trackedFiles: string[]): string[] {
  return trackedFiles.filter(file =>
    SCANNED_EXTENSIONS.has(path.extname(file))
    && !IGNORED_FILES.has(path.basename(file))
    && !SELF_REFERENTIAL_FILES.has(file),
  )
}

/**
 * Impure edge: reads each citation site in `trackedFiles` once and returns
 * both kinds of reference in it — the numbers cited and the paths linked. One
 * read, because the sources are the same sources and reading them twice would
 * double the only expensive part of the check.
 */
export function collectAdrReferences(repoRoot: string, trackedFiles: string[]): { citations: AdrCitation[], paths: AdrPathReference[] } {
  const citations: AdrCitation[] = []
  const paths: AdrPathReference[] = []

  for (const file of selectCitationSites(trackedFiles)) {
    const source = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    citations.push(...findCitationsInSource(source, file))
    paths.push(...findPathReferencesInSource(source, file))
  }

  return { citations, paths }
}

/**
 * Impure edge: reads both sides of the tracked tree and throws when any check
 * fails. The message names the offenders outright, so the failure is
 * actionable from test output alone.
 */
export function assertAdrRegisterIntact(repoRoot: string, trackedFiles: string[]): void {
  const index = indexAdrFiles(listAdrFileNames(trackedFiles))

  const duplicates = findDuplicateAdrNumbers(index)
  if (duplicates)
    throw new Error(`The ADR register has more than one decision on a number: ${duplicates}. Renumber the newer file and repoint its citations.`)

  const references = collectAdrReferences(repoRoot, trackedFiles)

  const dangling = findDanglingCitations(references.citations, index)
  if (dangling)
    throw new Error(`The ADR register is cited where it has no tracked file: ${dangling}. Either the file was lost — check \`git log -- docs/adr\` — or it is not yet \`git add\`ed, or the citation needs repointing.`)

  const tracked = new Set(trackedFiles)
  const broken = findBrokenAdrPaths(references.paths, index, target => tracked.has(target))
  if (broken)
    throw new Error(`The ADR register is linked at a path git does not track: ${broken}. A rename moves the slug as well as the number, and every link to it has to move too.`)
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'ADR register',
  run: ({ repoRoot, tracked }) => assertAdrRegisterIntact(repoRoot, tracked),
}
