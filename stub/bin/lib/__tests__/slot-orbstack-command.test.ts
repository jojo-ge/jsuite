// `slot` on a Docker that is not OrbStack (slot-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { lines } from './command-fixtures.js'
import { cleanUp, repoWith, slot } from './slot-command-fixtures.js'

afterEach(cleanUp)

describe('when Docker is not OrbStack', () => {
  it.each([['create', '1'], ['up', '1'], ['dev-start', '1'], ['sync', '1'], ['migrate', '1'], ['seed', '1'], ['switch', '1', 'feature']])('slot %s refuses with one line and starts nothing', async (...args) => {
    const repo = await repoWith({ os: 'Docker Desktop' })
    if (args[0] !== 'create')
      fs.mkdirSync(path.join(repo.dir, '.worktrees', 'slot-1'), { recursive: true })
    const result = await slot(repo, args)
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(new RegExp(`^slot ${args[0]}: Docker here is "Docker Desktop", not OrbStack\\.`))])
    expect(lines(repo.docker)).toEqual(['info --format {{.OperatingSystem}}'])
    expect(lines(repo.pnpm)).toEqual([])
  })
})
