import type { ChangedFile, ChangeScan } from '../changed-files.js'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { filesFromScan, lintFixReport, lintTargets, parseLintFixArgs, pathsFromArgs } from '../lint-fix.js'

const ROOT = '/repo'

function scanOf(files: ChangedFile[]): ChangeScan {
  return { ok: true, branch: 'tick/x', tipOf: [], defaultBranch: 'master', baseRef: 'master', base: '0123456789abcdef', files }
}

describe('parseLintFixArgs', () => {
  it('takes bare words as paths', () => {
    expect(parseLintFixArgs(['a.ts', 'app/'])).toEqual({ ok: true, paths: ['a.ts', 'app/'] })
  })

  it('takes no arguments as the branch', () => {
    expect(parseLintFixArgs([])).toEqual({ ok: true, paths: [] })
  })

  it('reads --since in both spellings', () => {
    expect(parseLintFixArgs(['--since', 'proj/x'])).toEqual({ ok: true, paths: [], since: 'proj/x' })
    expect(parseLintFixArgs(['--since=proj/x'])).toEqual({ ok: true, paths: [], since: 'proj/x' })
  })

  it.each([[['--since']], [['--since', '--x']], [['--since=']]])('refuses --since without a ref: %j', (argv) => {
    expect(parseLintFixArgs(argv)).toMatchObject({ ok: false, error: expect.stringContaining('--since needs a ref') })
  })

  it('refuses --since with paths', () => {
    expect(parseLintFixArgs(['--since', 'x', 'a.ts'])).toMatchObject({ ok: false, error: expect.stringContaining('takes no paths') })
  })

  it('refuses an unknown option', () => {
    expect(parseLintFixArgs(['--all'])).toMatchObject({ ok: false, error: expect.stringContaining('unknown option --all') })
  })
})

describe('pathsFromArgs', () => {
  it('reads each path from the folder the command ran in, repo-relative', () => {
    const res = pathsFromArgs(['a.ts', '../b/c.vue'], `${ROOT}/app`, ROOT)
    expect(res).toEqual({ ok: true, files: ['app/a.ts', 'b/c.vue'], source: 'paths', note: '2 paths given' })
  })

  it('keeps an absolute path inside the repository', () => {
    const res = pathsFromArgs([`${ROOT}/server/x.ts`], ROOT, ROOT)
    expect(res).toMatchObject({ ok: true, files: ['server/x.ts'], note: '1 path given' })
  })

  it('names the repository root as "."', () => {
    expect(pathsFromArgs(['.'], ROOT, ROOT)).toMatchObject({ ok: true, files: ['.'] })
  })

  it('refuses a path outside the repository', () => {
    const res = pathsFromArgs(['ok.ts', '../elsewhere.ts'], ROOT, ROOT)
    expect(res).toEqual({ ok: false, error: `../elsewhere.ts is outside the repository at ${ROOT}` })
  })
})

describe('filesFromScan', () => {
  it('lints the new path of a rename, drops a deleted file, dedupes and sorts', () => {
    const present = new Set(['b.ts', 'a/new.vue'])
    const res = filesFromScan(scanOf(['b.ts', 'gone.ts', { from: 'a/old.vue', to: 'a/new.vue' }, 'b.ts']), f => present.has(f))
    expect(res).toEqual({
      ok: true,
      files: ['a/new.vue', 'b.ts'],
      source: 'branch',
      note: '2 changed files since master (merge base 01234567)',
    })
  })

  it('says "file" for one', () => {
    expect(filesFromScan(scanOf(['a.ts']), () => true)).toMatchObject({ note: '1 changed file since master (merge base 01234567)' })
  })

  it('gives an empty list when nothing changed', () => {
    expect(filesFromScan(scanOf([]), () => true)).toMatchObject({ ok: true, files: [] })
  })

  it('turns a git failure into an error that names the way out', () => {
    const res = filesFromScan({ ok: false, error: 'git merge-base: bad ref' }, () => true)
    expect(res).toEqual({
      ok: false,
      error: 'cannot read the branch\'s changed files: git merge-base: bad ref. Name the paths instead: ./stubapp lint-fix <path>…',
    })
  })
})

describe('lintTargets', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lint-fix-'))
    mkdirSync(join(root, 'app'))
    writeFileSync(join(root, 'app', 'kept.ts'), '')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('takes the paths given and never scans the branch', () => {
    const res = lintTargets(['app/x.ts'], { cwd: root, repoRoot: root, scan: () => { throw new Error('scanned') } })
    expect(res).toMatchObject({ ok: true, source: 'paths', files: ['app/x.ts'] })
  })

  it('without paths, lints the changed files that are on disk', () => {
    const res = lintTargets([], { cwd: root, repoRoot: root, scan: () => scanOf(['app/kept.ts', 'app/deleted.ts']) })
    expect(res).toMatchObject({ ok: true, source: 'branch', files: ['app/kept.ts'] })
  })
})

describe('lintFixReport', () => {
  it('says nothing was rewritten on a clean pass', () => {
    expect(lintFixReport([], 0)).toBe('eslint --fix rewrote no file.')
  })

  it('names one rewritten file', () => {
    expect(lintFixReport(['app/a.ts'], 0)).toBe([
      'eslint --fix rewrote a file:',
      '    app/a.ts',
      '  Read each rewrite (git diff -- <file>) before you commit it.',
    ].join('\n'))
  })

  it('names every rewritten file and the errors left', () => {
    const out = lintFixReport(['a.ts', 'b.vue'], 1)
    expect(out).toContain('eslint --fix rewrote 2 files:\n    a.ts\n    b.vue')
    expect(out.split('\n').at(-1)).toBe('ESLint exited 1: the errors above are left to fix by hand.')
  })

  it('reports errors left with no rewrite', () => {
    expect(lintFixReport([], 2)).toBe('eslint --fix rewrote no file.\nESLint exited 2: the errors above are left to fix by hand.')
  })
})
