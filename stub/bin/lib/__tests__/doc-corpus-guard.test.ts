import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertDocCorpusIntact,
  collectDocReferences,
  ENTRY_POINT_DOCS,
  findDocMentionsInDoc,
  findLinksInDoc,
  findUnreachableDocs,
  findUnresolvedLinks,
  indexTrackedPaths,
  isDocEntryPoint,
  listDocs,
  listTopLevelDirectories,
  resolveDocTarget,
  selectRootAnchoredMentions,
} from '../doc-corpus-guard.js'
import { listTrackedFiles } from '../tracked-files.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

const reference = (target: string, file = 'CLAUDE.md', line = 1) => ({ target, file, line })

describe('listDocs', () => {
  it('keeps tracked markdown and drops everything else', () => {
    expect(listDocs(['CLAUDE.md', 'server/x.ts', 'docs/adr/README.md'])).toEqual(['CLAUDE.md', 'docs/adr/README.md'])
  })

  it('keeps the markdown of every folder: no directory is exempt yet', () => {
    expect(listDocs(['layers/ui/README.md', 'test/README.md', 'README.md'])).toEqual(['README.md', 'layers/ui/README.md', 'test/README.md'])
  })
})

describe('indexTrackedPaths', () => {
  it('indexes every tracked file', () => {
    expect(indexTrackedPaths(['server/utils/errors.ts']).has('server/utils/errors.ts')).toBe(true)
  })

  it('indexes the directories above them, so a link to a folder resolves', () => {
    const paths = indexTrackedPaths(['test/server/factories/note.factory.ts'])
    expect(paths.has('test/server/factories')).toBe(true)
    expect(paths.has('test/server')).toBe(true)
    expect(paths.has('test')).toBe(true)
  })

  it('does not index the repo root itself', () => {
    expect(indexTrackedPaths(['README.md']).has('.')).toBe(false)
  })
})

describe('resolveDocTarget', () => {
  it('reads a sibling link relative to the doc that wrote it', () => {
    expect(resolveDocTarget('docs/adr/README.md', '0001-first.md')).toContain('docs/adr/0001-first.md')
  })

  it('also reads the target from the repo root, which is how docs cite code', () => {
    expect(resolveDocTarget('.claude/skills/nuxt-api-endpoint/SKILL.md', 'server/utils/errors.ts'))
      .toContain('server/utils/errors.ts')
  })

  it('resolves a `../` climb', () => {
    expect(resolveDocTarget('docs/adr/README.md', '../guide.md')).toContain('docs/guide.md')
  })

  it('drops a `#fragment` before resolving', () => {
    expect(resolveDocTarget('docs/adr/README.md', '0012-wire.md#consequences'))
      .toContain('docs/adr/0012-wire.md')
  })

  it('drops a trailing slash, so a directory link resolves like the directory', () => {
    expect(resolveDocTarget('CLAUDE.md', 'test/server/factories/')).toEqual(['test/server/factories'])
  })

  it('returns one candidate when both spellings agree', () => {
    expect(resolveDocTarget('CLAUDE.md', 'server/x.ts')).toEqual(['server/x.ts'])
  })

  it('returns nothing for a bare fragment', () => {
    expect(resolveDocTarget('CLAUDE.md', '#section')).toEqual([])
  })
})

describe('findLinksInDoc', () => {
  it('finds a link and reports its 1-based line', () => {
    expect(findLinksInDoc('intro\nsee [the spec](docs/adr/README.md)\n', 'CLAUDE.md')).toEqual([
      { target: 'docs/adr/README.md', file: 'CLAUDE.md', line: 2 },
    ])
  })

  it('finds every link on a line', () => {
    const targets = findLinksInDoc('[a](a.md) and [b](b.md)', 'x.md').map(l => l.target)
    expect(targets).toEqual(['a.md', 'b.md'])
  })

  it('finds an image, which promises a file the same way a link does', () => {
    expect(findLinksInDoc('![shot](docs/shot.png)', 'x.md').map(l => l.target)).toEqual(['docs/shot.png'])
  })

  it('ignores links that leave the repository', () => {
    expect(findLinksInDoc('[nuxt](https://nuxt.com/docs) [mail](mailto:a@b.c)', 'x.md')).toEqual([])
  })

  it('ignores an on-page anchor', () => {
    expect(findLinksInDoc('[below](#consequences)', 'x.md')).toEqual([])
  })

  it('ignores a path written as a shape rather than as a file', () => {
    expect(findLinksInDoc('[naming](docs/adr/NNNN-*.md) [domain](server/services/<domain>.service.ts)', 'x.md')).toEqual([])
  })
})

describe('findDocMentionsInDoc', () => {
  it('finds a doc named in backticks, which is how a table points at a reference', () => {
    expect(findDocMentionsInDoc('| Template | `references/brief-template.md` |', 'SKILL.md').map(m => m.target))
      .toEqual(['references/brief-template.md'])
  })

  it('finds a doc named inside a link, so a link counts as a mention too', () => {
    expect(findDocMentionsInDoc('[the register](docs/adr/README.md)', 'CLAUDE.md').map(m => m.target))
      .toEqual(['docs/adr/README.md'])
  })

  it('ignores a path written as a shape', () => {
    expect(findDocMentionsInDoc('every `docs/briefs/note-*.md` brief', 'x.md')).toEqual([])
  })

  it('reports the 1-based line', () => {
    expect(findDocMentionsInDoc('one\ntwo\nsee CONTEXT.md\n', 'x.md')[0]?.line).toBe(3)
  })
})

describe('listTopLevelDirectories', () => {
  it('names the directories a repo-rooted path can start at', () => {
    expect([...listTopLevelDirectories(['docs/adr/README.md', 'server/x.ts'])].sort()).toEqual(['docs', 'server'])
  })

  it('leaves out a file that sits at the root', () => {
    expect(listTopLevelDirectories(['README.md']).has('README.md')).toBe(false)
  })

  it('leaves out a directory git tracks nothing in, so gitignored scratch is no anchor', () => {
    expect(listTopLevelDirectories(['docs/adr/README.md']).has('.scratch')).toBe(false)
  })
})

describe('selectRootAnchoredMentions', () => {
  const topLevel = listTopLevelDirectories(['docs/adr/README.md', '.claude/skills/thing/SKILL.md'])

  it('keeps a path anchored on a directory that exists at the root', () => {
    expect(selectRootAnchoredMentions([reference('docs/scratch/design.md')], topLevel))
      .toHaveLength(1)
  })

  it('drops a bare name, which claims nothing about where it sits', () => {
    expect(selectRootAnchoredMentions([reference('CONTEXT.md'), reference('SKILL.md')], topLevel)).toEqual([])
  })

  it('drops a relative path a doc writes about another folder', () => {
    const mention = reference('references/auto-review-dispatch.md', '.claude/skills/thing-review/SKILL.md')
    expect(selectRootAnchoredMentions([mention], topLevel)).toEqual([])
  })

  it('keeps the prose of every skill: no tree is ungoverned yet', () => {
    const mention = reference('.claude/skills/thing/references/gone.md', '.claude/skills/thing/SKILL.md')
    expect(selectRootAnchoredMentions([mention], topLevel)).toHaveLength(1)
  })
})

describe('isDocEntryPoint', () => {
  it('exempts the front doors that are loaded by name', () => {
    for (const doc of ['README.md', 'CLAUDE.md', 'CONTEXT.md'])
      expect(isDocEntryPoint(doc)).toBe(true)
  })

  it('lists those three and nothing else: no brand, design or product guide is a front door', () => {
    expect([...ENTRY_POINT_DOCS].sort()).toEqual(['CLAUDE.md', 'CONTEXT.md', 'README.md'])
    for (const doc of ['BRAND.md', 'DESIGN.md', 'PRODUCT.md'])
      expect(isDocEntryPoint(doc)).toBe(false)
  })

  it('exempts a skill front page, which the harness finds by walking the folder', () => {
    expect(isDocEntryPoint('.claude/skills/nuxt-api-endpoint/SKILL.md')).toBe(true)
  })

  it('does not exempt a skill reference, which is reached from its SKILL.md or not at all', () => {
    expect(isDocEntryPoint('.claude/skills/nuxt/references/core-routing.md')).toBe(false)
  })

  it('does not exempt a nested README', () => {
    expect(isDocEntryPoint('docs/adr/README.md')).toBe(false)
  })
})

describe('findUnresolvedLinks', () => {
  const tracked = indexTrackedPaths(['docs/adr/README.md', 'server/utils/errors.ts', 'test/server/factories/note.factory.ts'])

  it('passes when every link lands on something git tracks', () => {
    expect(findUnresolvedLinks([reference('docs/adr/README.md'), reference('server/utils/errors.ts')], tracked)).toBeNull()
  })

  it('passes a link to a tracked directory', () => {
    expect(findUnresolvedLinks([reference('test/server/factories/')], tracked)).toBeNull()
  })

  it('fails a link into a path git does not track, naming the site', () => {
    const reason = findUnresolvedLinks([reference('docs/scratch/design.md', 'README.md', 47)], tracked) ?? ''
    expect(reason).toContain('docs/scratch/design.md')
    expect(reason).toContain('README.md:47')
  })

  it('fails a link into a directory that never existed', () => {
    expect(findUnresolvedLinks([reference('.cursor/skills/nuxt-api-endpoint/SKILL.md')], tracked))
      .toContain('.cursor/skills/nuxt-api-endpoint/SKILL.md')
  })

  it('reports each broken target once, with every site that links it', () => {
    const reason = findUnresolvedLinks(
      [reference('docs/gone.md', 'a.md'), reference('docs/gone.md', 'b.md')],
      tracked,
    ) ?? ''
    expect(reason).toContain('a.md:1')
    expect(reason).toContain('b.md:1')
    expect(reason.match(/docs\/gone\.md/g)).toHaveLength(1)
  })

  it('names a site once even when a link and its own text both point at it', () => {
    const reason = findUnresolvedLinks(
      [reference('docs/gone.md', 'CLAUDE.md', 9), reference('docs/gone.md', 'CLAUDE.md', 9)],
      tracked,
    ) ?? ''
    expect(reason.match(/CLAUDE\.md:9/g)).toHaveLength(1)
  })

  it('reports every broken target, not just the first', () => {
    const reason = findUnresolvedLinks([reference('docs/gone.md'), reference('docs/also-gone.md')], tracked) ?? ''
    expect(reason).toContain('docs/gone.md')
    expect(reason).toContain('docs/also-gone.md')
  })
})

describe('findUnreachableDocs', () => {
  it('passes a corpus of nothing but entry points', () => {
    expect(findUnreachableDocs(['README.md', 'CLAUDE.md'], [])).toBeNull()
  })

  it('passes a doc an entry point links', () => {
    expect(findUnreachableDocs(['CLAUDE.md', 'docs/adr/README.md'], [reference('docs/adr/README.md')])).toBeNull()
  })

  it('passes a doc an entry point merely mentions by path', () => {
    const mentions = findDocMentionsInDoc('| Register | `docs/adr/README.md` |', 'CLAUDE.md')
    expect(findUnreachableDocs(['CLAUDE.md', 'docs/adr/README.md'], mentions)).toBeNull()
  })

  it('follows the trail more than one hop', () => {
    expect(findUnreachableDocs(
      ['CLAUDE.md', 'docs/adr/README.md', 'docs/adr/0001-first.md'],
      [reference('docs/adr/README.md'), reference('0001-first.md', 'docs/adr/README.md')],
    )).toBeNull()
  })

  it('fails a doc nothing points at, naming it', () => {
    expect(findUnreachableDocs(['CLAUDE.md', 'docs/orphan.md'], []))
      .toContain('docs/orphan.md')
  })

  it('fails a retired corner that only cross-links itself', () => {
    const reason = findUnreachableDocs(
      ['CLAUDE.md', 'docs/briefs/backlog.md', 'docs/briefs/decisions.md'],
      [
        reference('decisions.md', 'docs/briefs/backlog.md'),
        reference('backlog.md', 'docs/briefs/decisions.md'),
      ],
    ) ?? ''
    expect(reason).toContain('docs/briefs/backlog.md')
    expect(reason).toContain('docs/briefs/decisions.md')
  })

  it('does not let a doc reach itself', () => {
    expect(findUnreachableDocs(['docs/orphan.md'], [reference('docs/orphan.md', 'docs/orphan.md')]))
      .toContain('docs/orphan.md')
  })

  it('ignores a mention of something outside the corpus', () => {
    expect(findUnreachableDocs(['CLAUDE.md'], [reference('node_modules/nuxt/README.md')])).toBeNull()
  })
})

describe('the filesystem edge', () => {
  let root: string
  const write = (relative: string, body: string) => {
    const target = path.join(root, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, body)
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-corpus-'))
    write('CLAUDE.md', '# Guide\n')
  })
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('collectDocReferences reads each doc once and reports both kinds of reference', () => {
    write('CLAUDE.md', 'see [the register](docs/adr/README.md)\n')
    write('docs/adr/README.md', '# Register\n')
    const references = collectDocReferences(root, ['CLAUDE.md', 'docs/adr/README.md'])
    expect(references.links.map(l => l.target)).toEqual(['docs/adr/README.md'])
    expect(references.mentions.map(m => m.target)).toEqual(['docs/adr/README.md'])
  })

  it('collectDocReferences reads only the docs it was given', () => {
    write('docs/adr/README.md', 'see [nothing](docs/gone.md)\n')
    expect(collectDocReferences(root, ['CLAUDE.md']).links).toEqual([])
  })

  it('assertDocCorpusIntact passes a corpus where every link resolves and every doc is reached', () => {
    write('CLAUDE.md', 'see [the register](docs/adr/README.md)\n')
    write('docs/adr/README.md', '# Register\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md', 'docs/adr/README.md'])).not.toThrow()
  })

  it('assertDocCorpusIntact throws when a link points at a file nothing tracks', () => {
    write('CLAUDE.md', 'see [the register](docs/adr/README.md)\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md'])).toThrow(/docs\/adr\/README\.md/)
  })

  it('assertDocCorpusIntact throws for a link into a gitignored path, which is on disk but untracked', () => {
    write('CLAUDE.md', 'see [the plan](docs/scratch/plan.md)\n')
    write('docs/scratch/plan.md', '# Plan\n')
    expect(fs.existsSync(path.join(root, 'docs/scratch/plan.md'))).toBe(true)
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md'])).toThrow(/docs\/scratch\/plan\.md/)
  })

  it('assertDocCorpusIntact throws for a root-anchored path in prose, not only for a link', () => {
    write('CLAUDE.md', 'Format: `.claude/skills/grill-with-docs/ADR-FORMAT.md` — a title and 1-3 sentences.\n')
    write('.claude/skills/thing/SKILL.md', '# Thing\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md', '.claude/skills/thing/SKILL.md']))
      .toThrow(/grill-with-docs\/ADR-FORMAT\.md/)
  })

  it('assertDocCorpusIntact leaves a bare name in prose alone', () => {
    write('CLAUDE.md', 'read its `SKILL.md` first\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md'])).not.toThrow()
  })

  it('assertDocCorpusIntact throws when a tracked doc is reached from nothing', () => {
    write('docs/orphan.md', '# Orphan\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md', 'docs/orphan.md'])).toThrow(/docs\/orphan\.md/)
  })

  it('assertDocCorpusIntact lets a skill front page stand alone but not its references', () => {
    const skill = '.claude/skills/thing/SKILL.md'
    const detail = '.claude/skills/thing/references/detail.md'
    write(skill, '# Thing\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md', skill])).not.toThrow()

    write(detail, '# Detail\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md', skill, detail])).toThrow(/references\/detail\.md/)

    write(skill, 'read `references/detail.md` first\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md', skill, detail])).not.toThrow()
  })


  it('assertDocCorpusIntact reports the broken link before the stranded doc', () => {
    write('CLAUDE.md', 'see [nothing](docs/gone.md)\n')
    write('docs/orphan.md', '# Orphan\n')
    expect(() => assertDocCorpusIntact(root, ['CLAUDE.md', 'docs/orphan.md'])).toThrow(/docs\/gone\.md/)
  })
})

describe('this repository', () => {
  // The list is git's, as in the ADR register's spec: in a sandbox's
  // container git cannot answer, and the case is skipped there. `check`, on
  // the host, judges every checkout the same way.
  const gitCanAnswer = (() => {
    try {
      execFileSync('git', ['rev-parse', '--git-dir'], { cwd: repoRoot, stdio: 'ignore' })
      return true
    }
    catch {
      return false
    }
  })()

  it.skipIf(!gitCanAnswer)('names only tracked paths, and every doc is reached from a front door', () => {
    const tracked = listTrackedFiles(repoRoot)
    expect(listDocs(tracked)).toEqual(expect.arrayContaining(['CLAUDE.md', 'CONTEXT.md', 'GLOSSARY.md', 'docs/adr/README.md']))
    expect(() => assertDocCorpusIntact(repoRoot, tracked)).not.toThrow()
  })
})
