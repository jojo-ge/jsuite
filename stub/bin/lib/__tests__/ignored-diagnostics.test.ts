import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  decodeIgnoredPaths,
  droppableIgnoredPaths,
  droppedNote,
  encodeIgnoredPaths,
  filterCheckerRun,
  filterDiagnostics,
  filteredExitCode,
  isIgnored,
  listIgnoredPaths,
} from '../ignored-diagnostics.js'
import { hostGit } from '../lint-rewrites.js'

// The Nuxt typecheck pass drops diagnostics in files git ignores.

const SCRATCH = 'app/pages/scratch/'
const SCRATCH_ERROR = [
  'app/pages/scratch/draft-a.vue(12,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
]
const TRACKED_ERROR = [
  'app/pages/dashboard.vue(12,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
]
const CHAINED_SCRATCH_ERROR = [
  'app/pages/scratch/draft-b.vue(3,1): error TS2345: Argument of type \'{ a: string; }\' is not assignable to parameter of type \'B\'.',
  '  Property \'b\' is missing in type \'{ a: string; }\' but required in type \'B\'.',
]

function out(...blocks: string[][]): string {
  return `${blocks.flat().join('\n')}\n`
}

describe('isIgnored', () => {
  it('matches a file under an ignored directory', () => {
    expect(isIgnored('app/pages/scratch/x.vue', [SCRATCH])).toBe(true)
  })

  it('matches an ignored file exactly, and not a file that only starts with its name', () => {
    expect(isIgnored('app/scratch.ts', ['app/scratch.ts'])).toBe(true)
    expect(isIgnored('app/scratch.tsx', ['app/scratch.ts'])).toBe(false)
  })

  it('reads a leading ./ as the repo root', () => {
    expect(isIgnored('./app/pages/scratch/x.vue', [SCRATCH])).toBe(true)
  })

  it('does not match a tracked file beside the ignored directory', () => {
    expect(isIgnored('app/pages/scratch.vue', [SCRATCH])).toBe(false)
    expect(isIgnored('app/pages/dashboard.vue', [SCRATCH])).toBe(false)
  })
})

describe('droppableIgnoredPaths', () => {
  it('keeps directories and source files', () => {
    expect(droppableIgnoredPaths([SCRATCH, 'app/x.ts', 'app/y.vue', 'app/z.mts', 'app/w.jsx']))
      .toEqual([SCRATCH, 'app/x.ts', 'app/y.vue', 'app/z.mts', 'app/w.jsx'])
  })

  it('leaves out files no checker reads', () => {
    expect(droppableIgnoredPaths(['.env', 'app/composables/.DS_Store', 'build.log'])).toEqual([])
  })

  it('leaves out generated trees, whose diagnostics come from tracked files', () => {
    expect(droppableIgnoredPaths(['.nuxt/', '.output/', 'node_modules/', 'layers/ui/.nuxt/types.d.ts', 'layers/ui/node_modules/'])).toEqual([])
  })
})

describe('encodeIgnoredPaths / decodeIgnoredPaths', () => {
  it('round-trips the list', () => {
    const paths = [SCRATCH, 'app/a b.ts', 'app/c:d.ts']
    expect(decodeIgnoredPaths(encodeIgnoredPaths(paths))).toEqual(paths)
  })

  it('answers no paths for an unset, empty or malformed value, so nothing is dropped', () => {
    expect(decodeIgnoredPaths(undefined)).toEqual([])
    expect(decodeIgnoredPaths('')).toEqual([])
    expect(decodeIgnoredPaths('app/pages/scratch/')).toEqual([])
    expect(decodeIgnoredPaths('{"a":1}')).toEqual([])
  })

  it('drops entries that are not strings', () => {
    expect(decodeIgnoredPaths('["a/", 1, null]')).toEqual(['a/'])
  })
})

describe('filterDiagnostics', () => {
  it('drops a diagnostic in an ignored file and counts it', () => {
    const filtered = filterDiagnostics(out(SCRATCH_ERROR), [SCRATCH])
    expect(filtered.kept.trim()).toBe('')
    expect(filtered.dropped).toBe(1)
    expect(filtered.droppedFiles).toEqual(['app/pages/scratch/draft-a.vue'])
  })

  it('keeps every diagnostic in a tracked file', () => {
    const filtered = filterDiagnostics(out(TRACKED_ERROR), [SCRATCH])
    expect(filtered.kept).toBe(out(TRACKED_ERROR))
    expect(filtered.dropped).toBe(0)
  })

  it('drops the continuation lines with their diagnostic, and keeps the next one', () => {
    const filtered = filterDiagnostics(out(CHAINED_SCRATCH_ERROR, TRACKED_ERROR), [SCRATCH])
    expect(filtered.kept).toBe(out(TRACKED_ERROR))
    expect(filtered.dropped).toBe(1)
  })

  it('keeps an unindented line that follows a dropped diagnostic', () => {
    const filtered = filterDiagnostics(out(SCRATCH_ERROR, ['error TS5083: Cannot read file \'tsconfig.x.json\'.']), [SCRATCH])
    expect(filtered.kept.trim()).toBe('error TS5083: Cannot read file \'tsconfig.x.json\'.')
  })

  it('names each file once, in order of first appearance', () => {
    const filtered = filterDiagnostics(out(CHAINED_SCRATCH_ERROR, SCRATCH_ERROR, SCRATCH_ERROR), [SCRATCH])
    expect(filtered.dropped).toBe(3)
    expect(filtered.droppedFiles).toEqual([
      'app/pages/scratch/draft-b.vue',
      'app/pages/scratch/draft-a.vue',
    ])
  })

  it('drops nothing with no ignored paths', () => {
    expect(filterDiagnostics(out(SCRATCH_ERROR), []).kept).toBe(out(SCRATCH_ERROR))
  })
})

describe('filteredExitCode', () => {
  const onlyScratch = filterDiagnostics(out(SCRATCH_ERROR), [SCRATCH])
  const mixed = filterDiagnostics(out(SCRATCH_ERROR, TRACKED_ERROR), [SCRATCH])
  const nothingDropped = filterDiagnostics(out(TRACKED_ERROR), [SCRATCH])

  it('passes a run that failed only for dropped diagnostics', () => {
    expect(filteredExitCode(1, onlyScratch, '')).toBe(0)
    expect(filteredExitCode(2, onlyScratch, '')).toBe(0)
  })

  it('fails a run that keeps a diagnostic in a tracked file', () => {
    expect(filteredExitCode(1, mixed, '')).toBe(1)
    expect(filteredExitCode(1, nothingDropped, '')).toBe(1)
  })

  it('fails a run that printed anything on stderr', () => {
    expect(filteredExitCode(1, onlyScratch, 'TypeError: boom\n')).toBe(1)
  })

  it('keeps a code that is no diagnostics status: a config error, a signal', () => {
    expect(filteredExitCode(3, onlyScratch, '')).toBe(3)
    expect(filteredExitCode(134, onlyScratch, '')).toBe(134)
  })

  it('passes a clean run through', () => {
    expect(filteredExitCode(0, filterDiagnostics('', [SCRATCH]), '')).toBe(0)
  })
})

describe('droppedNote', () => {
  it('says nothing when nothing was dropped', () => {
    expect(droppedNote(filterDiagnostics(out(TRACKED_ERROR), [SCRATCH]))).toBeNull()
  })

  it('counts one diagnostic in one file', () => {
    expect(droppedNote(filterDiagnostics(out(SCRATCH_ERROR), [SCRATCH])))
      .toBe('Ignored 1 diagnostic in 1 gitignored file: app/pages/scratch/draft-a.vue')
  })

  it('counts several diagnostics in several files', () => {
    expect(droppedNote(filterDiagnostics(out(CHAINED_SCRATCH_ERROR, SCRATCH_ERROR, SCRATCH_ERROR), [SCRATCH])))
      .toBe('Ignored 3 diagnostics in 2 gitignored files: app/pages/scratch/draft-b.vue, app/pages/scratch/draft-a.vue')
  })
})

describe('filterCheckerRun', () => {
  it('passes a type error in a gitignored file, and says it ignored it', () => {
    const filtered = filterCheckerRun({ exitCode: 2, stdout: out(SCRATCH_ERROR), stderr: '' }, [SCRATCH])
    expect(filtered.exitCode).toBe(0)
    expect(filtered.stdout.trim()).toBe('')
    expect(filtered.note).toMatch(/^Ignored 1 diagnostic in 1 gitignored file/)
  })

  it('fails the same type error in a tracked file', () => {
    const filtered = filterCheckerRun({ exitCode: 2, stdout: out(TRACKED_ERROR), stderr: '' }, [SCRATCH])
    expect(filtered.exitCode).toBe(2)
    expect(filtered.stdout).toBe(out(TRACKED_ERROR))
    expect(filtered.note).toBeNull()
  })
})

describe('listIgnoredPaths', () => {
  let dir: string | undefined

  afterEach(() => {
    if (dir)
      fs.rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  function write(root: string, file: string, text = ''): void {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }

  it('lists the ignored scratch folder and source files from git, without generated trees', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ignored-diagnostics-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    write(dir, '.gitignore', '*/pages/scratch/*\n.nuxt/\nnode_modules/\n.env\napp/scratch.ts\n')
    write(dir, 'app/pages/dashboard.vue')
    write(dir, 'app/pages/scratch/draft-a.vue')
    write(dir, 'app/scratch.ts')
    write(dir, '.nuxt/types.d.ts')
    write(dir, 'node_modules/x/index.d.ts')
    write(dir, '.env')

    const ignored = listIgnoredPaths(hostGit(dir))
    expect(ignored).toContain('app/scratch.ts')
    expect(isIgnored('app/pages/scratch/draft-a.vue', ignored)).toBe(true)
    expect(isIgnored('app/pages/dashboard.vue', ignored)).toBe(false)
    expect(isIgnored('.nuxt/types.d.ts', ignored)).toBe(false)
    expect(isIgnored('node_modules/x/index.d.ts', ignored)).toBe(false)
    expect(ignored).not.toContain('.env')
  })

  it('answers no paths when git fails, so every diagnostic is kept', () => {
    expect(listIgnoredPaths(() => ({ status: 128, stdout: '', stderr: 'fatal: not a git repository' }))).toEqual([])
  })
})
