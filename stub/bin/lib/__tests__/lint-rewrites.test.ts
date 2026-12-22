import type { Git } from '../changed-files.js'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lintRewriteMessage, parseStatusPaths, rewrittenFiles, runLintStep, snapshotDirtyFiles } from '../lint-rewrites.js'

const STATUS = 'status --porcelain=v1 -z --untracked-files=all'

function walk(dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path, root) : [relative(root, path)]
  })
}

/**
 * A git that answers `status` for `root` against a committed `head`: a file
 * whose content differs is ` M`, one head lacks is `??`, one gone from disk is
 * ` D`. Enough of git for the lint step, with no repository: the unit suite
 * runs in a sandbox container where git has none.
 */
function fakeGit(root: string, head: Record<string, string>): Git {
  return (args) => {
    if (args.join(' ') !== STATUS)
      return { status: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` }
    const entries: string[] = []
    for (const path of walk(root).sort()) {
      const content = readFileSync(join(root, path), 'utf8')
      if (!(path in head))
        entries.push(`?? ${path}`)
      else if (head[path] !== content)
        entries.push(` M ${path}`)
    }
    for (const path of Object.keys(head)) {
      if (!existsSync(join(root, path)))
        entries.push(` D ${path}`)
    }
    return { status: 0, stdout: entries.map(e => `${e}\0`).join(''), stderr: '' }
  }
}

describe('parseStatusPaths', () => {
  it('reads modified, staged, deleted and untracked entries', () => {
    expect(parseStatusPaths(' M a.ts\0M  b.ts\0MM c.ts\0 D d.ts\0?? e/f.ts\0')).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e/f.ts'])
  })

  it('keeps the destination of a rename or copy and skips its source', () => {
    expect(parseStatusPaths('R  new.ts\0old.ts\0C  copy.ts\0orig.ts\0 M z.ts\0')).toEqual(['new.ts', 'copy.ts', 'z.ts'])
  })

  // `mv a b && git add -N b` puts the rename in the worktree column.
  it('skips the source of a rename in the worktree column', () => {
    expect(parseStatusPaths(' R new.ts\0old.ts\0 M z.ts\0')).toEqual(['new.ts', 'z.ts'])
  })

  it('skips the source of a staged rename modified again in the worktree', () => {
    expect(parseStatusPaths('RM new.ts\0old.ts\0 M z.ts\0')).toEqual(['new.ts', 'z.ts'])
  })

  it('skips the source of a copy in the worktree column', () => {
    expect(parseStatusPaths(' C copy.ts\0orig.ts\0 M z.ts\0')).toEqual(['copy.ts', 'z.ts'])
  })

  it('keeps a path with spaces whole', () => {
    expect(parseStatusPaths(' M a b/c d.ts\0')).toEqual(['a b/c d.ts'])
  })

  it('reads a clean tree as no paths', () => {
    expect(parseStatusPaths('')).toEqual([])
  })

  it('refuses an entry it cannot read', () => {
    expect(() => parseStatusPaths('Mx\0')).toThrow(/cannot read the entry/)
  })
})

describe('rewrittenFiles', () => {
  it('is empty for two equal snapshots', () => {
    const tree = new Map([['a.ts', 'h1'], ['gone.ts', null]])
    expect(rewrittenFiles(tree, new Map(tree))).toEqual([])
  })

  it('names a path that changed, appeared or left the list, sorted', () => {
    const before = new Map<string, string | null>([['b.ts', 'h1'], ['c.ts', 'h2'], ['keep.ts', 'h3']])
    const after = new Map<string, string | null>([['b.ts', 'h9'], ['a.ts', 'h4'], ['keep.ts', 'h3']])
    expect(rewrittenFiles(before, after)).toEqual(['a.ts', 'b.ts', 'c.ts'])
  })
})

describe('lintRewriteMessage', () => {
  it('names every rewritten file and says what to do', () => {
    const message = lintRewriteMessage(['pnpm-workspace.yaml', '.gitleaks.toml'])
    expect(message).toMatch(/^eslint --fix rewrote 2 files during the check:/)
    expect(message).toContain('    pnpm-workspace.yaml\n')
    expect(message).toContain('    .gitleaks.toml\n')
    expect(message).toMatch(/run bin\/check again/)
  })

  it('reads one file as one', () => {
    expect(lintRewriteMessage(['a.ts'])).toMatch(/^eslint --fix rewrote a file during/)
  })
})

describe('the lint step of bin/check', () => {
  let root: string
  let git: Git
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const head = { 'pnpm-workspace.yaml': 'packages: []\n', 'app/a.ts': 'export const a = 1\n', 'app/b.ts': 'export const b = 1\n' }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lint-rewrites-'))
    for (const [path, content] of Object.entries(head))
      write(path, content)
    git = fakeGit(root, head)
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const step = (lint: () => number) => runLintStep(() => snapshotDirtyFiles(root, git), lint)

  it('passes when eslint leaves the tree alone, the session\'s own edits included', () => {
    write('app/a.ts', 'export const a = 2\n')
    write('app/new.ts', 'export const n = 1\n')
    expect(step(() => 0)).toEqual({ status: 0, rewritten: [] })
  })

  it('fails and names a clean tracked file eslint rewrote', () => {
    const result = step(() => {
      write('pnpm-workspace.yaml', 'packages: []\ntrustPolicy: no-downgrade\n')
      return 0
    })
    expect(result).toEqual({ status: 1, rewritten: ['pnpm-workspace.yaml'] })
  })

  it('fails and names a file the session had edited when eslint rewrites it again', () => {
    write('app/a.ts', 'export const a = 2;\n')
    write('app/new.ts', 'export const n = 1;\n')
    const result = step(() => {
      write('app/a.ts', 'export const a = 2\n')
      write('app/new.ts', 'export const n = 1\n')
      return 0
    })
    expect(result).toEqual({ status: 1, rewritten: ['app/a.ts', 'app/new.ts'] })
  })

  it('names a file eslint put back to its committed content', () => {
    write('app/b.ts', 'export const b = 1;\n')
    const result = step(() => {
      write('app/b.ts', head['app/b.ts'])
      return 0
    })
    expect(result).toEqual({ status: 1, rewritten: ['app/b.ts'] })
  })

  it('keeps eslint\'s own exit code and still names its rewrites', () => {
    const result = step(() => {
      write('app/b.ts', 'export const b = 2\n')
      return 2
    })
    expect(result).toEqual({ status: 2, rewritten: ['app/b.ts'] })
  })

  it('keeps eslint\'s exit code when it rewrote nothing', () => {
    expect(step(() => 1)).toEqual({ status: 1, rewritten: [] })
  })

  it('fingerprints a deleted file as no file', () => {
    rmSync(join(root, 'app/b.ts'))
    expect(snapshotDirtyFiles(root, git)).toEqual(new Map([['app/b.ts', null]]))
  })

  it('fingerprints the destination of a worktree-column rename and leaves its source out', () => {
    rmSync(join(root, 'app/b.ts'))
    write('app/c.ts', head['app/b.ts'])
    const renamed: Git = () => ({ status: 0, stdout: ' R app/c.ts\0app/b.ts\0', stderr: '' })
    expect([...snapshotDirtyFiles(root, renamed).keys()]).toEqual(['app/c.ts'])
  })

  it('throws when git fails', () => {
    const broken: Git = () => ({ status: 128, stdout: '', stderr: 'fatal: not a git repository\n' })
    expect(() => snapshotDirtyFiles(root, broken)).toThrow(/failed: fatal: not a git repository/)
  })
})
