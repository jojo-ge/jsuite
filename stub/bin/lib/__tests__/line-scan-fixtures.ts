import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'

/**
 * A throwaway repo for one `describe` block: a fresh directory per test, and a
 * `write` that makes the parents. Call it inside the `describe`.
 */
export function useFixtureRepo(): { dir: () => string, write: (rel: string, body: string) => void } {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-scan-guard-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return {
    dir: () => dir,
    write: (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, rel), body)
    },
  }
}

/**
 * Stands in for the tracked-file list on the real tree, because the container
 * has no git: every file under `roots` (`.` is the whole repo), minus
 * dependencies and dotted paths. It never enters those folders: nearly every
 * file on disk is under `node_modules`, and a walk of it takes seconds.
 */
export function listRepoFiles(repoRoot: string, roots: readonly string[]): string[] {
  const files: string[] = []
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(path.join(repoRoot, folder), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.'))
        continue
      const rel = path.posix.join(folder, entry.name)
      if (entry.isDirectory())
        walk(rel)
      else if (entry.isFile())
        files.push(rel)
    }
  }
  roots.forEach(walk)
  return files
}
