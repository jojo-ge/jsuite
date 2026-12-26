import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listWorkingTreeFiles, MIRROR_MANIFEST, mirroredArgs, syncMirror } from '../host-mirror.js'

const scratch: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'host-mirror-')))
  scratch.push(dir)
  return dir
}

function write(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}

const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('listWorkingTreeFiles', () => {
  it('lists the tracked files and the untracked ones git does not ignore, never an ignored one', () => {
    const dir = tempDir()
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], { cwd: dir })
    git('init', '-q')
    write(dir, '.gitignore', 'node_modules\n.env\n')
    write(dir, 'app/a.ts', 'a')
    git('add', '-A')
    git('commit', '-q', '-m', 'init')
    write(dir, 'app/new.ts', 'new')
    write(dir, '.env', 'SECRET=1')
    write(dir, 'node_modules/x/index.js', 'x')
    expect(listWorkingTreeFiles(dir).sort()).toEqual(['.gitignore', 'app/a.ts', 'app/new.ts'])
  })

  it('throws, naming the directory, outside a git repo', () => {
    const dir = tempDir()
    expect(() => listWorkingTreeFiles(dir)).toThrow(dir)
  })
})

describe('syncMirror', () => {
  it('copies the listed files, keeping their mtimes, and skips what is missing on disk', () => {
    const src = tempDir()
    const dst = path.join(tempDir(), 'mirror')
    write(src, 'a.txt', 'a')
    write(src, 'deep/b.txt', 'b')
    expect(syncMirror(src, dst, ['a.txt', 'deep/b.txt', 'deleted.txt'])).toEqual({ copied: 2, removed: 0 })
    expect(read(dst, 'deep/b.txt')).toBe('b')
    expect(fs.statSync(path.join(dst, 'a.txt')).mtime.getTime()).toBe(fs.statSync(path.join(src, 'a.txt')).mtime.getTime())
    expect(read(dst, MIRROR_MANIFEST).trim().split('\n').sort()).toEqual(['a.txt', 'deep/b.txt'])
  })

  it('copies again only what changed', () => {
    const src = tempDir()
    const dst = tempDir()
    write(src, 'a.txt', 'a')
    write(src, 'b.txt', 'b')
    syncMirror(src, dst, ['a.txt', 'b.txt'])
    write(src, 'b.txt', 'b, longer')
    expect(syncMirror(src, dst, ['a.txt', 'b.txt'])).toEqual({ copied: 1, removed: 0 })
    expect(read(dst, 'b.txt')).toBe('b, longer')
  })

  it('removes what it copied once it is no longer listed, pruning its emptied directories', () => {
    const src = tempDir()
    const dst = tempDir()
    write(src, 'a.txt', 'a')
    write(src, 'gone/deep/b.txt', 'b')
    syncMirror(src, dst, ['a.txt', 'gone/deep/b.txt'])
    expect(syncMirror(src, dst, ['a.txt'])).toEqual({ copied: 0, removed: 1 })
    expect(fs.existsSync(path.join(dst, 'gone'))).toBe(false)
  })

  // The mirror's install, build output and test results are its own.
  it('never touches a file of the mirror it did not copy', () => {
    const src = tempDir()
    const dst = tempDir()
    write(src, 'a.txt', 'a')
    write(dst, 'node_modules/.pnpm/lock.yaml', 'installed')
    syncMirror(src, dst, ['a.txt'])
    syncMirror(src, dst, [])
    expect(read(dst, 'node_modules/.pnpm/lock.yaml')).toBe('installed')
  })

  it('can still remove what a sync cut short had copied: the manifest names it before the first copy', () => {
    const src = tempDir()
    const dst = tempDir()
    write(src, 'a.txt', 'a')
    write(src, 'b.txt', 'b')
    const copy = fs.copyFileSync
    let copies = 0
    vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => {
      if (++copies === 2)
        throw new Error('killed')
      copy(from, to, mode)
    })
    expect(() => syncMirror(src, dst, ['a.txt', 'b.txt'])).toThrow('killed')
    vi.restoreAllMocks()
    expect(syncMirror(src, dst, [])).toEqual({ copied: 0, removed: 1 })
    expect(fs.readdirSync(dst)).toEqual([MIRROR_MANIFEST])
  })

  it('replaces a directory of the mirror where the tree now has a file', () => {
    const src = tempDir()
    const dst = tempDir()
    write(dst, 'x/inner.txt', 'old')
    write(src, 'x', 'now a file')
    syncMirror(src, dst, ['x'])
    expect(read(dst, 'x')).toBe('now a file')
  })
})

describe('mirroredArgs', () => {
  it('points a path inside the sandbox at the same path in the mirror, and leaves every other argument alone', () => {
    expect(mirroredArgs(['/code/brain/.worktrees/tick-7/test/playwright/notes.spec.ts', 'test/playwright/x.spec.ts', '--grep', 'deletes', '/elsewhere/y.ts'], '/code/brain/.worktrees/tick-7', '/code/brain/.worktrees/.host/tick-7'))
      .toEqual(['/code/brain/.worktrees/.host/tick-7/test/playwright/notes.spec.ts', 'test/playwright/x.spec.ts', '--grep', 'deletes', '/elsewhere/y.ts'])
  })

  it('points a `--flag=<path>` value inside the sandbox at the mirror too', () => {
    expect(mirroredArgs(['--config=/s/pw.config.ts', '--output=out', '--grep=x'], '/s', '/m'))
      .toEqual(['--config=/m/pw.config.ts', '--output=out', '--grep=x'])
  })

  it('leaves a sibling whose name only starts like the sandbox\'s', () => {
    expect(mirroredArgs(['/code/brain/.worktrees/tick-70/a.ts'], '/code/brain/.worktrees/tick-7', '/m')).toEqual(['/code/brain/.worktrees/tick-70/a.ts'])
  })

  it('changes nothing when the run is not in a mirror', () => {
    expect(mirroredArgs(['/code/brain/a.ts'], '/code/brain', '/code/brain')).toEqual(['/code/brain/a.ts'])
  })
})
