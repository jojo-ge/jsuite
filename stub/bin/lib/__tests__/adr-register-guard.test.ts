import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertAdrRegisterIntact,
  collectAdrReferences,
  findBrokenAdrPaths,
  findCitationsInSource,
  findDanglingCitations,
  findDuplicateAdrNumbers,
  findPathReferencesInSource,
  indexAdrFiles,
  listAdrFileNames,
  selectCitationSites,
} from '../adr-register-guard.js'
import { listTrackedFiles } from '../tracked-files.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

// The fixtures below cite numbers no ADR will ever carry, so this file is the
// one place in the repo where a dangling `ADR-NNNN` is deliberate. The guard
// skips this file (SELF_REFERENTIAL_FILES): the assertion at the bottom of it
// would otherwise fail on its own fixtures.
const UNCLAIMED = 'ADR-9998'
const ALSO_UNCLAIMED = 'ADR-9999'

describe('indexAdrFiles', () => {
  it('groups conforming filenames by their number', () => {
    const index = indexAdrFiles(['0001-first.md', '0002-second.md'])
    expect(index.get('0001')).toEqual(['0001-first.md'])
    expect(index.get('0002')).toEqual(['0002-second.md'])
  })

  it('collects both files when a number is claimed twice', () => {
    const index = indexAdrFiles(['0012-note-titles-are-unique.md', '0012-notes-are-soft-deleted.md'])
    expect(index.get('0012')).toEqual(['0012-note-titles-are-unique.md', '0012-notes-are-soft-deleted.md'])
  })

  it('ignores names that are not `NNNN-slug.md`', () => {
    const index = indexAdrFiles(['README.md', 'ADR-FORMAT.md', '12-too-short.md', '0001-fine.md', 'notes.txt'])
    expect([...index.keys()]).toEqual(['0001'])
  })
})

describe('findDuplicateAdrNumbers', () => {
  it('passes a register where every number is claimed once', () => {
    expect(findDuplicateAdrNumbers(indexAdrFiles(['0001-a.md', '0002-b.md', 'README.md']))).toBeNull()
  })

  it('fails when two files share a number, naming both', () => {
    const reason = findDuplicateAdrNumbers(indexAdrFiles(['0012-titles.md', '0012-deletes.md']))
    expect(reason).toContain('0012')
    expect(reason).toContain('0012-titles.md')
    expect(reason).toContain('0012-deletes.md')
  })

  it('reports every collided number, not just the first', () => {
    const reason = findDuplicateAdrNumbers(indexAdrFiles(['0003-a.md', '0003-b.md', '0004-c.md', '0004-d.md']))
    expect(reason).toContain('0003')
    expect(reason).toContain('0004')
  })
})

describe('findCitationsInSource', () => {
  it('finds a citation and reports its 1-based line', () => {
    const source = 'first line\nsee ADR-0004 for why\n'
    expect(findCitationsInSource(source, 'app/x.ts')).toEqual([
      { number: '0004', file: 'app/x.ts', line: 2 },
    ])
  })

  it('finds every citation on a line', () => {
    const numbers = findCitationsInSource('ADR-0001 and its sibling ADR-0015', 'a.md').map(c => c.number)
    expect(numbers).toEqual(['0001', '0015'])
  })

  it('zero-pads short forms so `ADR-9` is checked against 0009', () => {
    expect(findCitationsInSource('ADR-9', 'a.md')[0]?.number).toBe('0009')
  })

  it('ignores `ADR` without a number', () => {
    expect(findCitationsInSource('the ADR register, an ADR file', 'a.md')).toEqual([])
  })
})

describe('findDanglingCitations', () => {
  const index = indexAdrFiles(['0001-a.md', '0002-b.md'])

  it('passes when every cited number has a file', () => {
    const citations = findCitationsInSource('ADR-0001 and ADR-0002', 'server/x.ts')
    expect(findDanglingCitations(citations, index)).toBeNull()
  })

  it('fails a citation with no file behind it, naming the site', () => {
    const citations = findCitationsInSource(`cited ${UNCLAIMED}`, 'server/x.ts')
    const reason = findDanglingCitations(citations, index)
    expect(reason).toContain('9998')
    expect(reason).toContain('server/x.ts:1')
  })

  it('reports each dangling number once, with every site that cites it', () => {
    const reason = findDanglingCitations(
      [
        ...findCitationsInSource(UNCLAIMED, 'a.ts'),
        ...findCitationsInSource(UNCLAIMED, 'b.ts'),
      ],
      index,
    ) ?? ''
    expect(reason).toContain('a.ts:1')
    expect(reason).toContain('b.ts:1')
    expect(reason.match(/9998/g)).toHaveLength(1)
  })
})

describe('findPathReferencesInSource', () => {
  it('finds a repo-rooted path and reports its 1-based line', () => {
    const source = 'first line\n// See docs/adr/0005-the-handler-context-supplies-the-database-and-the-time.md.\n'
    expect(findPathReferencesInSource(source, 'server/utils/defineApiHandler.ts')).toEqual([
      { target: 'docs/adr/0005-the-handler-context-supplies-the-database-and-the-time.md', file: 'server/utils/defineApiHandler.ts', line: 2 },
    ])
  })

  it('matches the tail of a link written relative to a nested directory', () => {
    const source = '[ADR-0002](../../../docs/adr/0002-mutations-own-their-cache-invalidation.md)'
    expect(findPathReferencesInSource(source, '.claude/skills/nuxt-pagination/SKILL.md')[0]?.target)
      .toBe('docs/adr/0002-mutations-own-their-cache-invalidation.md')
  })

  it('reads a link whose text is the path as one path, not as the `](` between two', () => {
    const source = '- Register: [docs/adr/README.md](docs/adr/README.md)\n'
    expect(findPathReferencesInSource(source, 'CLAUDE.md').map(r => r.target))
      .toEqual(['docs/adr/README.md', 'docs/adr/README.md'])
  })

  it('stops a path at the backtick that wraps it', () => {
    expect(findPathReferencesInSource('see `docs/adr/README.md` for the rule', 'CLAUDE.md')[0]?.target)
      .toBe('docs/adr/README.md')
  })

  it('ignores the naming rule written as a pattern rather than a path', () => {
    expect(findPathReferencesInSource('two `docs/adr/NNNN-*.md` files sharing a number', 'docs/adr/README.md')).toEqual([])
  })

  it('resolves a bare relative link inside docs/adr against that directory', () => {
    const source = '| [0015](0015-app-code-calls-the-api-through-apifetch.md) | apiFetch |'
    expect(findPathReferencesInSource(source, 'docs/adr/README.md')[0]?.target)
      .toBe('docs/adr/0015-app-code-calls-the-api-through-apifetch.md')
  })

  it('resolves a climbing relative link inside docs/adr against that directory', () => {
    const source = 'the seam in [server/utils/clock.ts](../../server/utils/clock.ts) owns it'
    expect(findPathReferencesInSource(source, 'docs/adr/0011-now.md')[0]?.target)
      .toBe('server/utils/clock.ts')
  })

  it('drops the fragment from a relative link inside docs/adr', () => {
    expect(findPathReferencesInSource('[why](0012-wire.md#consequences)', 'docs/adr/README.md')[0]?.target)
      .toBe('docs/adr/0012-wire.md')
  })

  it('ignores anchors and URLs inside docs/adr', () => {
    const source = '[section](#taking-a-number) and [issue](https://example.test/x.md)'
    expect(findPathReferencesInSource(source, 'docs/adr/README.md')).toEqual([])
  })

  it('counts a repo-rooted path inside docs/adr once, from the root', () => {
    const source = '[0001](docs/adr/0001-mutation-composables-share-one-factory.md)'
    expect(findPathReferencesInSource(source, 'docs/adr/README.md').map(r => r.target))
      .toEqual(['docs/adr/0001-mutation-composables-share-one-factory.md'])
  })

  it('ignores relative links outside docs/adr, which are not this register', () => {
    expect(findPathReferencesInSource('[the brief](./note-search.md)', 'docs/notes/plan.md')).toEqual([])
  })
})

describe('findBrokenAdrPaths', () => {
  const index = indexAdrFiles(['0012-response-types-describe-json.md', '0013-zod-schemas-are-the-input-rules.md'])
  const present = new Set([
    'docs/adr/0012-response-types-describe-json.md',
    'docs/adr/0013-zod-schemas-are-the-input-rules.md',
  ])
  const exists = (target: string) => present.has(target)
  const reference = (target: string, file: string) => ({ target, file, line: 1 })

  it('passes when every linked path is on disk', () => {
    expect(findBrokenAdrPaths([reference('docs/adr/0012-response-types-describe-json.md', 'a.md')], index, exists)).toBeNull()
  })

  it('fails a path that is not on disk, naming the site', () => {
    const reason = findBrokenAdrPaths([reference('docs/adr/0042-never-written.md', 'server/x.ts')], index, exists) ?? ''
    expect(reason).toContain('docs/adr/0042-never-written.md')
    expect(reason).toContain('server/x.ts:1')
  })

  it('names the file the number carries now when only the slug went stale', () => {
    const reason = findBrokenAdrPaths([reference('docs/adr/0012-old-slug.md', 'README.md')], index, exists) ?? ''
    expect(reason).toContain('0012 is now 0012-response-types-describe-json.md')
  })

  it('reports each broken path once, with every site that links it', () => {
    const reason = findBrokenAdrPaths(
      [reference('docs/adr/0042-gone.md', 'a.md'), reference('docs/adr/0042-gone.md', 'b.md')],
      index,
      exists,
    ) ?? ''
    expect(reason).toContain('a.md:1')
    expect(reason).toContain('b.md:1')
    expect(reason.match(/0042-gone\.md/g)).toHaveLength(1)
  })

  it('reports every broken path, not just the first', () => {
    const reason = findBrokenAdrPaths(
      [reference('docs/adr/0042-gone.md', 'a.md'), reference('docs/adr/0043-also-gone.md', 'b.md')],
      index,
      exists,
    ) ?? ''
    expect(reason).toContain('0042-gone.md')
    expect(reason).toContain('0043-also-gone.md')
  })
})

describe('selectCitationSites', () => {
  it('keeps prose and code by extension', () => {
    expect(selectCitationSites(['server/x.ts', 'docs/a.md', 'app/y.vue', 'app.config.json', 'Caddyfile', 'public/logo.svg']))
      .toEqual(['server/x.ts', 'docs/a.md', 'app/y.vue', 'app.config.json'])
  })

  it('skips lockfiles, which are tracked text that cites nothing', () => {
    expect(selectCitationSites(['pnpm-lock.yaml', 'package.json'])).toEqual(['package.json'])
  })

  it('skips the two specs whose fixtures cite on purpose', () => {
    expect(selectCitationSites(['bin/lib/__tests__/adr-register-guard.test.ts', 'bin/lib/__tests__/doc-corpus-guard.test.ts', 'bin/lib/__tests__/other.test.ts']))
      .toEqual(['bin/lib/__tests__/other.test.ts'])
  })
})

describe('listAdrFileNames', () => {
  it('returns the tracked entries directly under docs/adr', () => {
    expect(listAdrFileNames(['docs/adr/README.md', 'docs/adr/0001-first.md', 'server/x.ts', 'docs/notes.md']))
      .toEqual(['0001-first.md', 'README.md'])
  })

  it('leaves deeper paths out — they are not entries in the register', () => {
    expect(listAdrFileNames(['docs/adr/0001-first.md', 'docs/adr/drafts/0002-not-yet.md'])).toEqual(['0001-first.md'])
  })

  it('treats a register with nothing tracked as empty', () => {
    expect(listAdrFileNames(['server/x.ts'])).toEqual([])
  })
})

describe('the filesystem edges', () => {
  let root: string
  let tracked: string[]
  // Writes the file and leaves it out of the list — on disk, not yet added.
  const writeUntracked = (relative: string, body: string) => {
    const target = path.join(root, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, body)
  }
  // Writes the file and tracks it — the shape of a file that is committed.
  const write = (relative: string, body: string) => {
    writeUntracked(relative, body)
    if (!tracked.includes(relative))
      tracked.push(relative)
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-guard-'))
    tracked = []
    write('docs/adr/0001-first.md', '# First\n')
    write('docs/adr/README.md', '# Register\n')
  })
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('collectAdrReferences reads source and docs, reporting repo-relative paths', () => {
    write('server/services/note.service.ts', '// see ADR-0001\n')
    write('docs/notes/plan.md', 'per ADR-0001\n')
    const sites = collectAdrReferences(root, tracked).citations.map(c => c.file).sort()
    expect(sites).toEqual(['docs/notes/plan.md', 'server/services/note.service.ts'])
  })

  it('collectAdrReferences reads only what is tracked, never what else is on disk', () => {
    writeUntracked('.output/server/notes.md', `// ${UNCLAIMED}\n`)
    writeUntracked('server/wip.ts', `// ${UNCLAIMED}\n`)
    expect(collectAdrReferences(root, tracked).citations).toEqual([])
  })

  it('collectAdrReferences skips lockfiles and non-text extensions', () => {
    write('pnpm-lock.yaml', `# ${UNCLAIMED}\n`)
    write('public/logo.svg', `<!-- ${UNCLAIMED} -->\n`)
    expect(collectAdrReferences(root, tracked).citations).toEqual([])
  })

  it('assertAdrRegisterIntact passes a register with no collision and no dangling citation', () => {
    write('server/x.ts', '// ADR-0001\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).not.toThrow()
  })

  it('assertAdrRegisterIntact throws when two files share a number', () => {
    write('docs/adr/0001-second-claimant.md', '# Also first\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).toThrow(/0001/)
  })

  it('assertAdrRegisterIntact throws when a citation has no file behind it', () => {
    write('server/x.ts', `// ${ALSO_UNCLAIMED}\n`)
    expect(() => assertAdrRegisterIntact(root, tracked)).toThrow(/9999/)
  })

  it('assertAdrRegisterIntact throws when the cited file is on disk but not tracked', () => {
    writeUntracked('docs/adr/0002-not-added-yet.md', '# Second\n')
    write('server/x.ts', '// ADR-0002\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).toThrow(/git add/)
  })

  it('assertAdrRegisterIntact throws when the register is empty but code still cites it', () => {
    fs.rmSync(path.join(root, 'docs/adr'), { recursive: true })
    tracked = tracked.filter(file => !file.startsWith('docs/adr/'))
    write('server/x.ts', '// ADR-0001\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).toThrow(/0001/)
  })

  it('collectAdrReferences resolves paths from the file that links them', () => {
    write('server/x.ts', '// see docs/adr/0001-first.md\n')
    write('docs/adr/README.md', '# Register\n\n| [0001](0001-first.md) |\n')
    const targets = collectAdrReferences(root, tracked).paths.map(r => r.target).sort()
    expect(targets).toEqual(['docs/adr/0001-first.md', 'docs/adr/0001-first.md'])
  })

  it('assertAdrRegisterIntact throws when a linked slug no longer matches the file on that number', () => {
    write('server/x.ts', '// ADR-0001, see docs/adr/0001-old-slug.md\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).toThrow(/0001-old-slug\.md/)
  })

  it('assertAdrRegisterIntact throws when a relative link inside docs/adr points at nothing', () => {
    write('docs/adr/README.md', '# Register\n\n| [0001](0001-renamed-away.md) |\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).toThrow(/0001-renamed-away\.md/)
  })

  it('assertAdrRegisterIntact throws when a linked file is on disk but not tracked', () => {
    writeUntracked('docs/adr/0002-not-added-yet.md', '# Second\n')
    write('server/x.ts', '// see docs/adr/0002-not-added-yet.md\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).toThrow(/does not track/)
  })

  it('assertAdrRegisterIntact passes when both link forms resolve', () => {
    write('server/x.ts', '// ADR-0001, see docs/adr/0001-first.md\n')
    write('docs/adr/README.md', '# Register\n\n| [0001](0001-first.md) |\n')
    expect(() => assertAdrRegisterIntact(root, tracked)).not.toThrow()
  })
})

describe('this repository', () => {
  // The list is git's. On the host and in the main checkout's container git
  // answers; in a sandbox's container the worktree's `.git` is a pointer into
  // a checkout that is not mounted, so it cannot, and the case is skipped
  // there. `check`, on the host, judges every checkout the same way.
  const gitCanAnswer = (() => {
    try {
      execFileSync('git', ['rev-parse', '--git-dir'], { cwd: repoRoot, stdio: 'ignore' })
      return true
    }
    catch {
      return false
    }
  })()

  it.skipIf(!gitCanAnswer)('keeps one decision per number, and every cited number and linked path resolves', () => {
    expect(() => assertAdrRegisterIntact(repoRoot, listTrackedFiles(repoRoot))).not.toThrow()
  })
})
