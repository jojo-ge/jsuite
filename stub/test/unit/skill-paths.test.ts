import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveDocTarget } from '../../bin/lib/doc-corpus-guard'

/**
 * The project skills (`.claude/skills/`) and `CLAUDE.md` send an agent to the
 * app's files: "the note's routes are the pattern", "mirror note.factory.ts".
 * A rename or a deleted file leaves that pointer behind, and the agent who
 * follows it copies nothing, or guesses. The doc guard
 * (`bin/lib/doc-corpus-guard.ts`) checks only markdown links and `.md` paths;
 * this spec checks every path these docs name.
 *
 * A path is claimed two ways:
 *
 * - **A markdown link.** Its target resolves from the doc's own folder or from
 *   the repo root, the two spellings the doc guard accepts too.
 * - **A root-anchored path in inline code**, outside fenced blocks: a token
 *   with a folder in it that starts at a folder the app has at its root
 *   (`server/services/note.service.ts`, `test/server/` inside
 *   `` `./stubapp test-be test/server/` ``). A fenced block is an example to
 *   copy, which names files that do not exist yet on purpose.
 *
 * A path written as a shape — `server/types/<domain>/<action>.ts`, a `*` — is
 * a template and names no file.
 *
 * The framework references (`nuxt`, `vue`, `vitest`) quote their upstream
 * documentation, whose prose names files of an example project
 * (`server/api/hello.ts`). Their links are checked; their inline paths are
 * not.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const SKILLS_DIR = '.claude/skills'

/** Skills whose inline paths are an upstream project's, not this app's. */
const FRAMEWORK_REFERENCE_SKILLS = ['nuxt', 'vitest', 'vue'] as const

/**
 * The app's own root folders. A path starting at one is a claim even when the
 * folder is gone, so renaming `shared/` fails every path that named it rather
 * than turning them into words. An app that adds a root folder is covered by
 * the disk alone; it adds the folder here to keep that guarantee.
 */
const APP_FOLDERS = ['.claude', '.husky', 'app', 'bin', 'docs', 'layers', 'server', 'shared', 'test']

/** Root folders that are build output, dependencies or scratch: never a place a doc can point to. */
const NOT_ANCHORS = new Set([
  '.cache',
  '.data',
  '.git',
  '.nitro',
  '.nuxt',
  '.output',
  '.pnpm-store',
  '.worktrees',
  'coverage',
  'dist',
  'logs',
  'node_modules',
  'playwright-report',
  'test-results',
  'tmp',
])

/** A path written as a shape rather than as a file. */
const PATH_TEMPLATE = /[*<>{}$]|NNNN|\.\.\./

/** A markdown inline link or image. */
const MARKDOWN_LINK = /!?\[[^\]]*\]\(([^)\s]+)\)/g

/** One inline code span. */
const INLINE_CODE = /`([^`]+)`/g

interface PathClaim {
  /** As written, minus any `#fragment`. */
  target: string
  /** Repo-relative. */
  file: string
  line: number
  kind: 'link' | 'code'
}

/** The folders at `root` a root-anchored path can start at. */
function anchorFolders(root: string): Set<string> {
  return new Set([
    ...APP_FOLDERS,
    ...fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !NOT_ANCHORS.has(entry.name))
      .map(entry => entry.name),
  ])
}

/** The lines of `source` outside fenced code blocks, with their 1-based numbers. */
function proseLines(source: string): [string, number][] {
  const lines: [string, number][] = []
  let fenced = false
  source.split('\n').forEach((text, i) => {
    if (/^\s*(?:```|~~~)/.test(text)) {
      fenced = !fenced
      return
    }
    if (!fenced)
      lines.push([text, i + 1])
  })
  return lines
}

/** Every path `source` claims, in reading order. */
function pathClaims(source: string, file: string, anchors: Set<string>, opts: { inlineCode: boolean }): PathClaim[] {
  const claims: PathClaim[] = []
  for (const [text, line] of proseLines(source)) {
    for (const match of text.matchAll(MARKDOWN_LINK)) {
      const target = match[1]!.split('#')[0]!
      if (target && !match[1]!.includes('://') && !match[1]!.startsWith('mailto:') && !PATH_TEMPLATE.test(target))
        claims.push({ target, file, line, kind: 'link' })
    }
    if (!opts.inlineCode)
      continue
    for (const match of text.matchAll(INLINE_CODE)) {
      for (const token of match[1]!.split(/\s+/)) {
        const target = token.replace(/[),.:;'"]+$/, '').split('#')[0]!
        const [first, ...rest] = target.split('/')
        if (rest.length && anchors.has(first!) && !PATH_TEMPLATE.test(target))
          claims.push({ target, file, line, kind: 'code' })
      }
    }
  }
  return claims
}

/** Whether a claim names something on disk: a link from the doc's folder or the root (as the doc guard reads one), a code path from the root. */
function resolves(root: string, claim: PathClaim): boolean {
  const candidates = claim.kind === 'link'
    ? resolveDocTarget(claim.file, claim.target)
    : [claim.target.replace(/\/+$/, '')]
  return candidates.some(candidate => fs.existsSync(path.join(root, candidate)))
}

/** Every claim in `files` (repo-relative) that names nothing, as `file:line: target`. */
function unresolvedClaims(root: string, files: string[]): string[] {
  const anchors = anchorFolders(root)
  return files.flatMap((file) => {
    const skill = file.split('/')[2]
    const inlineCode = !(FRAMEWORK_REFERENCE_SKILLS as readonly string[]).includes(skill ?? '')
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    return pathClaims(source, file, anchors, { inlineCode })
      .filter(claim => !resolves(root, claim))
      .map(claim => `${claim.file}:${claim.line}: ${claim.target}`)
  })
}

/** Every markdown file under the project skills, repo-relative. */
function skillDocs(root: string): string[] {
  return fs.readdirSync(path.join(root, SKILLS_DIR), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort()
}

describe('every path a project skill names exists', () => {
  it('holds for the skills and CLAUDE.md', () => {
    const files = [...skillDocs(repoRoot), 'CLAUDE.md']
    expect(files).toContain('.claude/skills/nuxt-api-endpoint/SKILL.md')
    expect(unresolvedClaims(repoRoot, files)).toEqual([])
  })

  it('names only framework references that are skills here', () => {
    for (const skill of FRAMEWORK_REFERENCE_SKILLS)
      expect(fs.existsSync(path.join(repoRoot, SKILLS_DIR, skill, 'SKILL.md')), skill).toBe(true)
  })
})

describe('the path check', () => {
  function fixture(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-paths-'))
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), text)
    }
    return root
  }

  function cleanup(root: string) {
    fs.rmSync(root, { recursive: true, force: true })
  }

  it('fails a link, and an inline path, that name no file', () => {
    const root = fixture({
      'server/services/note.service.ts': '',
      'test/server/services/note.service.test.ts': '',
      '.claude/skills/api/SKILL.md': [
        'The service: [note.service.ts](server/services/note.service.ts).',
        'The reads: [note.reads.ts](server/services/note.reads.ts).',
        'Run `./stubapp test-be test/server/services/gone.test.ts` first.',
        'Another skill: [db](../db/SKILL.md#section).',
      ].join('\n'),
    })
    try {
      expect(unresolvedClaims(root, ['.claude/skills/api/SKILL.md'])).toEqual([
        '.claude/skills/api/SKILL.md:2: server/services/note.reads.ts',
        '.claude/skills/api/SKILL.md:3: test/server/services/gone.test.ts',
        '.claude/skills/api/SKILL.md:4: ../db/SKILL.md',
      ])
    }
    finally {
      cleanup(root)
    }
  })

  it('passes a path that exists, a template, a fenced example, a URL and a word', () => {
    const root = fixture({
      'server/services/note.service.ts': '',
      'test/server/factories/note.factory.ts': '',
      '.claude/skills/api/references/more.md': '',
      '.claude/skills/api/SKILL.md': [
        '`server/services/note.service.ts`, `test/server/factories/`, and [more](references/more.md).',
        'A new one is `server/services/<domain>.service.ts`, or `app/composables/*.ts`.',
        '```ts',
        '// server/services/thing.service.ts',
        'import { x } from \'`server/gone.ts`\'',
        '```',
        'See [the docs](https://nuxt.com/docs) and `/api/notes/:id`, `~~/server/types/x`, `SKILL.md`.',
      ].join('\n'),
    })
    try {
      expect(unresolvedClaims(root, ['.claude/skills/api/SKILL.md'])).toEqual([])
    }
    finally {
      cleanup(root)
    }
  })

  it('fails a path into an app folder that is gone altogether', () => {
    const root = fixture({
      'server/.keep': '',
      '.claude/skills/api/SKILL.md': 'Limits live in `shared/note.ts`.',
    })
    try {
      expect(unresolvedClaims(root, ['.claude/skills/api/SKILL.md'])).toEqual([
        '.claude/skills/api/SKILL.md:1: shared/note.ts',
      ])
    }
    finally {
      cleanup(root)
    }
  })

  it('checks only the links of a framework reference', () => {
    const root = fixture({
      'server/.keep': '',
      '.claude/skills/nuxt/SKILL.md': 'Upstream names `server/api/hello.ts`, and [a reference](references/gone.md).',
    })
    try {
      expect(unresolvedClaims(root, ['.claude/skills/nuxt/SKILL.md'])).toEqual([
        '.claude/skills/nuxt/SKILL.md:1: references/gone.md',
      ])
    }
    finally {
      cleanup(root)
    }
  })
})
