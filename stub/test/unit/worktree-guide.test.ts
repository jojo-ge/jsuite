import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { GUIDE_FILE, guideCommands, guideProblems, guideSources } from '../../bin/lib/worktree-guide'

/**
 * The worktree guide is what jTicket hands every session that makes a
 * worktree here. It names commands and `bin/` files; this spec fails the
 * moment one of them is renamed or removed without the guide following
 * (`bin/lib/worktree-guide.ts` says what counts as a claim, and
 * `bin/lib/__tests__/worktree-guide.test.ts` tests that reading).
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const app = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app.json'), 'utf8')).name as string

describe('the worktree guide', () => {
  it('names only commands, subcommands, flags and bin/ files that exist, and sources that do', () => {
    expect(guideProblems(repoRoot, app)).toEqual([])
  })

  it('is read: its commands and its sources are found', () => {
    const source = fs.readFileSync(path.join(repoRoot, GUIDE_FILE), 'utf8')
    const names = guideCommands(source, app).map(c => [c.command, c.sub].filter(Boolean).join(' '))
    expect(names).toEqual(expect.arrayContaining(['wt-create', 'wt-switch', 'wt-merged', 'slot destroy-sandbox', 'verification-sweep']))
    expect(guideSources(source)).toEqual(expect.arrayContaining(['bin/wt-create.ts', 'bin/slot.ts', 'bin/verification-sweep.ts']))
  })
})
