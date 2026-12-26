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
 * has no git: every file under `roots`, minus dependencies and dotted paths.
 */
export function listRepoFiles(repoRoot: string, roots: readonly string[]): string[] {
  const files: string[] = []
  for (const root of roots) {
    for (const entry of fs.readdirSync(path.join(repoRoot, root), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile())
        continue
      const parts = path.relative(repoRoot, path.join(entry.parentPath, entry.name)).split(path.sep)
      if (!parts.includes('node_modules') && !parts.some(part => part.startsWith('.')))
        files.push(parts.join('/'))
    }
  }
  return files
}
